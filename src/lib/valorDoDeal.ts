import { api } from '@/services/api';
import type { ItemDaVenda } from './vendaComProdutos';

// Valor da venda (`deals.value`, numeric(12,2)). Vazio e "sem valor" (null),
// nunca 0: 0 seria uma venda de zero reais.

export type LeituraDoValor = { ok: true; valor: number | null } | { ok: false; erro: string };

const MAXIMO = 9_999_999_999.99; // numeric(12,2)

/** Texto digitado em reais, como a pessoa escreve: "1.500", "1.500,50", "R$ 1500", "1500,5". */
export function lerValorEmReais(texto: string): LeituraDoValor {
  const t = texto.replace(/^\s*R\$\s*/i, '').trim();
  if (t === '') return { ok: true, valor: null };
  if (t.startsWith('-')) return { ok: false, erro: 'O valor não pode ser negativo.' };
  // pt-BR: ponto separa milhar e vírgula separa centavos.
  const normal = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/\.(?=\d{3}(\.|$))/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(normal)) return { ok: false, erro: 'Digite o valor em reais, como 1.500,00.' };
  const valor = Number(normal);
  if (valor > MAXIMO) return { ok: false, erro: 'Valor alto demais.' };
  return { ok: true, valor };
}

/** Campo `type="number"` do EditDealModal: o navegador já entrega "1500.5" ou "". */
export const valorDoCampoNumerico = (texto: string): number | null =>
  texto.trim() === '' ? null : Number(texto);

/** O Pipeline lê `value` nulo como 0 (api.fetchPipeline): os dois são "sem valor". */
export const semValor = (valor: number | null | undefined): boolean => valor == null || valor <= 0;

export type ResultadoDoValor =
  | { ok: true; valor: number | null }
  | { ok: false; erro: string; noCampo: boolean };

/**
 * Painel do Atendimento: lê o texto e grava pelo `updateDeal`. `noCampo` = o
 * texto é inválido e nada foi enviado. Senão, o erro é do banco: 0 linhas (RLS
 * do agent fora do deal, PGRST116 via `assertWrote`) ou falha. Quem chama
 * mostra em toast e volta o valor antigo.
 */
export async function salvarValorDoDeal(dealId: string, texto: string): Promise<ResultadoDoValor> {
  const lido = lerValorEmReais(texto);
  if ('erro' in lido) return { ok: false, erro: lido.erro, noCampo: true };
  try {
    const gravado = await api.updateDeal(dealId, { value: lido.valor });
    return { ok: true, valor: gravado.value == null ? null : Number(gravado.value) };
  } catch (e) {
    return { ok: false, erro: (e as Error)?.message || 'Não foi possível salvar o valor.', noCampo: false };
  }
}

/** Resposta do modal do Ganho: o valor (> 0) e os produtos escolhidos (pode ser vazio). */
export type RespostaDoGanho = { valor: number; itens: ItemDaVenda[] };

/**
 * Ganho no Pipeline (botão do drawer e arrasto). Pergunta antes de fechar quando
 * o negócio está sem valor ou quando a empresa tem catálogo (para escolher os
 * produtos vendidos); `null` da pergunta = cancelou, e o negócio NÃO fecha.
 * Empresa sem catálogo e negócio com valor: fecha direto, como antes. O valor
 * vai para a `close_deal` (`p_value`) e os produtos para `p_items`.
 */
export async function marcarGanho(
  deal: { id: string; value: number | null | undefined },
  perguntar: () => Promise<RespostaDoGanho | null>,
  opcoes: { comCatalogo?: boolean } = {},
): Promise<{ fechou: false } | { fechou: true; valor: number | null }> {
  let valor: number | undefined;
  let itens: ItemDaVenda[] = [];
  if (opcoes.comCatalogo || semValor(deal.value)) {
    const resposta = await perguntar();
    if (resposta === null) return { fechou: false };
    valor = resposta.valor;
    itens = resposta.itens;
  }
  await api.markDealWon(deal.id, valor, itens);
  return { fechou: true, valor: valor ?? deal.value ?? null };
}
