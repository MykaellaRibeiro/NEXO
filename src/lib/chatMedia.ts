// Anexo do atendente: o que a tela aceita, antes de subir no bucket `chat-media`.
//
// Os limites são os da Meta (os mesmos que o whatsapp-sender confere antes de
// assinar, em `whatsapp-sender/midia.ts`). Barrar aqui é só para a pessoa saber
// na hora: a tranca de tamanho é o sender, e a de tipo é o `allowed_mime_types`
// do bucket (migration 20261022120000).

const MB = 1024 * 1024;

type Aceito = { tipo: 'image' | 'document' | 'video'; ext: string; limite: number; rotulo: string };

const ACEITOS: Record<string, Aceito> = {
  'image/jpeg': { tipo: 'image', ext: 'jpg', limite: 5 * MB, rotulo: 'Imagem' },
  'image/png': { tipo: 'image', ext: 'png', limite: 5 * MB, rotulo: 'Imagem' },
  'application/pdf': { tipo: 'document', ext: 'pdf', limite: 100 * MB, rotulo: 'Documento' },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { tipo: 'document', ext: 'docx', limite: 100 * MB, rotulo: 'Documento' },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { tipo: 'document', ext: 'xlsx', limite: 100 * MB, rotulo: 'Documento' },
  // Vídeo só em MP4: é o que o WhatsApp toca. O .mov do iPhone (video/quicktime)
  // e os demais caem na mensagem própria de vídeo, abaixo.
  'video/mp4': { tipo: 'video', ext: 'mp4', limite: 16 * MB, rotulo: 'Vídeo' },
};

// O navegador às vezes entrega `type` vazio para docx/xlsx: aí vale a extensão.
const MIME_DA_EXTENSAO: Record<string, string> = Object.fromEntries(
  Object.entries(ACEITOS).map(([mime, a]) => [a.ext, mime]).concat([['jpeg', 'image/jpeg']]),
);

// `video/*` no seletor de propósito: quem escolhe um .mov precisa ver a mensagem de MP4, não ficar sem o arquivo na lista.
export const ACCEPT_ANEXO = '.jpg,.jpeg,.png,.pdf,.docx,.xlsx,.mp4,video/*';

export type AnexoValido = { ok: true; tipo: 'image' | 'document' | 'video'; ext: string; mime: string };

export function validarAnexo(file: { name: string; type: string; size: number }): AnexoValido | { ok: false; erro: string } {
  const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : '';
  const mime = file.type || MIME_DA_EXTENSAO[ext] || '';
  const aceito = ACEITOS[mime];
  if (!aceito && (mime.startsWith('video/') || ['mov', 'avi', 'mkv', 'webm', 'm4v', '3gp'].includes(ext))) {
    return { ok: false, erro: 'Envie o vídeo em MP4 (até 16 MB).' };
  }
  if (!aceito) {
    return { ok: false, erro: `O arquivo ${ext ? `.${ext} ` : ''}não é aceito. Envie foto (JPG, PNG), vídeo (MP4) ou documento (PDF, DOCX, XLSX).` };
  }
  if (file.size > aceito.limite) {
    const mb = (n: number) => (n / MB).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
    return { ok: false, erro: `${aceito.rotulo} acima de ${mb(aceito.limite)} MB (${mb(file.size)} MB). O WhatsApp não aceita.` };
  }
  return { ok: true, tipo: aceito.tipo, ext: aceito.ext, mime };
}

/* Áudio gravado no navegador: vai no formato NATIVO de cada um, sem conversão.
   Medido em 27/10/2026 (tenant id-40, Evolution): ogg/opus, webm/opus (Chrome)
   e mp4/aac (Safari) chegam como nota de voz e tocam. Os três estão no
   `allowed_mime_types` do bucket; o parâmetro `;codecs=` sai antes de subir. */
export const LIMITE_AUDIO_BYTES = 16 * MB;
export const LIMITE_AUDIO_MS = 5 * 60 * 1000;

const EXT_DO_AUDIO: Record<string, string> = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3' };

export function formatoDoAudio(mimeGravado: string): { mime: string; ext: string } | null {
  const mime = mimeGravado.split(';')[0].trim().toLowerCase();
  return EXT_DO_AUDIO[mime] ? { mime, ext: EXT_DO_AUDIO[mime] } : null;
}

/** Motivo de falha de envio (messages.metadata.erro_envio) em texto para a tela. */
export function motivoDaFalha(erro: string | null | undefined): string {
  switch (erro) {
    case 'midia_de_outro_tenant': return 'o arquivo não pertence a esta empresa';
    case 'midia_acima_do_limite': return 'o arquivo passa do limite do WhatsApp';
    case 'expirado': return 'ficou mais de 2 horas na fila e não foi enviada';
    // §8 142 (a): código 131047 da Meta (whatsapp-sender e status `failed` do webhook).
    case 'fora_da_janela_24h': return 'fora da janela de 24h. Use um modelo de mensagem.';
    // Modelo aprovado pela API oficial (contrato final da sessão B, f88ca96).
    case 'template_so_na_api_oficial': return 'modelo de mensagem só sai pela API oficial da Meta';
    case 'template_nao_aprovado': return 'o modelo não está aprovado pela Meta';
    case 'template_variaveis': return 'faltou preencher as variáveis do modelo';
    case 'template_nao_suportado': return 'o modelo pede variável fora do texto (cabeçalho ou botão)';
    default: return 'o WhatsApp não aceitou o envio';
  }
}

/* Anexo da mensagem na conversa (ChatInterface, timeline). Só vale para
   `media_url` que é CAMINHO do bucket privado `chat-media` (a tela assina na
   hora, ChatAttachment); `http(s)://` (mídia do Nexo antigo) e nulo seguem
   como antes, só com o texto.
   - Enviada pela tela (IA/atendente): como já era. Documento e áudio não têm
     texto (o nome é o link); foto e vídeo mostram a legenda.
   - Recebida do lead: rótulo "Foto recebida", "Áudio recebido", "Vídeo
     recebido" ou "Documento". O texto da mensagem continua: legenda da foto ou
     do vídeo e, no áudio, a transcrição. */
export type TipoDoAnexo = 'image' | 'document' | 'audio' | 'video';

const ROTULO_RECEBIDO: Record<TipoDoAnexo, string> = {
  image: 'Foto recebida', audio: 'Áudio recebido', video: 'Vídeo recebido', document: 'Documento',
};
// Enviada: os rótulos de antes, sem mudar (documento sem nome caía em "Imagem enviada").
const ROTULO_ENVIADO: Record<TipoDoAnexo, string> = {
  image: 'Imagem enviada', audio: 'Áudio enviado', video: 'Vídeo enviado', document: 'Imagem enviada',
};

export function anexoDaMensagem(msg: {
  tipo: TipoDoAnexo | null; doLead: boolean; mediaUrl?: string | null; texto: string;
}): { tipo: TipoDoAnexo; caminho: string; nome: string; texto: string } | null {
  if (!msg.tipo || !msg.mediaUrl || /^https?:\/\//i.test(msg.mediaUrl)) return null;
  const texto = msg.texto || '';
  if (msg.doLead) return { tipo: msg.tipo, caminho: msg.mediaUrl, nome: ROTULO_RECEBIDO[msg.tipo], texto };
  const semTexto = msg.tipo === 'document' || msg.tipo === 'audio' || !texto;
  return {
    tipo: msg.tipo,
    caminho: msg.mediaUrl,
    nome: texto || ROTULO_ENVIADO[msg.tipo],
    texto: semTexto ? '' : texto,
  };
}
