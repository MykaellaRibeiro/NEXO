// "Importar do site" no Catálogo (contrato em docs/provas/CATALOGO-SITE.md):
// a tela lê pela Edge `catalog-site-import` em lotes, revisa e salva pela RPC
// `apply_catalog_import` em blocos de até 500. Aqui fica só o que o api.ts usa (o
// contrato, o código da recusa e o corpo da RPC); o que é só da tela está em
// importarDoSiteTela.ts (D31c). Módulo sem import de propósito: o teste roda no Deno.

/** Produto do contrato (`conferir` é só da tela; a RPC ignora). */
export type ProdutoDoSite = {
  codigo: string; sku: string | null; nome: string; preco: number | null; preco_promocional: number | null;
  categoria: string | null; descricao: string | null; foto: string | null; url: string; em_estoque: boolean;
  conferir: string[];
};

const texto = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);
const numero = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Um item da Edge no formato do contrato, ou null se não dá para usar (sem código ou nome). */
export function paraProdutoDoSite(x: unknown): ProdutoDoSite | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  const codigo = texto(o.codigo);
  const nome = texto(o.nome);
  if (!codigo || !nome) return null;
  return {
    codigo, nome, sku: texto(o.sku), preco: numero(o.preco), preco_promocional: numero(o.preco_promocional),
    categoria: texto(o.categoria), descricao: texto(o.descricao), foto: texto(o.foto), url: typeof o.url === 'string' ? o.url : '',
    em_estoque: o.em_estoque === true,
    conferir: Array.isArray(o.conferir) ? o.conferir.filter((c): c is string => typeof c === 'string') : [],
  };
}

/** O corpo de cada item para a RPC (o formato do contrato, sem `conferir`). */
export function paraRpc(p: ProdutoDoSite) {
  return {
    codigo: p.codigo, sku: p.sku, nome: p.nome, preco: p.preco, preco_promocional: p.preco_promocional,
    categoria: p.categoria, descricao: p.descricao, foto: p.foto, url: p.url, em_estoque: p.em_estoque,
  };
}

/** Páginas que o SITE não deixou ler, por motivo (a function conta; a tela soma os lotes e só mostra o agrupado). */
export type Bloqueadas = { limiteDeAcesso: number; acessoNegado: number; tempoEsgotado: number };
export const SEM_BLOQUEIO: Bloqueadas = { limiteDeAcesso: 0, acessoNegado: 0, tempoEsgotado: 0 };
const contagem = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
/** `bloqueadas` da resposta da function → contagens (ausente ou torto = 0, nunca um número inventado). */
export function paraBloqueadas(v: unknown): Bloqueadas {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
  return { limiteDeAcesso: contagem(o.limite_de_acesso), acessoNegado: contagem(o.acesso_negado), tempoEsgotado: contagem(o.tempo_esgotado) };
}

/** Códigos que a Edge e a RPC devolvem (lista fixa): só eles vão para o log. */
export const CODIGOS_DO_SITE = [
  'url_invalida', 'url_bloqueada', 'acao_invalida', 'lote_invalido', 'unauthorized', 'forbidden', 'site_sem_produtos',
  'site_bloqueia_leitura',
  'tem_planilha', 'site_fora', 'resposta_grande', 'tipo_invalido', 'empresa_arquivada', 'invalid_input', 'unexpected',
] as const;
export type CodigoDoSite = typeof CODIGOS_DO_SITE[number];

export function codigoDoSite(v: unknown): CodigoDoSite {
  return typeof v === 'string' && (CODIGOS_DO_SITE as readonly string[]).includes(v) ? v as CodigoDoSite : 'unexpected';
}
