// §8 258 (passo 2, 01/12): evento Purchase para o dataset (pixel) da Meta — FONTE UNICA do corpo.
// Usado pela Edge meta-capi-sender e pela prova (docs/provas). Nao le banco, nao le token.
//
// Envio: POST https://graph.facebook.com/v27.0/<dataset_id>/events?access_token=<token>
// Telefone, e-mail, id do contato, nome, cidade e estado so saem como SHA-256 (ja gravados assim em meta_capi_envios.*_hash).

export const GRAPH_VERSAO = 'v27.0';
// Valor aceito pela Meta para CRM/chat: confirmado na prova (docs/provas/capi-prova-*.md); tentar
// 'chat' e 'system_generated'. Enquanto a prova nao disser o contrario, 'chat'.
export const ACTION_SOURCE = 'chat';

export interface EnvioParaMeta {
  event_id: string;
  event_time: string; // timestamptz ISO
  valor: number | string;
  moeda: string; // sempre BRL hoje (moeda por empresa = item do §8)
  ctwa_clid: string | null;
  ad_id: string | null;
  ph_hash: string;
  em_hash: string | null;
  external_id_hash?: string | null;
  fn_hash?: string | null;
  ln_hash?: string | null;
  ct_hash?: string | null;
  st_hash?: string | null;
  order_id?: string | null;
  // jsonb gravado por fechar_deal_nucleo: [{product_id, nome, quantidade, preco}] ou null.
  itens?: Array<{ product_id: string; nome: string | null; quantidade: number; preco: number | string | null }> | null;
}

export function montarCorpo(
  e: EnvioParaMeta,
  opts: { testEventCode?: string | null; actionSource?: string } = {},
): Record<string, unknown> {
  const userData: Record<string, unknown> = { ph: [e.ph_hash] };
  if (e.em_hash) userData.em = [e.em_hash];
  if (e.ctwa_clid) userData.ctwa_clid = e.ctwa_clid;
  if (e.external_id_hash) userData.external_id = [e.external_id_hash];
  if (e.fn_hash) userData.fn = [e.fn_hash];
  if (e.ln_hash) userData.ln = [e.ln_hash];
  if (e.ct_hash) userData.ct = [e.ct_hash];
  if (e.st_hash) userData.st = [e.st_hash];

  const customData: Record<string, unknown> = { value: Number(e.valor), currency: e.moeda || 'BRL' };
  if (e.ad_id) customData.ad_id = e.ad_id;
  if (e.order_id) customData.order_id = e.order_id;
  const itens = Array.isArray(e.itens) ? e.itens : [];
  if (itens.length > 0) {
    customData.content_type = 'product';
    customData.content_ids = itens.map((i) => i.product_id);
    customData.content_name = itens.map((i) => i.nome).filter((n): n is string => !!n).join(', ');
    // item_price so quando o preco existe: nunca inventar 0.
    customData.contents = itens.map((i) => ({
      id: i.product_id,
      quantity: i.quantidade,
      ...(i.preco == null ? {} : { item_price: Number(i.preco) }),
    }));
  }

  const corpo: Record<string, unknown> = {
    data: [{
      event_name: 'Purchase',
      event_time: Math.floor(new Date(e.event_time).getTime() / 1000),
      event_id: e.event_id,
      action_source: opts.actionSource ?? ACTION_SOURCE,
      user_data: userData,
      custom_data: customData,
    }],
  };
  if (opts.testEventCode) corpo.test_event_code = opts.testEventCode;
  return corpo;
}

// A URL leva o token: NUNCA logar nem devolver este valor.
export function urlDoEnvio(datasetId: string, token: string): string {
  return `https://graph.facebook.com/${GRAPH_VERSAO}/${encodeURIComponent(datasetId)}/events?access_token=${encodeURIComponent(token)}`;
}

// Resultado resumido: codigo curto, nunca o corpo da Meta (pode ecoar dado do evento).
export function resumoDaResposta(status: number, corpo: unknown): { ok: boolean; resumo: string } {
  const recebidos = (corpo as { events_received?: unknown } | null)?.events_received;
  if (status >= 200 && status < 300 && typeof recebidos === 'number' && recebidos >= 1) {
    return { ok: true, resumo: 'ok' };
  }
  const cod = (corpo as { error?: { code?: unknown } } | null)?.error?.code;
  const codigo = typeof cod === 'number' ? `_${cod}` : '';
  return { ok: false, resumo: `http_${status}${codigo}`.slice(0, 40) };
}

export const MAX_TENTATIVAS = 5;
// 5 min, 15 min, 1 h, 4 h entre tentativas; a 5a que falhar fecha a linha como 'falhou'.
export function proximaTentativaEmMs(tentativasFeitas: number): number | null {
  const passos = [5, 15, 60, 240].map((m) => m * 60_000);
  return tentativasFeitas >= MAX_TENTATIVAS ? null : passos[tentativasFeitas - 1] ?? passos[passos.length - 1];
}
