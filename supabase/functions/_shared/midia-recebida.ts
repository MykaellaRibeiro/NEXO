// Mídia recebida no Storage (parte a; decisão do tech lead em 10/11).
//
// A mídia que o LEAD manda (imagem, áudio, vídeo, documento) sobe para o bucket
// PRIVADO `chat-media`, no mesmo caminho de 3 níveis do anexo do atendente
// (`api.ts:2725-2733`, `whatsapp-sender/midia.ts`):
//   <tenant_id>/<conversation_id>/<uuid>.<ext>
// e o CAMINHO (nunca URL) vai para `messages.media_url`. A tela assina na hora de
// mostrar; o RLS do bucket deixa ler só membro do tenant da 1ª pasta.
//
// QUEM CHAMA: os 3 webhooks, em `EdgeRuntime.waitUntil` DEPOIS do insert da
// mensagem — a resposta ao provedor não espera o upload. O `tenant_id` e o
// `conversation_id` vêm da LINHA GRAVADA (`messages`), nunca do payload.
//
// RODA COM service_role (bypassa RLS e o Storage aceita qualquer pasta): a tranca
// é o caminho montado só com os ids da linha (UUIDs conferidos) e o `.eq('tenant_id')`
// no UPDATE. Falha NUNCA lança: deixa `media_url` nulo e loga só o código.
//
// BASE64: o `metadata.raw.message.base64` (Evolution) sai SÓ quando o upload deu
// certo (decisão 3 = b) — na falha ele fica, para o backfill recuperar o arquivo.
//
// BYTES: `buscarBytesDaMidia` é a escada que o `message-grouper` já usava para o
// áudio (movida para cá, a mesma para os dois): base64 no payload da Evolution →
// `downloadMedia(key.id)` da Evolution → URL da Z-API → `media_id` da Meta com o
// token da própria empresa.
import { COLUNAS_DO_PROVEDOR, providerFromSettings } from './whatsapp-provider.ts';

export const BUCKET_MIDIA = 'chat-media';
export const TIPOS_DE_MIDIA = ['image', 'audio', 'video', 'document'] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A REGRA DO CAMINHO (exportada para o backfill da sessão A):
 * `<tenant_id>/<conversation_id>/<uuid>.<ext>`. Recusa id que não seja UUID — o que
 * barra `..`, barra e pasta vazia — e extensão fora de `[a-z0-9]{1,8}`.
 */
export function caminhoDaMidiaRecebida(tenantId: string, conversationId: string, ext: string, id: string = crypto.randomUUID()): string {
  if (!UUID.test(String(tenantId)) || !UUID.test(String(conversationId)) || !UUID.test(String(id))) {
    throw new Error('caminho_invalido');
  }
  const e = String(ext).toLowerCase();
  if (!/^[a-z0-9]{1,8}$/.test(e)) throw new Error('extensao_invalida');
  return `${tenantId.toLowerCase()}/${conversationId.toLowerCase()}/${id.toLowerCase()}.${e}`;
}

/** `audio/ogg; codecs=opus` → `audio/ogg`. O bucket compara a lista sem parâmetros. */
export function tipoSemParametros(mime: string | null | undefined): string | null {
  const t = String(mime ?? '').split(';')[0].trim().toLowerCase();
  return t || null;
}

const EXTENSOES: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'text/plain': 'txt', 'text/csv': 'csv',
  'application/zip': 'zip', 'application/x-zip-compressed': 'zip',
  'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/webm': 'webm', 'audio/aac': 'aac', 'audio/amr': 'amr',
  'video/mp4': 'mp4',
};
export function extensaoDoTipo(mime: string | null): string {
  return (mime && EXTENSOES[mime]) || 'bin';
}

// Tipo quando o provedor não diz: o padrão do WhatsApp para cada mídia. Documento
// sem tipo fica `application/octet-stream`, que o bucket recusa (falha logada).
const TIPO_PADRAO: Record<string, string> = { image: 'image/jpeg', audio: 'audio/ogg', video: 'video/mp4', document: 'application/octet-stream' };

/** Cópia do metadata sem o binário da Evolution (`raw.message.base64` e `raw.base64`). */
// deno-lint-ignore no-explicit-any
export function semBase64(metadata: any): any {
  if (!metadata || typeof metadata !== 'object') return metadata;
  const raw = metadata.raw;
  if (!raw || typeof raw !== 'object') return { ...metadata };
  const { base64: _b, ...rawSem } = raw;
  if (rawSem.message && typeof rawSem.message === 'object') {
    const { base64: _m, ...mensagemSem } = rawSem.message;
    rawSem.message = mensagemSem;
  }
  return { ...metadata, raw: rawSem };
}

/**
 * Bytes da mídia, por provider — QUATRO degraus, nesta ordem (era o
 * `buscarBytesDeAudio` do message-grouper):
 *   Evolution  1o) `message_data.message.base64` — o binário no próprio payload.
 *                  MEDIDO em 09/09/2026: nos 7 áudios recebidos NÃO veio. Fica
 *                  como caminho barato caso a instância passe a mandar.
 *              2o) `message_data.key.id` → `/chat/getBase64FromMediaMessage`
 *                  (whatsapp-provider): o que a Evolution manda no webhook é o
 *                  blob cifrado do WhatsApp, e só o servidor dela decifra.
 *   Z-API      URL direta em `message_data.media_url`; `downloadMedia(_, url)`.
 *   Meta       id de mídia em `metadata.media_id` (ou `<tipo>.id` na mensagem crua);
 *              `downloadMedia(id)` resolve a URL no Graph com o token do tenant.
 * O degrau do `key.id` exige rótulo `evolution`: `key.id` existe nas três pontas, e
 * mandar o id da Meta ao endpoint da Evolution seria chamada errada por construção.
 * Devolve `bytes: null` com `erro` preenchido — nunca lança.
 */
export async function buscarBytesDaMidia(
  // deno-lint-ignore no-explicit-any
  messageData: any,
  // deno-lint-ignore no-explicit-any
  dbMsg: any,
  // deno-lint-ignore no-explicit-any
  obterProvider: () => Promise<any | null>,
): Promise<{ bytes: ArrayBuffer | null; origem: string; erro: string | null }> {
  // ---- Evolution, 1o degrau: base64 no payload ----
  const base64 = messageData?.message?.base64;
  if (typeof base64 === 'string' && base64.length > 0) {
    try {
      const binario = atob(base64);
      const bytes = new Uint8Array(binario.length);
      for (let i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
      return { bytes: bytes.buffer, origem: 'evolution_base64', erro: null };
    } catch (err) {
      return { bytes: null, origem: 'evolution_base64', erro: `base64 invalido: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  // ---- Evolution, 2o degrau: endpoint de mídia com o `key.id` ----
  const ehEvolution = messageData?.provider === 'evolution' || dbMsg?.metadata?.provider === 'evolution';
  const keyId = messageData?.key?.id;
  if (ehEvolution && typeof keyId === 'string' && keyId.length > 0) {
    const provider = await obterProvider();
    if (!provider) return { bytes: null, origem: 'evolution_key_id', erro: 'provider nao instanciado' };
    try {
      const bytes = await provider.downloadMedia(keyId);
      return {
        bytes,
        origem: 'evolution_key_id',
        // O motivo detalhado já saiu no log do provider, com status e corpo.
        erro: bytes ? null : 'downloadMedia devolveu null — ver a linha [Evolution] logo acima, com status e corpo',
      };
    } catch (err) {
      return { bytes: null, origem: 'evolution_key_id', erro: err instanceof Error ? err.message : String(err) };
    }
  }

  // ---- Z-API: URL direta ----
  const mediaUrl = messageData?.media_url;
  if (typeof mediaUrl === 'string' && mediaUrl.length > 0) {
    const provider = await obterProvider();
    if (!provider) return { bytes: null, origem: 'zapi_url', erro: 'provider nao instanciado' };
    try {
      const bytes = await provider.downloadMedia('', mediaUrl);
      return { bytes, origem: 'zapi_url', erro: bytes ? null : 'downloadMedia devolveu null (URL recusou o download)' };
    } catch (err) {
      return { bytes: null, origem: 'zapi_url', erro: err instanceof Error ? err.message : String(err) };
    }
  }

  // ---- Meta: id de mídia ----
  const mediaId = dbMsg?.metadata?.media_id ?? messageData?.audio?.id ?? messageData?.image?.id
    ?? messageData?.video?.id ?? messageData?.document?.id;
  if (typeof mediaId === 'string' && mediaId.length > 0) {
    const provider = await obterProvider();
    if (!provider) return { bytes: null, origem: 'meta_media_id', erro: 'provider nao instanciado' };
    try {
      const bytes = await provider.downloadMedia(mediaId);
      return { bytes, origem: 'meta_media_id', erro: bytes ? null : 'downloadMedia devolveu null (Graph recusou id ou URL)' };
    } catch (err) {
      return { bytes: null, origem: 'meta_media_id', erro: err instanceof Error ? err.message : String(err) };
    }
  }

  return { bytes: null, origem: 'sem_fonte', erro: null };
}

// deno-lint-ignore no-explicit-any
type Cliente = any;
type LinhaGravada = {
  id: string;
  tenant_id: string;
  conversation_id: string;
  type?: string | null;
  media_type?: string | null;
  // deno-lint-ignore no-explicit-any
  metadata?: any;
};
export type ResultadoMidia = 'guardada' | 'sem_midia' | 'sem_bytes' | 'falhou';

// Só código e id da mensagem no log — nunca caminho, nome de arquivo, telefone ou conteúdo.
const logar = (evento: string, messageId: string, codigo: string) =>
  console.error(`[midia-recebida] ${evento} message=${messageId} codigo=${codigo}`);

/** Tipo da mídia pelo que o provedor disse, sem parâmetros, com o padrão do WhatsApp na falta. */
// deno-lint-ignore no-explicit-any
function tipoDaMidia(linha: LinhaGravada, messageData: any, midia: string): string {
  const evo = messageData?.message?.[`${midia}Message`]?.mimetype;
  return tipoSemParametros(linha.metadata?.mime_type ?? messageData?.[midia]?.mime_type ?? evo) ?? TIPO_PADRAO[midia];
}

/**
 * Sobe a mídia da linha gravada para o `chat-media` e grava o caminho em
 * `messages.media_url`. `messageData` é o mesmo objeto que o webhook põe na
 * `message_grouping_queue` (Evolution/Z-API) ou a mensagem crua da Meta.
 * NUNCA lança. Devolve o desfecho para teste e log de quem chama.
 */
// deno-lint-ignore no-explicit-any
export async function guardarMidiaRecebida(sb: Cliente, linha: LinhaGravada, messageData: any): Promise<ResultadoMidia> {
  const midia = String(linha?.media_type ?? linha?.type ?? '');
  if (!(TIPOS_DE_MIDIA as readonly string[]).includes(midia)) return 'sem_midia';
  try {
    let caminho: string;
    const tipo = tipoDaMidia(linha, messageData, midia);
    try {
      caminho = caminhoDaMidiaRecebida(linha.tenant_id, linha.conversation_id, extensaoDoTipo(tipo));
    } catch (e) {
      logar('caminho_recusado', linha?.id, e instanceof Error ? e.message : 'erro');
      return 'falhou';
    }

    // Provider PREGUIÇOSO, das settings da EMPRESA DA LINHA (token da própria empresa).
    let provider: unknown = null;
    const obterProvider = async () => {
      if (provider) return provider;
      const { data: settings, error } = await sb.from('nina_settings').select(COLUNAS_DO_PROVEDOR).eq('tenant_id', linha.tenant_id).maybeSingle();
      if (error || !settings) return null;
      try { provider = providerFromSettings(settings); } catch { provider = null; }
      return provider;
    };
    const { bytes, origem } = await buscarBytesDaMidia(messageData, linha, obterProvider);
    if (!bytes || bytes.byteLength === 0) {
      logar('sem_bytes', linha.id, origem);
      return 'sem_bytes';
    }

    const { error: erroUpload } = await sb.storage.from(BUCKET_MIDIA).upload(caminho, new Uint8Array(bytes), { contentType: tipo, upsert: false });
    if (erroUpload) {
      logar('upload_falhou', linha.id, String(erroUpload.statusCode ?? erroUpload.name ?? 'erro'));
      return 'falhou';
    }

    // Metadata RELIDO na hora (o message-grouper pode ter gravado o dele no meio) e
    // sem o base64 — só agora, com o arquivo já no bucket.
    const { data: atual } = await sb.from('messages').select('metadata').eq('id', linha.id).eq('tenant_id', linha.tenant_id).maybeSingle();
    const metadata = { ...semBase64(atual?.metadata ?? linha.metadata ?? {}), mime_type: tipo };
    const { error: erroUpdate } = await sb.from('messages')
      .update({ media_url: caminho, media_type: midia, metadata })
      .eq('id', linha.id)
      .eq('tenant_id', linha.tenant_id);
    if (erroUpdate) {
      logar('update_falhou', linha.id, String(erroUpdate.code ?? 'erro'));
      await sb.storage.from(BUCKET_MIDIA).remove([caminho]); // sem linha apontando, o arquivo não fica órfão
      return 'falhou';
    }
    return 'guardada';
  } catch (e) {
    logar('excecao', linha?.id, e instanceof Error ? e.name : 'erro');
    return 'falhou';
  }
}
