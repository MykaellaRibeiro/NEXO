// D05 · entregue e lida, UMA regra para os três provedores (Evolution, Z-API, Meta).
//
// - Só avança: sent -> delivered -> read. Nunca volta (um "entregue" atrasado não
//   desfaz um "lida") e nunca mexe em `failed` nem em `processing`.
// - `failed` vem do sender (com o motivo em `metadata.erro_envio`) e, desde o §8 142 (a),
//   também do status `failed` da META (`gravarFalhaDaMeta`, com o código). O "erro" da
//   Evolution e da Z-API segue ignorado (decisão de 09/11/2026).
// - Toda escrita leva o `tenant_id` do tenant que o webhook autenticou: quem chama
//   roda com service_role e o filtro é a tranca (antes, Z-API e Meta filtravam só
//   por `whatsapp_message_id`).

export type Entrega = 'delivered' | 'read';

/** De qual status cada passo pode partir. */
const DE_ONDE: Record<Entrega, string[]> = {
  delivered: ['sent'],
  read: ['sent', 'delivered'],
};

/** Evolution v2 (`messages.update`): texto ou o número do Baileys (3 = entregue, 4 = lida, 5 = tocada). */
export function entregaDaEvolution(status: unknown): Entrega | null {
  if (status === 'DELIVERY_ACK' || status === 3) return 'delivered';
  if (status === 'READ' || status === 'PLAYED' || status === 4 || status === 5) return 'read';
  return null; // PENDING, SERVER_ACK (já é `sent`), ERROR (ignorado), desconhecido
}

/** Z-API (`MessageStatusCallback`, minúsculas pelo parser). */
export function entregaDaZapi(status: unknown): Entrega | null {
  if (status === 'received' || status === 'delivered') return 'delivered';
  if (status === 'read' || status === 'played') return 'read';
  return null; // sent (já é), read_by_me (o NOSSO lado leu a do lead), failed (ignorado), desconhecido
}

/** Meta Cloud API (`value.statuses[].status`). */
export function entregaDaMeta(status: unknown): Entrega | null {
  if (status === 'delivered') return 'delivered';
  if (status === 'read') return 'read';
  return null; // sent (já é), failed (gravarFalhaDaMeta), desconhecido
}

// ---------- §8 142 (a): falha da Meta com o código ----------
// 131047 = "Re-engagement message": mais de 24h desde a última mensagem do lead; fora
// da janela a Meta só aceita modelo de mensagem (template). A tela traduz o motivo
// (`src/lib/chatMedia.ts`, `motivoDaFalha`).
export const FORA_DA_JANELA_24H = 'fora_da_janela_24h';

/** Código de erro da Meta → motivo para `metadata.erro_envio` (null = sem motivo próprio). */
export function motivoDoCodigoMeta(codigo: unknown): string | null {
  return String(codigo ?? '') === '131047' ? FORA_DA_JANELA_24H : null;
}

/** Código do 1º erro de um `value.statuses[]` da Meta (`errors[0].code`), em texto. */
export function codigoDaFalhaMeta(status: unknown): string | null {
  const code = (status as { errors?: { code?: unknown }[] } | null)?.errors?.[0]?.code;
  return typeof code === 'number' || (typeof code === 'string' && code !== '') ? String(code) : null;
}

/**
 * Códigos da Meta que NÃO melhoram com as 3 tentativas do sender (1 a 3 min): o
 * envio falha na hora (decisão do tech lead, 13/11). Classificação pela página de
 * erros da Cloud API (developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes,
 * lida em 13/11): a mensagem (131047 fora da janela, 131026 não entregável, 131050
 * parou de receber, 131051 tipo, 131021, 131053 mídia), o pedido (100, 131008, 131009),
 * modelo e Flow (1320xx), e a conta/credencial (0, 3, 10, 190, 200-299, 368, 1310xx de
 * permissão, conta, pagamento, registro e qualidade; 133010). 131049 pede 24h.
 * FICAM com as tentativas (a página manda esperar/tentar de novo): 1, 2, 4, 130429,
 * 131000, 131016, 131056, 131057, 133004, 132069.
 */
const CODIGOS_PERMANENTES_META = new Set([
  '0', '3', '10', '100', '190', '368',
  '130403', '130472',
  '131005', '131008', '131009', '131021', '131026', '131031', '131042', '131045', '131047', '131048', '131049',
  '131050', '131051', '131053',
  '132000', '132001', '132005', '132007', '132012', '132015', '132016', '132068',
  '133000', '133010',
]);

/** Erro da Meta (`MetaApiError`) com código permanente: o sender não tenta de novo. */
export function falhaPermanenteDaMeta(error: unknown): boolean {
  if (!(error instanceof Error) || error.name !== 'MetaApiError') return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== 'string' || !/^\d+$/.test(code)) return false;
  const n = Number(code);
  return CODIGOS_PERMANENTES_META.has(code) || (n >= 200 && n <= 299);
}

/**
 * O que o whatsapp-sender grava em `metadata` quando o envio falha. Erro da Meta
 * (`MetaApiError`, lançado pelo provider com o `code` dela): o motivo do código, ou
 * `meta_<código>`, e o código em `erro_codigo`. Qualquer outro erro: o texto de hoje.
 */
export function falhaDoEnvio(error: unknown, textoDoErro: string): { erro_envio: string; erro_codigo?: string } {
  const code = error instanceof Error && error.name === 'MetaApiError' ? (error as { code?: unknown }).code : null;
  if (typeof code !== 'string' || code === '') return { erro_envio: textoDoErro };
  return { erro_envio: motivoDoCodigoMeta(code) ?? textoDoErro, erro_codigo: code };
}

/**
 * Status `failed` da Meta: a mensagem DESTE tenant que estava `sent` ou `delivered`
 * vira `failed`, com `metadata.erro_envio` (motivo do código, ou `meta_<código>`) e
 * `metadata.erro_codigo`. `read` e `failed` não mudam; `processing` também não (ainda
 * sem `whatsapp_message_id`). Devolve quantas linhas mudaram; erro de banco -1, só o
 * `code` no log. Roda com service_role: o `tenant_id` no filtro é a tranca.
 */
// deno-lint-ignore no-explicit-any
export async function gravarFalhaDaMeta(sb: any, tenantId: string, whatsappMessageId: unknown, codigo: string | null): Promise<number> {
  if (typeof whatsappMessageId !== 'string' || whatsappMessageId === '') return 0;
  const falhou = (error: { code?: string } | null) => {
    console.error(JSON.stringify({ evento: 'status_falha_falhou', tenant_id: tenantId, code: error?.code ?? null }));
    return -1;
  };
  const { data: linhas, error: erroLer } = await sb.from('messages')
    .select('id, metadata')
    .eq('tenant_id', tenantId)
    .eq('whatsapp_message_id', whatsappMessageId)
    .in('status', ['sent', 'delivered']);
  if (erroLer) return falhou(erroLer);
  let mudou = 0;
  for (const m of (linhas ?? []) as { id: string; metadata: Record<string, unknown> | null }[]) {
    const metadata = {
      ...(m.metadata ?? {}),
      erro_envio: motivoDoCodigoMeta(codigo) ?? `meta_${codigo ?? 'sem_codigo'}`,
      ...(codigo ? { erro_codigo: codigo } : {}),
    };
    const { data, error } = await sb.from('messages')
      .update({ status: 'failed', metadata })
      .eq('id', m.id)
      .eq('tenant_id', tenantId)
      .in('status', ['sent', 'delivered']) // um "lida" que chegou no meio não volta
      .select('id');
    if (error) return falhou(error);
    mudou += Array.isArray(data) ? data.length : 0;
  }
  return mudou;
}

/**
 * Grava o passo se a mensagem DESTE tenant estiver num status de onde ele pode
 * partir. Devolve quantas linhas mudaram (0 = id de outro tenant, desconhecido,
 * ou já estava à frente); erro de banco devolve -1 e só o `code` vai para o log.
 */
// deno-lint-ignore no-explicit-any
export async function gravarEntrega(sb: any, tenantId: string, whatsappMessageId: unknown, entrega: Entrega): Promise<number> {
  if (typeof whatsappMessageId !== 'string' || whatsappMessageId === '') return 0;
  const agora = new Date().toISOString();
  const { data, error } = await sb.from('messages')
    .update(entrega === 'delivered' ? { status: 'delivered', delivered_at: agora } : { status: 'read', read_at: agora })
    .eq('tenant_id', tenantId)
    .eq('whatsapp_message_id', whatsappMessageId)
    .in('status', DE_ONDE[entrega])
    .select('id');
  if (error) {
    console.error(JSON.stringify({ evento: 'status_entrega_falhou', tenant_id: tenantId, code: error.code ?? null }));
    return -1;
  }
  return Array.isArray(data) ? data.length : 0;
}
