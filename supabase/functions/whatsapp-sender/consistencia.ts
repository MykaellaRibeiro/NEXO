// Motivo pelo qual o item da fila NAO pode sair, ou null se ele e consistente
// com a conversa. A policy de send_queue so confere o `tenant_id` da linha
// (20260715032122:256): conversation_id, contact_id e message_id vem do browser
// sem vinculo nenhum. Sem esta checagem, um membro do tenant B enfileira a
// conversa do tenant A e a mensagem sai pelo numero de A.
export function motivoInconsistencia(
  item: { tenant_id: string | null; contact_id: string; message_id?: string | null },
  conversation: { id: string; tenant_id: string; contact_id: string },
  message: { conversation_id: string } | null,
): string | null {
  if (item.tenant_id !== conversation.tenant_id) return 'tenant do item difere do tenant da conversa';
  if (item.contact_id !== conversation.contact_id) return 'contato do item nao e o da conversa';
  if (item.message_id && message?.conversation_id !== conversation.id) return 'message do item nao pertence a conversa';
  return null;
}
