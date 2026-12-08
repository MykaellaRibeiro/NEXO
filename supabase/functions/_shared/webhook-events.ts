// webhook_events (D03, docs/05-BACKEND.md §2): 1 mensagem recebida = 1 linha,
// gravada pelo webhook ANTES de processar, unica por (tenant_id, provider, event_id).
// Substitui a `zapi_webhook_log` (que guardava o payload cru).
//
// UNICO POR EMPRESA (D03): (tenant_id, provider, event_id) — ver `daEmpresa` abaixo.
//
// FALHA ABERTA EM TUDO: qualquer erro aqui devolve 'processar' e o webhook
// segue. Perder a linha do rastro e aceitavel; perder o lead nao.
//
// REENVIO: o provedor reenvia quando a primeira tentativa falhou. Por isso a
// duplicata so e pulada se a linha que ja existe tem `processed_at`; com
// `processed_at` vazio (a tentativa anterior caiu no meio), processa de novo.
// A `messages` continua com o proprio unico (`whatsapp_message_id`): processar
// de novo nao duplica mensagem.
//
// PAYLOAD MINIMO: so o que diz "o que chegou" — tipo, instancia, horario do
// provedor. Nunca texto da mensagem, telefone, midia/base64, header ou segredo.
// Quem chama monta com `resumoEvento`.
//
// Roda com service_role (bypassa RLS); a tabela nao tem policy nem grant para
// anon/authenticated. Toda linha leva o `tenant_id` ja resolvido pelo webhook.

export type Provedor = 'evolution' | 'zapi' | 'cloud_api';
export type Decisao = 'processar' | 'ja_processado';

export type ResumoEvento = { tipo: string | null; instancia: string | null; ts_provedor: string | number | null };

export function resumoEvento(tipo: unknown, instancia: unknown, ts: unknown): ResumoEvento {
  const texto = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : null);
  return {
    tipo: texto(tipo),
    instancia: texto(instancia),
    ts_provedor: typeof ts === 'number' || typeof ts === 'string' ? ts : null,
  };
}

// deno-lint-ignore no-explicit-any
type Cliente = any;

// D03: a deduplicacao e POR EMPRESA — unico (tenant_id, provider, event_id),
// `nulls not distinct` (migration 20261110060000). O mesmo id em duas empresas
// sao dois eventos; o upsert, a releitura e o fechamento levam o `tenant_id`.
// deno-lint-ignore no-explicit-any
const daEmpresa = (q: any, tenantId: string | null) => (tenantId ? q.eq('tenant_id', tenantId) : q.is('tenant_id', null));

/** Grava o evento. 'ja_processado' so quando a linha ja existia COM `processed_at`. */
export async function registrarEvento(
  sb: Cliente,
  ev: { provider: Provedor; eventId: string | null | undefined; tenantId: string | null; resumo: ResumoEvento },
): Promise<Decisao> {
  if (!ev.eventId) return 'processar';
  try {
    const { data, error } = await sb.from('webhook_events')
      .upsert(
        { provider: ev.provider, event_id: ev.eventId, tenant_id: ev.tenantId, payload: ev.resumo },
        { onConflict: 'tenant_id,provider,event_id', ignoreDuplicates: true },
      )
      .select('id');
    if (error) {
      console.error(`[webhook_events] registro falhou (${ev.provider}) codigo=${error.code ?? '?'} — seguindo sem rastro`);
      return 'processar';
    }
    if (Array.isArray(data) && data.length > 0) return 'processar'; // linha nova

    const { data: existente, error: erroLeitura } = await daEmpresa(sb.from('webhook_events')
      .select('processed_at')
      .eq('provider', ev.provider)
      .eq('event_id', ev.eventId), ev.tenantId)
      .maybeSingle();
    if (erroLeitura) return 'processar';
    return existente?.processed_at ? 'ja_processado' : 'processar';
  } catch (e) {
    console.error(`[webhook_events] excecao no registro (${ev.provider}): ${e instanceof Error ? e.name : 'erro'} — seguindo sem rastro`);
    return 'processar';
  }
}

/** Fecha o evento: `erro` nulo = processado; senao grava o motivo (curto) e deixa `processed_at` vazio. */
export async function marcarEvento(sb: Cliente, provider: Provedor, tenantId: string | null, eventId: string | null | undefined, erro: string | null): Promise<void> {
  if (!eventId) return;
  try {
    const patch = erro
      ? { error: erro.slice(0, 300) }
      : { processed_at: new Date().toISOString(), error: null };
    // D03: so o evento DESTA empresa (o mesmo id em outra empresa e outro evento).
    const { error } = await daEmpresa(sb.from('webhook_events').update(patch).eq('provider', provider).eq('event_id', eventId), tenantId);
    if (error) console.error(`[webhook_events] marcar falhou (${provider}) codigo=${error.code ?? '?'}`);
  } catch (e) {
    console.error(`[webhook_events] excecao ao marcar (${provider}): ${e instanceof Error ? e.name : 'erro'}`);
  }
}

// ---------------------------------------------------------------------------
// e87 · CAIXA DE ENTRADA (so Evolution). O evento inteiro fica em `corpo` ANTES de
// processar; o processamento fecha a linha com um dos desfechos abaixo. Falhou por
// banco (`retentar`): o cron `reenviar_eventos_pendentes` (20261125235000) reenvia o
// `corpo` ao proprio webhook. ONDE O CORPO E APAGADO: `fecharEntrada` com `processado`
// ou `descartado` (aqui) e, para o que ficou pendente (`parado`, `retentar` esgotado),
// o cron `limpar_corpo_webhook_events` com mais de 15 dias (mesma migration).
// O `corpo` tem texto e telefone do lead: nunca vai para log.
// ---------------------------------------------------------------------------

export type Entrada = { guardado: boolean; jaProcessado: boolean; tentativas: number };

/**
 * Grava o evento com o corpo. Linha que ja existia (reenvio da Evolution ou do cron):
 * le `processed_at` e `tentativas`. Erro de banco: `guardado: false` e o webhook segue
 * como antes (falha aberta; sem copia guardada, a falha volta a ser 500).
 */
export async function guardarEntrada(
  sb: Cliente,
  ev: { provider: Provedor; eventId: string | null | undefined; tenantId: string; resumo: ResumoEvento; corpo: unknown },
): Promise<Entrada> {
  const semCopia: Entrada = { guardado: false, jaProcessado: false, tentativas: 0 };
  if (!ev.eventId) return semCopia;
  try {
    const { data, error } = await sb.from('webhook_events')
      .upsert(
        { provider: ev.provider, event_id: ev.eventId, tenant_id: ev.tenantId, payload: ev.resumo, corpo: ev.corpo },
        { onConflict: 'tenant_id,provider,event_id', ignoreDuplicates: true },
      )
      .select('id');
    if (error) {
      console.error(`[webhook_events] entrada nao guardada (${ev.provider}) codigo=${error.code ?? '?'} — processando sem copia`);
      return semCopia;
    }
    if (Array.isArray(data) && data.length > 0) return { guardado: true, jaProcessado: false, tentativas: 0 };

    const { data: existente, error: erroLeitura } = await sb.from('webhook_events')
      .select('processed_at, tentativas, tem_corpo:corpo->>event')
      .eq('tenant_id', ev.tenantId)
      .eq('provider', ev.provider)
      .eq('event_id', ev.eventId)
      .maybeSingle();
    if (erroLeitura || !existente) return semCopia;
    return {
      // Linha de antes da e87 (ou com o corpo ja apagado): sem copia para reenviar.
      guardado: existente.tem_corpo != null,
      jaProcessado: Boolean(existente.processed_at),
      tentativas: Number(existente.tentativas) || 0,
    };
  } catch (e) {
    console.error(`[webhook_events] excecao ao guardar entrada (${ev.provider}): ${e instanceof Error ? e.name : 'erro'}`);
    return semCopia;
  }
}

/**
 * processado: fim (corpo apagado). descartado: nao processa e nao volta (corpo apagado,
 * `processed_at` vazio como o W05). parado: espera alguem (corpo fica, some em 15 dias).
 * retentar: falha de banco; na 1a tentativa agenda o cron para daqui a 1 min (as
 * seguintes ja foram agendadas pelo proprio cron).
 * aguardar (e100): parado com a proxima volta marcada (`proximaEm`) — o LID sem numero,
 * que o cron manda de novo ao webhook para outra busca, ate o corpo sumir (15 dias).
 */
export type Desfecho = {
  tipo: 'processado' | 'descartado' | 'parado' | 'retentar' | 'aguardar';
  motivo: string | null;
  proximaEm?: string;
};

export const ESPERA_PRIMEIRA_NOVA_TENTATIVA_MS = 60_000;

export function patchDoDesfecho(d: Desfecho, tentativas: number, agoraMs: number): Record<string, unknown> {
  const motivo = d.motivo ? d.motivo.slice(0, 300) : null;
  switch (d.tipo) {
    case 'processado':
      return { processed_at: new Date(agoraMs).toISOString(), error: motivo, corpo: null, proxima_tentativa: null };
    case 'descartado':
      return { error: motivo, corpo: null, proxima_tentativa: null };
    case 'parado':
      return { error: motivo, proxima_tentativa: null };
    case 'aguardar':
      return { error: motivo, proxima_tentativa: d.proximaEm ?? null };
    case 'retentar':
      return tentativas === 0
        ? { error: motivo, proxima_tentativa: new Date(agoraMs + ESPERA_PRIMEIRA_NOVA_TENTATIVA_MS).toISOString() }
        : { error: motivo };
  }
}

/**
 * Fecha a linha da entrada desta empresa. Falha so loga (codigo).
 * E87-C1: devolve se o fechamento foi gravado — quem responde 200 por causa de uma nova
 * tentativa so pode faze-lo com o `retentar` gravado (senao nada reenvia).
 */
export async function fecharEntrada(
  sb: Cliente, provider: Provedor, tenantId: string, eventId: string | null | undefined, d: Desfecho, tentativas: number,
): Promise<boolean> {
  if (!eventId) return false;
  try {
    const { error } = await sb.from('webhook_events')
      .update(patchDoDesfecho(d, tentativas, Date.now()))
      .eq('tenant_id', tenantId)
      .eq('provider', provider)
      .eq('event_id', eventId);
    if (error) {
      console.error(`[webhook_events] fechar entrada falhou (${provider}) codigo=${error.code ?? '?'}`);
      return false;
    }
    return true;
  } catch (e) {
    console.error(`[webhook_events] excecao ao fechar entrada (${provider}): ${e instanceof Error ? e.name : 'erro'}`);
    return false;
  }
}

/**
 * W05 · empresa arquivada (`tenants.deleted_at` não nulo): cada mensagem fica no
 * `webhook_events` com `error = 'tenant_arquivado'` e NÃO é processada (nada de
 * contato, conversa, mensagem ou fila). Quem chama já conferiu o segredo.
 * Devolve quantas foram descartadas (reenvio já processado não conta de novo).
 */
export const TENANT_ARQUIVADO = 'tenant_arquivado';

export async function descartarEmpresaArquivada(
  sb: Cliente,
  provider: Provedor,
  tenantId: string,
  eventos: Array<{ eventId: string | null | undefined; resumo: ResumoEvento }>,
): Promise<number> {
  let descartadas = 0;
  for (const ev of eventos) {
    const decisao = await registrarEvento(sb, { provider, eventId: ev.eventId, tenantId, resumo: ev.resumo });
    if (decisao === 'ja_processado') continue;
    await marcarEvento(sb, provider, tenantId, ev.eventId, TENANT_ARQUIVADO);
    descartadas++;
  }
  return descartadas;
}
