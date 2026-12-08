// Leitura marcada com a empresa de onde veio. Módulo sem import de propósito:
// o teste roda no Deno, fora do Vite.
//
// Resposta que chega depois de trocar de empresa é da anterior e não vale
// (mesma regra de `nomesParaTela`, §8 127): a tela só mostra o que foi lido da
// empresa ABERTA. Sem empresa aberta, nada.
export type DaEmpresa<T> = { tenantId: string; valor: T };

export function daEmpresaAberta<T>(lido: DaEmpresa<T> | null, abertaId: string | null): T | null {
  return lido && abertaId && lido.tenantId === abertaId ? lido.valor : null;
}
