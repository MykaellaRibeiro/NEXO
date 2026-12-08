/**
 * insights-generate · insights com IA para o dono (decisão do tech lead, 11/11). NÃO PUBLICADA.
 *
 *   POST { tenant_id, dias? }           JWT de owner/admin: "Gerar agora" (1 por empresa a cada
 *                                        24 h; `dias` 7, 30 ou 90, padrão 30, terminando ontem no
 *                                        fuso da empresa). Chama a Messages API na hora e grava.
 *   POST { mode: 'semanal', tenant_ids? }  cron (x-cron-secret) ou service_role: cria uma linha
 *                                        por empresa (30 dias até ontem) e manda TUDO num batch.
 *   POST { mode: 'coletar' }             cron ou service_role: lê os batches terminados e grava.
 *   POST { mode: 'simular', tenant_id, dias? }  SÓ service_role (24/11): o mesmo caminho do "Gerar
 *                                        agora" sem reservar nem gravar nada; devolve os cards para
 *                                        leitura antes de publicar. Custa a chamada à Anthropic.
 *
 * Números SÓ do SQL (insight_metricas, que reusa os report_*); a IA escreve marcadores e o
 * servidor troca (insights.ts). Amostra: insight_amostra (até 150 conversas), anonimizada aqui
 * antes do prompt. Menos de 10 conversas = `sem_dados`, sem IA. Teto de US$ 2/mês por empresa.
 *
 * SERVICE_ROLE (bypassa RLS): o client `admin` grava ai_insights e chama insight_metricas/
 * insight_amostra (que só aceitam service_role). TODA chamada leva UM tenant_id — o do corpo
 * já conferido (manual) ou o da lista de empresas (cron) — e toda leitura de ai_insights filtra
 * por tenant_id. O papel do usuário é conferido com o JWT DELE (has_tenant_role), antes.
 * Log: só empresa, contagens, status e custo — nunca métrica, texto de conversa nem card.
 */
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { requireServiceRole, segredoConfere } from '../_shared/auth.ts';
import {
  type ConversaAmostra, MIN_CONVERSAS, MODELO, TETO_USD_MES, amostraParaPrompt, custo, hojeNoFuso,
  metricasParaPrompt, pedido, somarDias, textoDaResposta, validarCards,
} from './insights.ts';

const API = 'https://api.anthropic.com/v1';
const VERSAO = '2023-06-01';
const TETO_IA_MS = 120_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOG = '[insights-generate]';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
};
const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const erro = (status: number, error: string, message: string) => json({ error, message }, status);
const cabecalhos = (chave: string) => ({ 'x-api-key': chave, 'anthropic-version': VERSAO, 'content-type': 'application/json' });

async function fusoDa(admin: SupabaseClient, tenantId: string): Promise<string> {
  const { data } = await admin.from('nina_settings').select('timezone').eq('tenant_id', tenantId).maybeSingle();
  const tz = (data as { timezone?: string } | null)?.timezone || 'America/Sao_Paulo';
  try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); return tz; } catch { return 'America/Sao_Paulo'; }
}

/**
 * Reserva atômica (Codex R5 item 10): a RPC `reservar_insight` trava a empresa, confere o limite
 * diário (manual) ou o período já gerado (semanal) e o teto do mês, e cria a linha pendente numa
 * transação só. Duas chamadas ao mesmo tempo: a segunda vê a linha da primeira e é recusada.
 */
async function reservar(
  admin: SupabaseClient, tenantId: string, de: string, ate: string, trigger: 'semanal' | 'manual', criadoPor: string | null,
): Promise<{ id: string } | { recusa: 'limite_diario' | 'ja_existe' | 'teto_custo' }> {
  const { data, error } = await admin.rpc('reservar_insight', {
    p_tenant_id: tenantId, p_from: de, p_to: ate, p_trigger: trigger, p_created_by: criadoPor, p_modelo: MODELO, p_teto_usd: TETO_USD_MES,
  });
  if (error) throw new Error(`reserva_${error.code ?? '?'}`);
  const r = data as { id?: string; recusa?: string } | null;
  if (r?.id) return { id: r.id };
  if (r?.recusa === 'limite_diario' || r?.recusa === 'ja_existe' || r?.recusa === 'teto_custo') return { recusa: r.recusa };
  throw new Error('reserva_sem_resposta');
}

type Preparo =
  | { tipo: 'sem_dados'; id: string }
  | { tipo: 'pronto'; id: string; metricas: Record<string, unknown>; refs: Record<string, string>; params: ReturnType<typeof pedido> };

/** Números e amostra (SQL). Só leitura: quem grava é quem chama. Erro = código fixo. */
async function lerDados(admin: SupabaseClient, tenantId: string, de: string, ate: string):
  Promise<{ metricas: Record<string, unknown>; amostra: ConversaAmostra[] } | { erro: string }> {
  const m = await admin.rpc('insight_metricas', { p_tenant_id: tenantId, p_from: de, p_to: ate });
  if (m.error) return { erro: `metricas_${m.error.code ?? '?'}` };
  const a = await admin.rpc('insight_amostra', { p_tenant_id: tenantId, p_from: de, p_to: ate, p_limite: 150 });
  if (a.error) return { erro: `amostra_${a.error.code ?? '?'}` };
  return { metricas: m.data as Record<string, unknown>, amostra: (Array.isArray(a.data) ? a.data : []) as ConversaAmostra[] };
}

/** Com a linha já reservada: lê números e amostra (SQL), anonimiza e monta o pedido. Sem IA. */
async function preparar(admin: SupabaseClient, tenantId: string, id: string, de: string, ate: string): Promise<Preparo> {
  const falhar = async (motivo: string) => {
    await admin.from('ai_insights').update({ status: 'erro', erro: motivo, finished_at: new Date().toISOString() })
      .eq('id', id).eq('tenant_id', tenantId);
    throw new Error(motivo);
  };

  const d = await lerDados(admin, tenantId, de, ate);
  if ('erro' in d) return await falhar(d.erro);
  const { metricas, amostra } = d;

  if (amostra.length < MIN_CONVERSAS) {
    await admin.from('ai_insights').update({
      status: 'sem_dados', metricas, amostra: amostra.length, finished_at: new Date().toISOString(),
    }).eq('id', id).eq('tenant_id', tenantId);
    return { tipo: 'sem_dados', id };
  }
  const { refs, conversas } = amostraParaPrompt(amostra);
  await admin.from('ai_insights').update({ metricas, conversas: refs, amostra: amostra.length })
    .eq('id', id).eq('tenant_id', tenantId);
  return { tipo: 'pronto', id, metricas, refs, params: pedido(metricasParaPrompt(metricas), conversas) };
}

/**
 * 24/11 · A TRAVA DO BANCO, por card, no texto que o MODELO escreveu (antes de trocar os marcadores
 * pelos números: nome de etapa ou de motivo do cliente não vira "sigla"). Lista única em
 * `texto_de_insight_recusado` (a mesma que o compartilhar_relatorio usa). Devolve as posições
 * recusadas, ou null se a trava não respondeu (aí nada é gravado: falha fechada).
 */
async function travar(admin: SupabaseClient, tenantId: string, bruto: string): Promise<Set<number> | null> {
  let lista: unknown;
  try { lista = (JSON.parse(bruto) as { cards?: unknown })?.cards; } catch { return new Set(); } // o validarCards recusa
  if (!Array.isArray(lista)) return new Set();
  const recusados = new Set<number>();
  for (const [i, c] of lista.entries()) {
    const o = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
    const texto = ['titulo', 'achado', 'acao'].map((k) => (typeof o[k] === 'string' ? o[k] : '')).join(' ');
    const { data, error } = await admin.rpc('texto_de_insight_recusado', { p_tenant_id: tenantId, p_texto: texto, p_siglas: true });
    if (error) return null;
    if (typeof data === 'string' && data !== '') recusados.add(i);
  }
  return recusados;
}

/** Valida a resposta do modelo e fecha a linha. */
async function concluir(
  admin: SupabaseClient, tenantId: string, id: string, msg: { stop_reason?: string; usage?: { input_tokens?: number; output_tokens?: number }; content?: { type?: string; text?: string }[] },
  metricas: unknown, refs: Record<string, string>, lote: boolean,
) {
  const base = {
    tokens_entrada: msg.usage?.input_tokens ?? null, tokens_saida: msg.usage?.output_tokens ?? null,
    custo_usd: custo(msg.usage, lote), finished_at: new Date().toISOString(),
  };
  const parada = msg.stop_reason ?? '-';
  const bruto = parada === 'end_turn' ? textoDaResposta(msg) : '';
  const recusados = parada === 'end_turn' ? await travar(admin, tenantId, bruto) : new Set<number>();
  if (recusados === null) {
    await admin.from('ai_insights').update({ ...base, status: 'erro', erro: 'trava_indisponivel' }).eq('id', id).eq('tenant_id', tenantId);
    console.error(`${LOG} tenant=${tenantId} id=${id} trava_indisponivel`);
    return { status: 'erro' as const, cards: 0 };
  }
  const v = parada === 'end_turn' ? validarCards(bruto, metricas, refs, recusados) : { ok: false as const };
  if (!v.ok) {
    await admin.from('ai_insights').update({ ...base, status: 'erro', erro: `saida_invalida_${parada}` }).eq('id', id).eq('tenant_id', tenantId);
    console.error(`${LOG} tenant=${tenantId} id=${id} stop=${parada} saida_invalida`);
    return { status: 'erro' as const, cards: 0 };
  }
  await admin.from('ai_insights').update({ ...base, status: 'ok', insights: v.cards, descartados: v.descartados })
    .eq('id', id).eq('tenant_id', tenantId);
  console.log(`${LOG} tenant=${tenantId} id=${id} cards=${v.cards.length} descartados=${v.descartados} custo=${base.custo_usd}`);
  return { status: 'ok' as const, cards: v.cards.length };
}

// Decisão do tech lead (11/11): o semanal olha os últimos 30 dias; "Gerar agora" escolhe 7, 30 ou 90.
export const DIAS_PERMITIDOS = [7, 30, 90] as const;
const DIAS_SEMANAL = 30;
/** `dias` dias terminando ontem, no fuso da empresa. */
function periodo(tz: string, dias: number) {
  const ate = somarDias(hojeNoFuso(tz), -1);
  return { de: somarDias(ate, -(dias - 1)), ate };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return erro(405, 'method_not_allowed', 'Use POST.');
  const chave = Deno.env.get('ANTHROPIC_API_KEY');
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const corpo = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) return erro(400, 'invalid_input', 'Corpo precisa ser um objeto JSON.');

  try {
    // ---- simular (24/11): SÓ service_role, nada reservado nem gravado ----------------
    if (corpo.mode === 'simular') {
      const negado = requireServiceRole(req, cors);
      if (negado) return negado;
      if (!chave) return erro(500, 'ia_indisponivel', 'ANTHROPIC_API_KEY ausente.');
      return await simular(admin, chave, corpo.tenant_id, corpo.dias ?? 30);
    }

    // ---- cron: semanal / coletar ------------------------------------------------
    if (corpo.mode === 'semanal' || corpo.mode === 'coletar') {
      const cron = req.headers.get('x-cron-secret');
      if (cron !== null) {
        const esperado = Deno.env.get('INSIGHTS_CRON_SECRET')?.trim();
        if (!esperado) return erro(503, 'cron_sem_secret', 'Segredo do cron não configurado.');
        if (!segredoConfere(cron.trim(), esperado)) return erro(401, 'unauthorized', 'Não autorizado.');
      } else {
        const negado = requireServiceRole(req, cors);
        if (negado) return negado;
      }
      if (!chave) return erro(500, 'ia_indisponivel', 'ANTHROPIC_API_KEY ausente.');
      return corpo.mode === 'semanal' ? await semanal(admin, chave, corpo.tenant_ids) : await coletar(admin, chave);
    }

    // ---- manual: "Gerar agora" -------------------------------------------------
    const bearer = req.headers.get('authorization')?.replace('Bearer ', '').trim();
    if (!bearer) return erro(401, 'unauthorized', 'Faça login de novo.');
    const anon = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: `Bearer ${bearer}` } }, auth: { persistSession: false },
    });
    const { data: u } = await anon.auth.getUser(bearer);
    if (!u?.user) return erro(401, 'unauthorized', 'Faça login de novo.');
    const tenantId = corpo.tenant_id;
    if (typeof tenantId !== 'string' || !UUID.test(tenantId)) return erro(400, 'tenant_id_required', 'Empresa não informada.');
    const { data: pode, error: papelErr } = await anon.rpc('has_tenant_role', {
      _tenant_id: tenantId, _roles: ['owner', 'admin'], _user_id: u.user.id,
    });
    if (papelErr || pode !== true) return erro(403, 'forbidden', 'Só o dono ou um admin da conta gera insights.');

    const tz = await fusoDa(admin, tenantId);
    const dias = corpo.dias ?? 30;
    if (!(DIAS_PERMITIDOS as readonly unknown[]).includes(dias)) {
      return erro(400, 'invalid_input', 'Escolha 7, 30 ou 90 dias.');
    }
    const { de, ate } = periodo(tz, dias as number);
    if (!chave) return erro(500, 'ia_indisponivel', 'A geração de insights está indisponível agora.');
    const reserva = await reservar(admin, tenantId, de, ate, 'manual', u.user.id);
    if ('recusa' in reserva) {
      return reserva.recusa === 'teto_custo'
        ? erro(429, 'teto_custo', 'O limite de insights deste mês foi atingido.')
        : erro(429, 'limite_diario', 'Você já gerou insights nas últimas 24 horas. Tente amanhã.');
    }

    const p = await preparar(admin, tenantId, reserva.id, de, ate);
    if (p.tipo === 'sem_dados') {
      console.log(`${LOG} tenant=${tenantId} id=${p.id} sem_dados`);
      return json({ ok: true, id: p.id, status: 'sem_dados', cards: 0 });
    }
    let r: Response;
    try {
      r = await fetch(`${API}/messages`, {
        method: 'POST', headers: cabecalhos(chave), body: JSON.stringify(p.params), signal: AbortSignal.timeout(TETO_IA_MS),
      });
    } catch (e) {
      await admin.from('ai_insights').update({ status: 'erro', erro: 'ia_sem_resposta', finished_at: new Date().toISOString() })
        .eq('id', p.id).eq('tenant_id', tenantId);
      console.error(`${LOG} tenant=${tenantId} id=${p.id} falha=${e instanceof Error ? e.name : 'erro'}`);
      return erro(504, 'demorou', 'A IA demorou demais. Tente de novo mais tarde.');
    }
    if (!r.ok) {
      const tipo = ((await r.json().catch(() => null)) as { error?: { type?: string } } | null)?.error?.type ?? '-';
      await admin.from('ai_insights').update({ status: 'erro', erro: `anthropic_${r.status}`, finished_at: new Date().toISOString() })
        .eq('id', p.id).eq('tenant_id', tenantId);
      console.error(`${LOG} tenant=${tenantId} id=${p.id} anthropic_http=${r.status} erro=${tipo}`);
      return erro(502, 'ia_falhou', 'A IA não respondeu. Tente de novo mais tarde.');
    }
    const fim = await concluir(admin, tenantId, p.id, await r.json(), p.metricas, p.refs, false);
    return json({ ok: true, id: p.id, ...fim });
  } catch (e) {
    // só os códigos que este arquivo cria (reserva_/metricas_/amostra_); outro erro: só o nome
    const cod = e instanceof Error && /^(reserva|metricas|amostra)_[\w?]+$/.test(e.message) ? e.message : e instanceof Error ? e.name : 'erro';
    console.error(`${LOG} excecao=${cod}`);
    return erro(500, 'internal_error', 'Erro ao gerar insights.');
  }
});

/**
 * 24/11 · SIMULAR: o mesmo caminho do "Gerar agora" (números e amostra do SQL, anonimização, Messages
 * API síncrona, trava do banco e validação) SEM reservar e SEM gravar em ai_insights. Devolve os cards
 * para o dono ler antes de publicar. service_role: o tenant vem do corpo de quem tem a chave de serviço.
 * Log: só empresa, contagens e custo.
 */
async function simular(admin: SupabaseClient, chave: string, tenantId: unknown, dias: unknown) {
  if (typeof tenantId !== 'string' || !UUID.test(tenantId)) return erro(400, 'tenant_id_required', 'Empresa não informada.');
  if (!(DIAS_PERMITIDOS as readonly unknown[]).includes(dias)) return erro(400, 'invalid_input', 'Escolha 7, 30 ou 90 dias.');
  const { de, ate } = periodo(await fusoDa(admin, tenantId), dias as number);
  const d = await lerDados(admin, tenantId, de, ate);
  if ('erro' in d) return erro(500, 'dados_falharam', d.erro);
  if (d.amostra.length < MIN_CONVERSAS) return json({ ok: true, status: 'sem_dados', de, ate, amostra: d.amostra.length, cards: [] });
  const { refs, conversas } = amostraParaPrompt(d.amostra);
  let r: Response;
  try {
    r = await fetch(`${API}/messages`, {
      method: 'POST', headers: cabecalhos(chave), body: JSON.stringify(pedido(metricasParaPrompt(d.metricas), conversas)), signal: AbortSignal.timeout(TETO_IA_MS),
    });
  } catch {
    return erro(504, 'demorou', 'A IA demorou demais.');
  }
  if (!r.ok) return erro(502, 'ia_falhou', `anthropic_${r.status}`);
  const msg = await r.json() as { stop_reason?: string; usage?: { input_tokens?: number; output_tokens?: number }; content?: { type?: string; text?: string }[] };
  const parada = msg.stop_reason ?? '-';
  const bruto = parada === 'end_turn' ? textoDaResposta(msg) : '';
  const recusados = parada === 'end_turn' ? await travar(admin, tenantId, bruto) : new Set<number>();
  if (recusados === null) return erro(500, 'trava_indisponivel', 'A trava do banco não respondeu.');
  const v = parada === 'end_turn' ? validarCards(bruto, d.metricas, refs, recusados) : { ok: false as const };
  const gasto = custo(msg.usage, false);
  if (!v.ok) return json({ ok: false, status: `saida_invalida_${parada}`, custo_usd: gasto });
  console.log(`${LOG} simular tenant=${tenantId} cards=${v.cards.length} descartados=${v.descartados} recusados_pela_trava=${recusados.size} custo=${gasto}`);
  return json({
    ok: true, status: 'ok', de, ate, amostra: d.amostra.length, descartados: v.descartados, recusados_pela_trava: recusados.size,
    custo_usd: gasto, tokens_entrada: msg.usage?.input_tokens ?? null, tokens_saida: msg.usage?.output_tokens ?? null,
    cards: v.cards.map(({ pergunta, titulo, achado, acao, confianca, base }) => ({ pergunta, titulo, achado, acao, confianca, base })),
  });
}

/** Uma linha por empresa ativa (30 dias até ontem no fuso dela, reservada pela RPC) e um batch com todos os pedidos. */
async function semanal(admin: SupabaseClient, chave: string, lista: unknown) {
  let q = admin.from('tenants').select('id').is('deleted_at', null).not('onboarding_completed_at', 'is', null);
  // tenant_ids explícito (prova no QA) pode incluir empresa de QA; sem ele, QA fica de fora
  if (Array.isArray(lista)) q = q.in('id', lista.filter((x): x is string => typeof x === 'string' && UUID.test(x)));
  else q = q.eq('is_qa', false);
  const { data: empresas, error } = await q;
  if (error) return erro(500, 'tenants_falhou', 'Falha ao listar empresas.');
  const pedidos: { custom_id: string; params: unknown; tenantId: string }[] = [];
  const res = { empresas: 0, enviados: 0, sem_dados: 0, pulados: 0, erros: 0 };
  for (const { id: tenantId } of (empresas ?? []) as { id: string }[]) {
    res.empresas++;
    const tz = await fusoDa(admin, tenantId);
    const { de, ate } = periodo(tz, DIAS_SEMANAL);
    let reservada: string | null = null;
    try {
      const reserva = await reservar(admin, tenantId, de, ate, 'semanal', null);
      if ('recusa' in reserva) { res.pulados++; continue; }
      reservada = reserva.id;
      const p = await preparar(admin, tenantId, reserva.id, de, ate);
      if (p.tipo === 'sem_dados') { res.sem_dados++; continue; }
      pedidos.push({ custom_id: p.id, params: p.params, tenantId });
    } catch {
      res.erros++;
      // Auditoria C 4.1: a linha reservada que não chegou ao lote não fica 'pendente' para sempre
      // (o coletar só lê batch_id preenchido). Só se ainda estiver pendente e sem lote.
      if (reservada) {
        await admin.from('ai_insights').update({ status: 'erro', erro: 'preparo_falhou', finished_at: new Date().toISOString() })
          .eq('id', reservada).eq('tenant_id', tenantId).eq('status', 'pendente').is('batch_id', null);
      }
    }
  }
  if (pedidos.length > 0) {
    const r = await fetch(`${API}/messages/batches`, {
      method: 'POST', headers: cabecalhos(chave),
      body: JSON.stringify({ requests: pedidos.map(({ custom_id, params }) => ({ custom_id, params })) }),
    });
    const b = await r.json().catch(() => null) as { id?: string } | null;
    // Codex R5: todo UPDATE com id E tenant_id — agrupado por empresa
    const porEmpresa = new Map<string, string[]>();
    for (const p of pedidos) porEmpresa.set(p.tenantId, [...(porEmpresa.get(p.tenantId) ?? []), p.custom_id]);
    if (!r.ok || !b?.id) {
      for (const [tenantId, ids] of porEmpresa) {
        await admin.from('ai_insights').update({ status: 'erro', erro: `batch_${r.status}`, finished_at: new Date().toISOString() })
          .eq('tenant_id', tenantId).in('id', ids);
      }
      console.error(`${LOG} semanal batch_http=${r.status}`);
      return erro(502, 'batch_falhou', 'Falha ao enviar o lote.');
    }
    for (const [tenantId, ids] of porEmpresa) {
      await admin.from('ai_insights').update({ batch_id: b.id }).eq('tenant_id', tenantId).in('id', ids);
    }
    res.enviados = pedidos.length;
  }
  console.log(`${LOG} semanal ${JSON.stringify(res)}`);
  return json({ ok: true, ...res });
}

/** Pendente sem lote há mais de 1 h: a Edge morreu entre reservar e mandar o batch (wall-clock). */
export const PRESA_SEM_LOTE_MS = 60 * 60 * 1000;

/** Batches terminados → valida e grava cada linha (custom_id = id da linha). */
async function coletar(admin: SupabaseClient, chave: string) {
  // Auditoria C 4.1: linha 'pendente' SEM batch_id há mais de 1 h fecha em erro por código — senão a
  // tela mostra "Gerando a análise…" para sempre. service_role lê todas as empresas (como a leitura
  // dos pendentes abaixo); cada UPDATE leva id E tenant_id e só pega se ainda estiver pendente sem lote.
  const limite = new Date(Date.now() - PRESA_SEM_LOTE_MS).toISOString();
  const { data: presas } = await admin.from('ai_insights').select('id, tenant_id')
    .eq('status', 'pendente').is('batch_id', null).lt('created_at', limite).limit(500);
  let semLoteFechadas = 0;
  for (const p of (presas ?? []) as { id: string; tenant_id: string }[]) {
    const { error } = await admin.from('ai_insights').update({ status: 'erro', erro: 'sem_lote', finished_at: new Date().toISOString() })
      .eq('id', p.id).eq('tenant_id', p.tenant_id).eq('status', 'pendente').is('batch_id', null);
    if (!error) semLoteFechadas++;
  }

  const { data: pend } = await admin.from('ai_insights').select('id, tenant_id, batch_id, metricas, conversas')
    .eq('status', 'pendente').not('batch_id', 'is', null).limit(500);
  const linhas = (pend ?? []) as { id: string; tenant_id: string; batch_id: string; metricas: unknown; conversas: Record<string, string> }[];
  const porId = new Map(linhas.map((l) => [l.id, l]));
  const res = { batches: 0, terminados: 0, gravados: 0, erros: 0, sem_lote_fechadas: semLoteFechadas };
  for (const batchId of new Set(linhas.map((l) => l.batch_id))) {
    res.batches++;
    const r = await fetch(`${API}/messages/batches/${encodeURIComponent(batchId)}`, { headers: cabecalhos(chave) });
    const b = await r.json().catch(() => null) as { processing_status?: string; results_url?: string } | null;
    if (!r.ok || b?.processing_status !== 'ended' || !b.results_url) continue;
    res.terminados++;
    const rr = await fetch(b.results_url, { headers: cabecalhos(chave) });
    if (!rr.ok) continue;
    for (const texto of (await rr.text()).split('\n')) {
      if (!texto.trim()) continue;
      let item: { custom_id?: string; result?: { type?: string; message?: unknown } };
      try { item = JSON.parse(texto); } catch { continue; }
      const linha = item.custom_id ? porId.get(item.custom_id) : undefined;
      if (!linha || linha.batch_id !== batchId) continue; // só as linhas pendentes DESTE batch
      if (item.result?.type === 'succeeded') {
        const fim = await concluir(admin, linha.tenant_id, linha.id, item.result.message as never, linha.metricas, linha.conversas, true);
        fim.status === 'ok' ? res.gravados++ : res.erros++;
      } else {
        await admin.from('ai_insights').update({ status: 'erro', erro: `batch_${item.result?.type ?? '?'}`, finished_at: new Date().toISOString() })
          .eq('id', linha.id).eq('tenant_id', linha.tenant_id);
        res.erros++;
      }
    }
  }
  console.log(`${LOG} coletar ${JSON.stringify(res)}`);
  return json({ ok: true, ...res });
}
