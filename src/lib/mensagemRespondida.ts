// Mensagem respondida ("marcada") no Atendimento — 17/11.
//
// A evolution-webhook grava `messages.reply_to_id` quando a original esta no Nexo
// (mesmo tenant) e, quando nao esta, `metadata.resposta_a = { stanza_id, trecho, tipo }`
// (supabase/functions/evolution-webhook/resposta.ts). Aqui so a regra da previa que
// fica em cima do balao: texto ate 80 caracteres, ou o rotulo da midia.
import { MessageType, type UIMessage } from '../types';
import { anexoDaMensagem } from './chatMedia';

export const PREVIA_MAX = 80;

/** `imagem` = caminho no chat-media da miniatura, quando a original e imagem guardada. */
export type Previa = { texto: string; imagem: string | null };
export type RespostaA = { trecho: string | null; tipo: string };

const ROTULO: Record<string, string> = {
  [MessageType.IMAGE]: 'Imagem',
  [MessageType.AUDIO]: 'Áudio',
  [MessageType.VIDEO]: 'Vídeo',
  [MessageType.DOCUMENT]: 'Arquivo',
};

const cortar = (t: string) => (t.length > PREVIA_MAX ? `${t.slice(0, PREVIA_MAX)}…` : t);

export function previaDaOriginal(o: Pick<UIMessage, 'content' | 'type' | 'mediaUrl' | 'fromType'>): Previa {
  const rotulo = ROTULO[o.type];
  if (!rotulo) return { texto: cortar((o.content || '').trim()) || 'Mensagem', imagem: null };
  const anexo = o.type === MessageType.IMAGE
    ? anexoDaMensagem({ tipo: 'image', doLead: o.fromType === 'user', mediaUrl: o.mediaUrl, texto: '' })
    : null;
  return { texto: rotulo, imagem: anexo?.caminho ?? null };
}

/** Original fora do Nexo: so o que veio na marcacao. Sem miniatura (nao ha arquivo). */
export function previaDoResumo(r: RespostaA): Previa {
  const rotulo = ROTULO[r.tipo];
  const trecho = (r.trecho ?? '').trim();
  if (r.tipo === MessageType.TEXT) return { texto: cortar(trecho) || 'Mensagem', imagem: null };
  return { texto: rotulo ? (trecho ? `${rotulo}: ${cortar(trecho)}` : rotulo) : 'Mensagem', imagem: null };
}

/** Ids de originais que nao estao na pagina carregada nem ja buscados. */
export function originaisQueFaltam(mensagens: Pick<UIMessage, 'id' | 'replyToId'>[], jaBuscadas: ReadonlySet<string>): string[] {
  const carregadas = new Set(mensagens.map((m) => m.id));
  const faltam = new Set<string>();
  for (const m of mensagens) {
    if (m.replyToId && !carregadas.has(m.replyToId) && !jaBuscadas.has(m.replyToId)) faltam.add(m.replyToId);
  }
  return [...faltam];
}
