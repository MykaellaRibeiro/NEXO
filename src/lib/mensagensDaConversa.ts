// Mensagens de uma conversa na tela do Atendimento: a temporária do "Enviar",
// o INSERT e o UPDATE que chegam pelo realtime. Funções puras (o hook
// `useConversations` só aplica); o teste roda no Deno.
//
// "Enviar" em segundo plano (sessão B, send-human-message responde 202 e dispara
// depois): a temporária nasce 'enviando' e o status segue o banco pelo realtime
// — 'processing' continua 'enviando'; 'sent'/'delivered'/'read'; 'failed' com o
// motivo em `metadata.erro_envio` (inclusive 'expirado', 2 h na fila).
import { MessageDirection, MessageType, type UIMessage } from '../types';

export type MidiaDoEnvio = { type: 'image' | 'document' | 'audio' | 'video'; path: string };

/** A mensagem que aparece na hora do "Enviar", antes de o banco devolver a real. */
export function mensagemTemporaria(id: string, content: string, media: MidiaDoEnvio | undefined, agora: Date): UIMessage {
  return {
    id,
    content,
    timestamp: agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    direction: MessageDirection.OUTGOING,
    type: media?.type === 'image' ? MessageType.IMAGE : media?.type === 'document' ? MessageType.DOCUMENT : media?.type === 'audio' ? MessageType.AUDIO : media?.type === 'video' ? MessageType.VIDEO : MessageType.TEXT,
    status: 'enviando',
    fromType: 'human',
    mediaUrl: media?.path ?? null,
    whatsappMessageId: null,
    sentAt: agora.toISOString(),
  };
}

/** INSERT do realtime: a real substitui a temporária (mesmo texto e autor) sem
 *  duplicar; já presente (mesmo id ou mesmo id do WhatsApp) não entra de novo.
 *  `substituiu` = trocou uma temporária; `null` = nada a fazer. */
export function aplicarInsercao(mensagens: UIMessage[], nova: UIMessage): { mensagens: UIMessage[]; substituiu: boolean } | null {
  if (mensagens.some((m) => m.id === nova.id)) return null;
  if (nova.whatsappMessageId && mensagens.some((m) => m.whatsappMessageId === nova.whatsappMessageId)) return null;
  const i = mensagens.findIndex((m) => m.id.startsWith('temp-') && m.content === nova.content && m.fromType === nova.fromType);
  if (i !== -1) {
    const atualizadas = [...mensagens];
    atualizadas[i] = nova;
    return { mensagens: atualizadas, substituiu: true };
  }
  return { mensagens: [...mensagens, nova], substituiu: false };
}

/** UPDATE do realtime: troca a mensagem de mesmo id (status, motivo da falha). */
export function aplicarAtualizacao(mensagens: UIMessage[], atualizada: UIMessage): UIMessage[] {
  return mensagens.map((m) => (m.id === atualizada.id ? atualizada : m));
}
