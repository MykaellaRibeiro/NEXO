import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveTenantContext } from "../_shared/auth.ts";
import {
  respostaDoBloqueio, decidirQualificacao, garantirApresentacao, getDefaultSystemPrompt, rodadaIA, semCarinha, semTravessao,
  verificarMensagemDoBloqueio, baseDaPassagem, mensagemDePassagem,
} from "../_shared/rodada-ia.ts";
import { nextBusinessSlot } from "../_shared/next-business-slot.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

/**
 * TESTE DA IA SEM WHATSAPP (D13b) — contrato em docs/05-BACKEND.md (`agent-preview`).
 *
 * Acao `chat`: a MESMA rodada do orquestrador (`rodadaIA`, `decidirQualificacao`,
 * `garantirApresentacao`, de `_shared/rodada-ia.ts`) sobre a conversa que o front
 * manda. Nada de contato, conversa, mensagem, negocio, fila ou log de decisao:
 * as unicas escritas sao a cota (`consumir_cota_preview`) e `agent_tested_at`,
 * esta so quando a IA responde.
 *
 * Quem: JWT do usuario (service_role recusada) + `pode_configurar`. O `tenant_id`
 * do corpo e so a escolha da empresa ativa, conferida contra o usuario do JWT.
 *
 * `service_role` BYPASSA RLS a partir do client `admin`: toda leitura e escrita
 * abaixo leva o `ctx.tenantId` provado acima (`.eq('tenant_id', ...)` ou
 * `p_tenant_id`), e a rodada so le `products`/`search_products` desse tenant.
 *
 * Nenhum log leva texto do lead: so tenant, contagens e o desfecho.
 */

const ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages";
export const LIMITE_POR_HORA = 30;
export const MAX_MENSAGENS = 20;
export const MAX_CARACTERES = 1000;

export interface MensagemDoTeste { role: 'contact' | 'ai'; content: string; qualificacao?: string[] }

/** 1 a 20 mensagens, `contact`/`ai`, texto de 1 a 1000 caracteres, a ultima do contato. */
export function validarMensagens(v: unknown): MensagemDoTeste[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_MENSAGENS) return null;
  const lista: MensagemDoTeste[] = [];
  for (const m of v) {
    if (!m || typeof m !== 'object') return null;
    const { role, content, qualificacao } = m as Record<string, unknown>;
    if (role !== 'contact' && role !== 'ai') return null;
    if (typeof content !== 'string' || content.trim() === '' || content.length > MAX_CARACTERES) return null;
    const chaves = Array.isArray(qualificacao) ? qualificacao.filter((k): k is string => typeof k === 'string') : [];
    lista.push({ role, content, ...(role === 'ai' ? { qualificacao: chaves } : {}) });
  }
  return lista[lista.length - 1].role === 'contact' ? lista : null;
}

/** As marcas de qualificacao que o historico traz (sem `nina_context`): a uniao
 *  das chaves devolvidas nos turnos anteriores, so as configuradas. */
export function marcasDoHistorico(mensagens: MensagemDoTeste[], chavesConfiguradas: string[]): Record<string, true> {
  const marcas: Record<string, true> = {};
  for (const m of mensagens) {
    for (const k of m.qualificacao ?? []) if (chavesConfiguradas.includes(k.trim())) marcas[k.trim()] = true;
  }
  return marcas;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  const json = (payload: Record<string, unknown>, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  try {
    const body = await req.json().catch(() => null);
    if (body?.action !== 'chat') return json({ error: 'invalid_input' }, 400);

    const { ctx, response } = await resolveTenantContext(req, body, corsHeaders, '[agent-preview]');
    if (!ctx) return response;

    // Daqui para baixo BYPASSA RLS.
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    const { data: pode, error: papelErr } = await admin.rpc('pode_configurar', {
      _tenant_id: ctx.tenantId, _user_id: ctx.userId,
    });
    if (papelErr || pode !== true) {
      console.warn(`[agent-preview] user=${ctx.userId} sem pode_configurar em tenant=${ctx.tenantId}`);
      return json({ error: 'forbidden' }, 403);
    }

    const mensagens = validarMensagens(body?.messages);
    if (!mensagens) return json({ error: 'invalid_input' }, 400);

    // A cota vem ANTES da Anthropic: e ela que custa. Conta tentativa, nao sucesso.
    const { data: cota, error: cotaErr } = await admin.rpc('consumir_cota_preview', {
      p_tenant_id: ctx.tenantId, p_limite: LIMITE_POR_HORA,
    });
    if (cotaErr) {
      console.error(`[agent-preview] cota nao conferida tenant=${ctx.tenantId} codigo=${cotaErr.code}`);
      return json({ error: 'unexpected' }, 500);
    }
    if (cota !== true) {
      console.warn(`[agent-preview] limite de ${LIMITE_POR_HORA}/hora atingido tenant=${ctx.tenantId}`);
      return json({ error: 'rate_limited' }, 429);
    }

    const { data: settings, error: sErr } = await admin
      .from('nina_settings')
      .select('system_prompt_override, sdr_name, company_name, ai_model_mode, timezone, qualification_questions, handoff_message, tenant:tenants(name, is_qa)')
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();
    if (sErr) {
      console.error(`[agent-preview] erro lendo nina_settings tenant=${ctx.tenantId} codigo=${sErr.code}`);
      return json({ error: 'settings_lookup_failed' }, 500);
    }
    if (!settings) return json({ error: 'settings_not_found' }, 404);

    // O historico como o orquestrador o manda: comeca no lead (as respostas da IA
    // antes da primeira fala do lead saem) e termina no lead (validado acima).
    const primeiroDoLead = mensagens.findIndex((m) => m.role === 'contact');
    const conversa = mensagens.slice(primeiroDoLead);
    const conversationHistory = conversa.map((m) => ({ role: m.role === 'contact' ? 'user' : 'assistant', content: m.content }));
    const jaRespondeu = conversa.some((m) => m.role === 'ai');

    const rodada = await rodadaIA({
      supabase: admin,
      anthropicApiKey: Deno.env.get('ANTHROPIC_API_KEY') ?? '',
      anthropicApiUrl: ANTHROPIC_API_URL,
      systemPrompt: settings.system_prompt_override || getDefaultSystemPrompt(),
      settings,
      // Conversa de mentira so com o que a rodada le: o tenant, um contato sem
      // nome e "a IA ja falou?" (decide a apresentacao, como `ai_intro_sent_at`).
      // IA-1: as marcas do historico tambem aqui, porque a rodada decide com
      // elas se o handoff so-tool precisa de texto (laco "so tool, sem texto").
      conversation: {
        id: 'preview', tenant_id: ctx.tenantId,
        nina_context: {
          qualification: marcasDoHistorico(mensagens, (Array.isArray(settings.qualification_questions) ? settings.qualification_questions : [])
            .map((q: any) => (typeof q?.key === 'string' ? q.key.trim() : ''))),
        },
        ai_intro_sent_at: jaRespondeu ? 'preview' : null,
        contact: { name: null, phone_number: '', tags: [], client_memory: {} },
      },
      message: { content: conversa[conversa.length - 1].content },
      item: {},
      ehFollowup: false,
      tenantId: ctx.tenantId,
      conversationHistory,
      // §8 218: so as falas 'ai' contam como da IA no verificador (o preview nao tem fala da equipe)
      daIA: conversa.map((m) => m.role === 'ai'),
    });

    const stop = rodada.aiData?.stop_reason;
    if (stop === 'refusal' || stop === 'max_tokens') {
      console.error(`[agent-preview] rodada sem resposta util tenant=${ctx.tenantId} stop_reason=${stop}`);
      return json({ error: 'ai_failed' }, 502);
    }

    // Qualificacao: as marcas vem do historico, nao de `nina_context`.
    // 13/11: travessao fora do texto do modelo, como no nina-orchestrator.
    let texto = rodada.aiContent ? semCarinha(semTravessao(rodada.aiContent)) : rodada.aiContent;
    let bloqueia = false;
    let marcadasNoTurno: string[] = [];
    let liberadaPorPromessa = false;
    // e76 4o ajuste: a pendente feita 2 vezes sem resposta (a pergunta cadastrada, para o motivo)
    let perguntaSemResposta: string | null = null;
    // 5o ajuste: o modelo tentou a pendente pela 3a vez sem pedir passagem -> passa (como no orquestrador)
    let passaSemPedido = false;
    // 13/11: mesma regra do nina-orchestrator — a ultima pergunta obrigatoria
    // respondida NESTE turno transfere sem o modelo pedir (handoff automatico).
    let qualificacaoCompletaNesteTurno = false;
    if (rodada.qualificacaoAtivada) {
      const marcas = marcasDoHistorico(mensagens, rodada.perguntasObrigatorias.map((p) => p.key));
      const q = decidirQualificacao({
        perguntasObrigatorias: rodada.perguntasObrigatorias,
        contextoAtual: { qualification: marcas },
        chamadaQualificacao: rodada.contentBlocks.find(
          (b: any) => b.type === 'tool_use' && b.name === 'registrar_resposta_qualificacao',
        ),
        handoffCall: rodada.handoffCall,
        // e76 4o ajuste: sem `nina_context` aqui, a pendente e contada so na janela, e so com as
        // falas da IA (role 'ai'; o preview nao tem fala da equipe)
        falasDaIA: conversa.filter((m) => m.role === 'ai').map((m) => m.content),
        doCodigo: rodada.qualificacaoDoCodigo,
      });
      marcadasNoTurno = q.chavesValidas;
      liberadaPorPromessa = q.liberadaPorPromessa;
      bloqueia = q.bloqueia;
      passaSemPedido = q.passaSemPedido;
      if (q.perguntaSemResposta) perguntaSemResposta = q.perguntaSemResposta.question;
      // 17/11: a mensagem que o modelo escreveu para o bloqueio, com os mesmos filtros do texto dele.
      // e76 3o ajuste (23/11): pelo verificador, como no nina-orchestrator (so acrescenta antes).
      if (q.bloqueia) {
        const inicio = Date.now();
        const doBloqueio = await verificarMensagemDoBloqueio({
          anthropicApiUrl: ANTHROPIC_API_URL, anthropicApiKey: Deno.env.get('ANTHROPIC_API_KEY') ?? '',
          modeloPrincipal: rodada.aiSettings.model, historico: conversationHistory,
          texto: respostaDoBloqueio(rodada.handoffCall), configuracao: rodada.configuracaoDoVerificador,
          ponte: q.ponte,
        });
        console.log(`[agent-preview] verificador_bloqueio=${doBloqueio.desfecho}${doBloqueio.recusa ? ` recusa=${doBloqueio.recusa}` : ''} promessa=${doBloqueio.tirouPromessa ? 1 : 0} ` +
          `ponte=${q.ponte ? 1 : 0} ms=${Date.now() - inicio} tenant=${ctx.tenantId}`);
        texto = semCarinha(semTravessao(doBloqueio.texto));
      }
      qualificacaoCompletaNesteTurno = rodada.perguntasObrigatorias.length > 0 && q.chavesNovas.length > 0
        && q.respondidasNoTotal === rodada.perguntasObrigatorias.length;
    }
    const handoffAutomatico = !rodada.handoffCall && qualificacaoCompletaNesteTurno;
    // 6o ajuste (m13): a IA disse que a equipe confirma, sem pedido e sem pendente -> passa (como no orquestrador)
    const passaEquipeConfirma = !rodada.handoffCall && rodada.qualificacaoDoCodigo.passaEquipeConfirma === true;
    const wouldHandoff = (!!rodada.handoffCall && !bloqueia) || handoffAutomatico || passaSemPedido || passaEquipeConfirma;

    // e86 (24/11, Pessoa A): na passagem o lead le a MESMA mensagem do orquestrador: a base (texto
    // gravado) moldada a conversa e conferida; falha, erro ou mais de 5 s: a base. Sem a RPC que grava
    // (`atribuir_vendedor`), a vendedora do preview e o primeiro membro 'agent' ativo com nome da empresa;
    // sem ninguem, o generico. Leituras com service_role, filtradas por tenant_id.
    let passagem: string | null = null;
    if (wouldHandoff) {
      const inicioDaPassagem = Date.now();
      const { data: vendedora } = await admin.from('team_members').select('name')
        .eq('tenant_id', ctx.tenantId).eq('role', 'agent').neq('status', 'disabled').order('created_at').limit(1).maybeSingle();
      const nome = typeof vendedora?.name === 'string' && vendedora.name.trim() ? vendedora.name.replace(/\s+/g, ' ').trim().slice(0, 60) : null;
      const { data: dias } = await admin.from('nina_business_hours').select('weekday, opens_at, closes_at')
        .eq('tenant_id', ctx.tenantId).eq('is_closed', false).order('weekday', { ascending: true });
      const diasAbertos = (dias ?? []) as { weekday: number; opens_at: string; closes_at: string }[];
      let slot: ReturnType<typeof nextBusinessSlot> = null;
      try {
        slot = nextBusinessSlot(new Date(), {
          timezone: settings.timezone || 'America/Sao_Paulo',
          days: diasAbertos.map((d) => ({ weekday: d.weekday, opens: d.opens_at, closes: d.closes_at })),
        });
      } catch { slot = null; }
      const base = baseDaPassagem({ handoffMessage: settings.handoff_message, nome, slot, settings, diasAbertos: diasAbertos.map((d) => d.weekday) });
      const p = await mensagemDePassagem({
        anthropicApiUrl: ANTHROPIC_API_URL, anthropicApiKey: Deno.env.get('ANTHROPIC_API_KEY') ?? '', modeloPrincipal: rodada.aiSettings.model,
        base: base.texto, padrao: base.padrao,
        historico: conversationHistory,
        nomesPermitidos: [rodada.nomeDoAgente ?? '', rodada.nomeDaEmpresa ?? ''],
      });
      passagem = p.desfecho;
      console.log(`[agent-preview] passagem=${p.desfecho} ms=${Date.now() - inicioDaPassagem} fora_do_expediente=${slot ? 1 : 0} tenant=${ctx.tenantId}`);
      texto = p.texto;
    }

    if (!texto && !wouldHandoff) {
      console.error(`[agent-preview] IA sem texto tenant=${ctx.tenantId} stop_reason=${stop}`);
      return json({ error: 'ai_failed' }, 502);
    }
    if (rodada.precisaApresentar && !wouldHandoff) {
      texto = garantirApresentacao(texto, rodada.nomeDoAgente, rodada.nomeDaEmpresa);
    }

    const guards: string[] = [];
    if (rodada.guardProdutoDisparou) guards.push('invented_product');
    if (bloqueia) guards.push('handoff_bloqueado_qualificacao');

    // A UNICA escrita de dado: a IA respondeu, entao a empresa testou.
    const { error: carimboErr } = await admin
      .from('nina_settings')
      .update({ agent_tested_at: new Date().toISOString() })
      .eq('tenant_id', ctx.tenantId);
    if (carimboErr) {
      console.error(`[agent-preview] agent_tested_at NAO gravado tenant=${ctx.tenantId} codigo=${carimboErr.code}`);
    }

    console.log(
      `[agent-preview] tenant=${ctx.tenantId} mensagens=${mensagens.length} handoff=${wouldHandoff} pedido_humano=${rodada.pedidoHumano} promessa=${liberadaPorPromessa} ` +
      `incompleta=${perguntaSemResposta !== null} ` +
      `guards=${guards.join(',') || '-'} produtos=${rodada.produtosUsados.length}`,
    );

    return json({
      reply: texto,
      // e86: o desfecho da mensagem de passagem (moldada ou base_<motivo>), null sem passagem
      passagem,
      would_handoff: wouldHandoff,
      handoff_reason: wouldHandoff
        ? (handoffAutomatico ? 'Qualificação completa'
          : perguntaSemResposta ? `qualificação incompleta: ${perguntaSemResposta}`
          : passaEquipeConfirma ? 'a equipe confirma' : (rodada.handoffMotivo || null))
        : null,
      suggested_stage_name: null,
      products_used: rodada.produtosUsados,
      guards_fired: guards,
      qualificacao: marcadasNoTurno,
    });
  } catch (error) {
    // A mensagem de erro da rodada so traz status, tipo e request-id da
    // Anthropic, nunca o corpo nem a conversa.
    console.error('[agent-preview] erro inesperado:', error instanceof Error ? error.name : 'desconhecido');
    return json({ error: 'unexpected' }, 500);
  }
});
