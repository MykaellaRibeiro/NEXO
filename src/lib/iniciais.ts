// Iniciais do avatar, num arquivo próprio (D25.1b): a lista de Contatos usa só isto, e
// importar src/lib/atendimento.ts inteiro pesava 2,8 KB na rota. O atendimento.ts
// reexporta daqui (uma fonte só).

/** Duas letras para o avatar: primeira e última palavra; telefone/sem nome = "?". */
export function iniciais(nome: string): string {
  const palavras = nome.trim().split(/\s+/).filter((p) => /\p{L}/u.test(p));
  if (palavras.length === 0) return '?';
  const a = palavras[0][0];
  const b = palavras.length > 1 ? palavras[palavras.length - 1][0] : (palavras[0][1] ?? '');
  return (a + b).toUpperCase();
}
