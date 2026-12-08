// F110: módulo próprio para quem só precisa saber se o banco recusou por permissão (o
// Atendimento), sem puxar a lib do Pipeline (e o histórico que ela importa). Arquivo puro:
// o teste em tests/unit importa direto.

/** Recusa do banco por permissão: 42501 (RLS, RPC `papel_negado`) ou a escrita que não
 *  pegou nenhuma linha (`assertWrote`: a RLS esconde a linha de quem não pode). */
export function ehRecusaDePermissao(e: unknown): boolean {
  const { code, message } = (e ?? {}) as { code?: string; message?: string };
  return code === '42501' || code === 'PGRST116' || (typeof message === 'string' && message.startsWith('Nenhuma linha foi atualizada'));
}
