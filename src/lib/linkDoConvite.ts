// D04c: o `#error_code` do link do convite (vencido ou já usado), igual a
// src/pages/AcceptInvite.tsx:29-30 (origin/main). O App guarda no carregamento do
// módulo, antes de o cliente (sob demanda) limpar a URL; a tela do convite lê depois.
// Módulo pequeno de propósito: entra no pacote inicial.

/** O `error_code` do hash; sem ele, null. */
export function erroDoLink(hash: string): string | null {
  const codigo = new URLSearchParams(hash.replace(/^#/, '')).get('error_code');
  return codigo && codigo.trim() ? codigo.trim() : null;
}

let erroNaEntrada: string | null = null;
let lidoPor: string | null = null;
export function guardarErroDoLink(hash: string): void {
  erroNaEntrada = erroDoLink(hash);
  lidoPor = null;
}
/** O erro do link é do convite que o leu primeiro (CX1111): reler o mesmo convite (cada
 *  render) devolve o mesmo código; outro convite na mesma sessão o zera de vez, e ele
 *  nunca mais aparece, nem de volta no primeiro. */
export function erroDoLinkNaEntrada(token: string): string | null {
  if (lidoPor === null) lidoPor = token;
  else if (lidoPor !== token) erroNaEntrada = null;
  return erroNaEntrada;
}
