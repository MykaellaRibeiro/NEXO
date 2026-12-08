// MENSAGEM RESPONDIDA ("marcada") na entrada da Evolution — 17/11.
//
// A marcacao vem em `contextInfo.stanzaId` (id da mensagem original no WhatsApp) e
// `contextInfo.quotedMessage` (copia do que foi marcado). Conferido no banco em 17/11:
// nas 270 marcacoes de 30 dias o `contextInfo` esta no nivel do evento (`data`, que o
// parser guarda em `m.raw`); em 15 delas tambem dentro de `data.message.<tipo>`, com o
// mesmo stanzaId. Lemos o do evento e, sem ele, o de dentro da mensagem.
//
// A original e procurada por `whatsapp_message_id` NO MESMO TENANT (o id do WhatsApp
// nao e unico entre empresas: 8 das 270 tem original com o mesmo id em outro tenant).
// Achou: `messages.reply_to_id`. Nao achou (mensagem de antes do Nexo, ou erro na
// busca): `metadata.resposta_a = { stanza_id, trecho, tipo }`, e a mensagem entra igual.
//
// Roda com service_role (bypassa RLS): o `.eq('tenant_id')` e a tranca.

// deno-lint-ignore no-explicit-any
type Db = any;

export const TRECHO_MAX = 80;

export type RespostaA = { stanza_id: string; trecho: string | null; tipo: string };
export type Resposta = { replyToId: string | null; respostaA: RespostaA | null; codigo?: string };

const texto = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : null;

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : null);

export function marcacaoDe(raw: unknown): { stanzaId: string; citado: Obj | null } | null {
  const r = obj(raw);
  let ci = obj(r?.contextInfo);
  if (!texto(ci?.stanzaId)) {
    ci = Object.values(obj(r?.message) ?? {}).map((v) => obj(obj(v)?.contextInfo)).find((c) => texto(c?.stanzaId)) ?? null;
  }
  const stanzaId = texto(ci?.stanzaId);
  if (!stanzaId) return null;
  return { stanzaId, citado: obj(ci?.quotedMessage) };
}

/** Tipo (os valores de `messages.type`) e trecho de ate 80 caracteres do que foi marcado. */
export function resumoDoCitado(q: Obj | null): { trecho: string | null; tipo: string } {
  const doc = obj(q?.documentMessage) ?? obj(obj(obj(q?.documentWithCaptionMessage)?.message)?.documentMessage);
  const [tipo, t] =
    q?.conversation !== undefined || q?.extendedTextMessage ? ['text', texto(q?.conversation) ?? texto(q?.extendedTextMessage?.text)]
    : q?.imageMessage ? ['image', texto(q.imageMessage.caption)]
    : q?.videoMessage ? ['video', texto(q.videoMessage.caption)]
    : q?.audioMessage ? ['audio', null]
    : doc ? ['document', texto(doc.caption) ?? texto(doc.fileName)]
    : ['outro', null];
  return { tipo, trecho: t ? t.slice(0, TRECHO_MAX) : null };
}

export async function respostaDaMensagem(sb: Db, tenantId: string, raw: unknown): Promise<Resposta | null> {
  const marcacao = marcacaoDe(raw);
  if (!marcacao) return null;
  const semOriginal = (codigo?: string): Resposta => ({
    replyToId: null,
    respostaA: { stanza_id: marcacao.stanzaId, ...resumoDoCitado(marcacao.citado) },
    ...(codigo ? { codigo } : {}),
  });
  try {
    const { data, error } = await sb.from('messages')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('whatsapp_message_id', marcacao.stanzaId)
      .maybeSingle();
    if (data?.id) return { replyToId: String(data.id), respostaA: null };
    // `error.code` vazio = falha de rede (o supabase-js devolve sem codigo).
    return semOriginal(error ? String(error.code || 'sem_codigo') : undefined);
  } catch {
    // Banco fora / timeout que lanca: a mensagem entra igual, sem reply_to_id.
    return semOriginal('excecao');
  }
}
