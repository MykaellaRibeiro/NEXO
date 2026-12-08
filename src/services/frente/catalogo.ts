// Funções do front novo só da rota /catalogo (regra da tech lead de 13/11, PLANO-FRONT F109):
// importadas só por ela. As mesmas exigências do bloco "Front novo" do api.ts: marcador
// literal, try no corpo inteiro, `{ ok }`, filtro de tenant, colunas explícitas e log só com o
// código.
//
// D31a: envelopes das leituras do catálogo da main (`api.ts`, §8 132 parte A). Elas leem a
// empresa ATIVA (`requireActiveTenantId`) com o `tenant_id` explícito na consulta; a tela
// pede a SUA empresa. Se a ativa for outra (troca no meio), nada é lido: dado de uma empresa
// nunca sai com o nome de outra.
import type { Bloqueadas } from '@/lib/importarDoSite';
import { getActiveTenantId } from '@/lib/activeTenant';
import { mensagemDaSincronizacao, mensagemDoCatalogo } from '@/lib/catalogoPlanilha';
import { mensagemDaImportacao } from '@/lib/importarComIa';
import type { CodigoDoSite, ProdutoDoSite } from '@/lib/importarDoSite';
import { api, type CatalogOverview, type CatalogProduct, type CatalogSource, type CatalogSyncResult } from '@/services/api';

/** Código do erro do PostgREST, sem o objeto (o log nunca leva o erro cru). */
const codigoDoErro = (e: unknown): string | null =>
  e && typeof e === 'object' && 'code' in e ? String((e as { code?: unknown }).code) : null;

const daEmpresaAtiva = (tenantId: string) => !!tenantId && getActiveTenantId() === tenantId;

type Falha = { ok: false; error: 'unknown' };

/** Resumo: ativos, inativos, categorias e a última sincronização. Nunca lança. */
// Front novo · envelope de fetchCatalogOverview (api.ts:3343)
export async function lerResumoDoCatalogo(tenantId: string): Promise<{ ok: true; resumo: CatalogOverview } | Falha> {
  try {
    if (!daEmpresaAtiva(tenantId)) return { ok: false, error: 'unknown' };
    return { ok: true, resumo: await api.fetchCatalogOverview() };
  } catch (e) {
    console.error('[API] lerResumoDoCatalogo falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: 'unknown' };
  }
}

/** Uma página da lista (50, ativos primeiro e por nome), com o total. `pagina` começa em 0.
 *  Nunca lança. */
// Front novo · envelope de fetchProductsPage (api.ts:3360)
export async function lerPaginaDeProdutos(
  tenantId: string,
  pagina: number,
): Promise<{ ok: true; produtos: CatalogProduct[]; total: number } | Falha> {
  try {
    if (!daEmpresaAtiva(tenantId)) return { ok: false, error: 'unknown' };
    const { items, total } = await api.fetchProductsPage(pagina);
    return { ok: true, produtos: items, total };
  } catch (e) {
    console.error('[API] lerPaginaDeProdutos falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: 'unknown' };
  }
}

/** A mesma busca que a IA faz (`search_products`: só ativos, por semelhança). O termo nunca
 *  vai para o log. Nunca lança. */
// Front novo · envelope de searchProducts (api.ts:3376)
export async function buscarProdutos(tenantId: string, termo: string): Promise<{ ok: true; produtos: CatalogProduct[] } | Falha> {
  try {
    if (!daEmpresaAtiva(tenantId) || !termo.trim()) return { ok: false, error: 'unknown' };
    return { ok: true, produtos: await api.searchProducts(termo.trim()) };
  } catch (e) {
    console.error('[API] buscarProdutos falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: 'unknown' };
  }
}

/* D31b · planilha (§8 132 parte B; contrato em docs/provas/CATALOGO-CSV.md seção 5). Escrita
 * só de owner e admin: quem tranca é o banco e a Edge (`forbidden`), não a tela. O link da
 * planilha nunca vai para o log (só o código do erro). */

/** O link salvo e o formato (`catalog_sources_public`: sem o segredo do cabeçalho). Sem
 *  fonte: `fonte: null`. Nunca lança. */
// Front novo · envelope de fetchCatalogSource (api.ts:3437)
export async function lerFonteDoCatalogo(tenantId: string): Promise<{ ok: true; fonte: CatalogSource | null } | Falha> {
  try {
    if (!daEmpresaAtiva(tenantId)) return { ok: false, error: 'unknown' };
    return { ok: true, fonte: await api.fetchCatalogSource() };
  } catch (e) {
    console.error('[API] lerFonteDoCatalogo falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: 'unknown' };
  }
}

/** Salva o link da planilha publicada como CSV (`save_catalog_source`). Recusa do banco
 *  vira a frase do `detail` (`mensagemDoCatalogo`); o resto, a frase padrão. Nunca lança. */
// Front novo · envelope de saveCatalogSourceCsv (api.ts:3449)
export async function salvarLinkDaPlanilha(tenantId: string, link: string): Promise<{ ok: true } | { ok: false; mensagem: string }> {
  try {
    if (!daEmpresaAtiva(tenantId) || !link.trim()) return { ok: false, mensagem: 'Não foi possível salvar o link.' };
    await api.saveCatalogSourceCsv(link);
    return { ok: true };
  } catch (e) {
    console.error('[API] salvarLinkDaPlanilha falhou:', { code: codigoDoErro(e) });
    return { ok: false, mensagem: mensagemDoCatalogo(e, 'Não foi possível salvar o link.') };
  }
}

/** `catalog-sync`: `test` lê e devolve a amostra sem gravar; `manual` sincroniza agora. A
 *  recusa vem como `{ ok: false, mensagem }` pronta (a função da main já não lança; o try
 *  cobre a empresa ativa, que ela lê fora do dela). Nunca lança. */
// Front novo · envelope de runCatalogSync (api.ts:3461)
export async function sincronizarCatalogo(
  tenantId: string,
  trigger: 'test' | 'manual',
): Promise<{ ok: true; resultado: CatalogSyncResult } | { ok: false; mensagem: string }> {
  try {
    if (!daEmpresaAtiva(tenantId)) return { ok: false, mensagem: mensagemDaSincronizacao(null) };
    return await api.runCatalogSync(trigger);
  } catch (e) {
    console.error('[API] sincronizarCatalogo falhou:', { code: codigoDoErro(e) });
    return { ok: false, mensagem: mensagemDaSincronizacao(null) };
  }
}

/** O catálogo atual em CSV no formato da planilha modelo (`export_catalog_csv`). Nunca lança. */
// Front novo · envelope de exportCatalogCsv (api.ts:3481)
export async function baixarCatalogoEmCsv(tenantId: string): Promise<{ ok: true; csv: string } | { ok: false; mensagem: string }> {
  try {
    if (!daEmpresaAtiva(tenantId)) return { ok: false, mensagem: 'Não foi possível baixar o catálogo.' };
    return { ok: true, csv: await api.exportCatalogCsv() };
  } catch (e) {
    console.error('[API] baixarCatalogoEmCsv falhou:', { code: codigoDoErro(e) });
    return { ok: false, mensagem: mensagemDoCatalogo(e, 'Não foi possível baixar o catálogo.') };
  }
}

/* D31c · "Importar com IA" e "Importar do site" (owner/admin: quem tranca é a Edge e a RPC).
 * O PDF, o CSV e o link do site nunca vão para o log (só a ação e o código, nas funções da
 * main). As telas são carregadas só ao abrir; estes envelopes são só a chamada. */

/** "Importar com IA": o PDF (base64) → a planilha modelo em CSV para conferir. NÃO grava.
 *  Nunca lança. */
// Front novo · envelope de importarCatalogoComIa (api.ts:3493)
export async function importarPdfComIa(
  tenantId: string,
  pdfBase64: string,
): Promise<{ ok: true; csv: string; itens: number; conferir: number; descartados: number; aviso: string | null } | { ok: false; mensagem: string }> {
  try {
    if (!daEmpresaAtiva(tenantId) || !pdfBase64) return { ok: false, mensagem: mensagemDaImportacao(null) };
    return await api.importarCatalogoComIa({ pdfBase64 });
  } catch (e) {
    console.error('[API] importarPdfComIa falhou:', { code: codigoDoErro(e) });
    return { ok: false, mensagem: mensagemDaImportacao(null) };
  }
}

/** "Importar do site", passo 1: o que o site tem (VTEX em fatias ou sitemap). NÃO grava.
 *  A empresa vai explícita: a leitura em lotes fica presa à empresa em que começou. Nunca lança. */
// Front novo · envelope de descobrirCatalogoDoSite (api.ts:3522)
export async function descobrirSite(
  tenantId: string,
  url: string,
): Promise<
  | { ok: true; origem: 'vtex'; total: number; fatias: { fq: string; nome: string; total: number }[] }
  | { ok: true; origem: 'sitemap'; total: number; urls: string[] }
  | { ok: false; codigo: CodigoDoSite }
> {
  try {
    if (!tenantId) return { ok: false, codigo: 'unexpected' };
    return await api.descobrirCatalogoDoSite(tenantId, url);
  } catch (e) {
    console.error('[API] descobrirSite falhou:', { code: codigoDoErro(e) });
    return { ok: false, codigo: 'unexpected' };
  }
}

/** "Importar do site", passo 2: um lote (VTEX: `fq` + `de`; sitemap: até 10 URLs). NÃO grava.
 *  Nunca lança. */
// Front novo · envelope de lerLoteDoSite (api.ts:3546)
export async function lerLoteDoSiteDaEmpresa(
  tenantId: string,
  url: string,
  lote: { fq: string; de: number } | { urls: string[] },
): Promise<{ ok: true; produtos: ProdutoDoSite[]; proximo: number | null; semProduto: number; bloqueadas: Bloqueadas } | { ok: false; codigo: CodigoDoSite }> {
  try {
    if (!tenantId) return { ok: false, codigo: 'unexpected' };
    return await api.lerLoteDoSite(tenantId, url, lote);
  } catch (e) {
    console.error('[API] lerLoteDoSiteDaEmpresa falhou:', { code: codigoDoErro(e) });
    return { ok: false, codigo: 'unexpected' };
  }
}

/** "Importar do site", passo 3: um bloco (até 500) pela `apply_catalog_import` (não desativa
 *  nada; foto vazia não apaga a atual). Nunca lança. */
// Front novo · envelope de salvarBlocoDoSite (api.ts:3565)
export async function salvarBlocoDoSiteDaEmpresa(
  tenantId: string,
  itens: ProdutoDoSite[],
): Promise<{ ok: true; inseridos: number; atualizados: number } | { ok: false; codigo: CodigoDoSite }> {
  try {
    if (!tenantId || itens.length === 0) return { ok: false, codigo: 'invalid_input' };
    return await api.salvarBlocoDoSite(tenantId, itens);
  } catch (e) {
    console.error('[API] salvarBlocoDoSiteDaEmpresa falhou:', { code: codigoDoErro(e) });
    return { ok: false, codigo: 'unexpected' };
  }
}
