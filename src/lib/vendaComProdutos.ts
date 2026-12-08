// Ganho com produto (11/11): os itens que o vendedor escolhe no modal do Ganho viram o
// `p_items` da `close_deal` (contrato: docs/05-BACKEND.md, close_deal + p_items).
// Regras do banco repetidas aqui só para o erro aparecer no campo, antes de enviar:
// quantidade inteira > 0; preço >= 0 com até 2 casas, ou vazio (sem preço). Quem decide
// de verdade é a RPC (produto da empresa, ativo, sem repetir).
import { lerValorEmReais } from './valorDoDeal';

/** Uma linha do modal: o que está nos campos, como a pessoa digitou. */
export type ItemNaTela = { productId: string; nome: string; quantidade: string; preco: string };

/** Um item do `p_items`. */
export type ItemDaVenda = { product_id: string; quantidade: number; preco_unitario: number | null };

const INT_MAX = 2147483647;

/** Os campos das linhas → `p_items`. Primeiro erro encontrado volta com o nome do produto. */
export function lerItens(itens: ItemNaTela[]): { ok: true; itens: ItemDaVenda[] } | { ok: false; erro: string } {
  const lidos: ItemDaVenda[] = [];
  for (const i of itens) {
    const q = i.quantidade.trim();
    if (!/^\d+$/.test(q) || Number(q) < 1 || Number(q) > INT_MAX) {
      return { ok: false, erro: `Quantidade de "${i.nome}": um número inteiro maior que zero.` };
    }
    const preco = lerValorEmReais(i.preco);
    if ('erro' in preco) return { ok: false, erro: `Preço de "${i.nome}": ${preco.erro}` };
    lidos.push({ product_id: i.productId, quantidade: Number(q), preco_unitario: preco.valor });
  }
  return { ok: true, itens: lidos };
}

/** Soma de quantidade × preço dos itens COM preço (em centavos, sem erro de ponto
 *  flutuante). Nenhum item com preço → null (a mesma regra da `close_deal`). */
export function somaDosItens(itens: ItemDaVenda[]): number | null {
  const comPreco = itens.filter((i) => i.preco_unitario !== null);
  if (comPreco.length === 0) return null;
  const centavos = comPreco.reduce((t, i) => t + i.quantidade * Math.round((i.preco_unitario as number) * 100), 0);
  return centavos / 100;
}

/** Número → texto do campo em reais ("1.500,00"); nulo → vazio. */
export function valorParaCampo(valor: number | null | undefined): string {
  if (valor == null) return '';
  return valor.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** O total que o campo mostra enquanto a pessoa não o editou: a soma dos itens com
 *  preço; sem nenhum item com preço válido, o valor que o negócio já tinha. */
export function totalSugerido(itens: ItemNaTela[], valorDoNegocio: number | null | undefined): string {
  const lidos = lerItens(itens);
  const soma = 'itens' in lidos ? somaDosItens(lidos.itens) : null;
  return valorParaCampo(soma ?? (valorDoNegocio && valorDoNegocio > 0 ? valorDoNegocio : null));
}
