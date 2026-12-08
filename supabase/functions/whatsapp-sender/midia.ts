// Midia do atendente: o arquivo vive no bucket PRIVADO `chat-media`, e o item
// da `send_queue` carrega o CAMINHO dele (`<tenant_id>/<conversation_id>/<uuid>.<ext>`),
// nao uma URL. O provedor precisa de URL que ele consiga baixar, entao o sender
// assina na hora, por 10 minutos — tempo de o provedor buscar, nao de circular.
//
// A 1a pasta tem de ser o `tenant_id` do item. Isto roda com service_role, que
// assina QUALQUER objeto do bucket: sem esta conferencia, um item do tenant A
// apontando para `<tenant B>/...` mandaria o arquivo de B para o lead de A. O RLS
// do bucket nao protege aqui — so esta checagem. `..` e recusado pelo mesmo
// motivo: escaparia da pasta do tenant com a 1a pasta certa.
//
// URL http(s) ja pronta (Nina, legado) segue como antes, sem assinar.
//
// TETO POR TIPO, AQUI e nao na policy do bucket: o Storage nao entrega o
// `metadata` (size) na checagem de INSERT, entao a policy nao tinha como barrar
// (um jpeg de 6 MB subiu com 200 em 22/10/2026). O bucket barra 100 MB e a lista
// de mimes; o resto e conferido antes de assinar, pelos limites da Meta.

export const BUCKET_CHAT_MEDIA = 'chat-media';
export const VALIDADE_URL_ASSINADA_S = 600;

const MB = 1024 * 1024;
const LIMITE_BYTES: Record<string, number> = {
  image: 5 * MB,
  audio: 16 * MB,
  video: 16 * MB,
  document: 100 * MB,
};

type ItemDaFila = {
  tenant_id: string;
  message_type?: string | null;
  content?: string | null;
  media_url?: string | null;
};

type Mensagem = {
  to: string;
  type: string;
  content: string | null | undefined;
  media_url: string | null | undefined;
  filename: string | null | undefined;
};

export async function mensagemParaProvedor(
  item: ItemDaFila,
  para: string,
  storage: {
    /** Bytes do objeto do caminho (ja conferido como do tenant do item). */
    tamanho: (caminho: string) => Promise<number>;
    assinar: (caminho: string) => Promise<string>;
  },
): Promise<{ msg: Mensagem } | { motivo: 'midia_de_outro_tenant' | 'midia_acima_do_limite' }> {
  let mediaUrl = item.media_url;
  if (mediaUrl && !/^https?:\/\//i.test(mediaUrl)) {
    const partes = mediaUrl.split('/');
    if (partes[0] !== item.tenant_id || partes.includes('..')) {
      return { motivo: 'midia_de_outro_tenant' };
    }
    const limite = LIMITE_BYTES[item.message_type ?? ''];
    if (limite !== undefined && (await storage.tamanho(mediaUrl)) > limite) {
      return { motivo: 'midia_acima_do_limite' };
    }
    mediaUrl = await storage.assinar(mediaUrl);
  }
  return {
    msg: {
      to: para,
      type: item.message_type || 'text',
      content: item.content,
      media_url: mediaUrl,
      filename: item.content,
    },
  };
}
