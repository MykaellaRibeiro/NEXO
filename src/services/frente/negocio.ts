// F155 · Funções do front novo do FECHAMENTO de um negócio, comuns ao Pipeline e ao Atendimento
// (a mesma regra nos dois: Ganho com valor e produto, Perdido com motivo). Vieram do
// `frente/pipeline.ts` (F129), que as reexporta. As mesmas exigências do bloco "Front novo" do
// api.ts: marcador literal, try no corpo inteiro, `{ ok }`, filtro de tenant e log só com o
// código.
import { getActiveTenantId } from '@/lib/activeTenant';
import { codigoDaRecusa, type CodigoDoPipeline } from '@/lib/pipeline';
import type { ItemDaVenda } from '@/lib/vendaComProdutos';
import { api, codigoDoErro, type CatalogProduct } from '@/services/api';

const daEmpresaAtiva = (tenantId: string) => !!tenantId && getActiveTenantId() === tenantId;

/** F129 · A empresa tem produto ativo no catálogo? (Kanban.tsx:211-221 da origin/main: com
 *  produto ativo, o Ganho oferece os produtos vendidos.) Só lê se a ativa for a da tela.
 *  Nunca lança. */
// Front novo · envelope de fetchCatalogOverview (api.ts:3344)
export async function temProdutoAtivo(tenantId: string): Promise<{ ok: true; tem: boolean } | { ok: false; error: 'unknown' }> {
  try {
    if (!daEmpresaAtiva(tenantId)) return { ok: false, error: 'unknown' };
    const resumo = await api.fetchCatalogOverview();
    return { ok: true, tem: resumo.totalActive > 0 };
  } catch (e) {
    console.error('[API] temProdutoAtivo falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: 'unknown' };
  }
}

/** F129 · A busca de produtos do modal do Ganho: a mesma da IA (`search_products`, só ativos),
 *  até 8, como o WonValueModal da main. O termo nunca vai para o log. Nunca lança. */
// Front novo · envelope de searchProducts (api.ts:3377)
export async function buscarProdutosDaVenda(tenantId: string, termo: string): Promise<{ ok: true; produtos: CatalogProduct[] } | { ok: false; error: 'unknown' }> {
  try {
    if (!daEmpresaAtiva(tenantId) || !termo.trim()) return { ok: false, error: 'unknown' };
    return { ok: true, produtos: await api.searchProducts(termo.trim(), 8) };
  } catch (e) {
    console.error('[API] buscarProdutosDaVenda falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: 'unknown' };
  }
}

/** F129 · Ganho (com o valor e os produtos vendidos, `p_items`) ou Perdido (com o motivo) pela
 *  `close_deal`, o escritor único do fechamento (contrato §4.3). Só fecha se a ativa for a da
 *  tela. A recusa volta como código (a tela mostra a frase fixa dele); o log leva só o código
 *  do Postgres. Nunca lança. */
// Front novo · envelope de markDealWon e markDealLost (api.ts:2474 e api.ts:2500)
export async function fecharNegocio(
  tenantId: string,
  dealId: string,
  fechamento: { ganho: true; valor: number; itens: ItemDaVenda[] } | { ganho: false; motivoId: string },
): Promise<{ ok: true } | { ok: false; codigo: CodigoDoPipeline }> {
  try {
    if (!daEmpresaAtiva(tenantId)) return { ok: false, codigo: 'tenant_obrigatorio' };
    if ('motivoId' in fechamento) await api.markDealLost(dealId, fechamento.motivoId);
    else await api.markDealWon(dealId, fechamento.valor, fechamento.itens);
    return { ok: true };
  } catch (e) {
    console.error('[API] fecharNegocio falhou:', { code: codigoDoErro(e) });
    return { ok: false, codigo: codigoDaRecusa(e) };
  }
}
