// catalog-site-import · a parte sem rede: do JSON-LD (página de produto) e da API pública da
// VTEX para o Produto do contrato (docs/provas/CATALOGO-SITE.md), o código estável e o sitemap.

export type Produto = {
  codigo: string;
  sku: string | null;
  nome: string;
  preco: number | null;
  preco_promocional: number | null;
  categoria: string | null;
  descricao: string | null;
  foto: string | null;
  url: string;
  em_estoque: boolean;
  conferir: string[];
};

const ENTIDADES: Record<string, string> = { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'", nbsp: ' ', '#39': "'" };

/** Código numérico válido → caractere; fora do Unicode ou surrogate → '' (auditoria C 14/11, 2.6:
 *  `&#99999999;` fazia `String.fromCodePoint` lançar RangeError e o lote inteiro virava `unexpected`). */
const doCodigo = (n: number) => (Number.isInteger(n) && n >= 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : '');

/** Entidades HTML (nomeadas comuns e numéricas) → texto. Entidade numérica inválida é ignorada. */
export function decodificar(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k.startsWith('#x')) return doCodigo(parseInt(k.slice(2), 16));
    if (k.startsWith('#')) return doCodigo(parseInt(k.slice(1), 10));
    return ENTIDADES[k] ?? m;
  });
}

/** HTML → texto puro, espaços colapsados, até `max` caracteres. Vazio = null. */
export function textoPuro(s: unknown, max = 2000): string | null {
  if (typeof s !== 'string') return null;
  const t = decodificar(s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
}

/** Só `https://` válido, até 2.048 caracteres. */
export function fotoHttps(u: unknown): string | null {
  if (typeof u !== 'string') return null;
  try {
    const x = new URL(u.trim());
    return x.protocol === 'https:' && x.href.length <= 2048 ? x.href : null;
  } catch { return null; }
}

/** Preço: número ou texto ("68.03", "68,03", "1.234,56"). Negativo/inválido = null. */
export function paraPreco(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null;
  if (typeof v !== 'string' || !v.trim()) return null;
  let s = v.trim().replace(/[^\d.,]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

/** Host do código: minúsculo, sem `www.`. */
export const hostDoCodigo = (host: string) => host.toLowerCase().replace(/^www\./, '');

/** URL canônica: esquema + host minúsculo + caminho (sem query nem fragmento). */
export function urlCanonica(u: string): string {
  const x = new URL(u);
  return `${x.protocol}//${x.hostname.toLowerCase()}${x.pathname}`;
}

async function sha16(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Código estável: `site:<host>:<chave>`; sem chave, `site:<host>:u<16 hex do sha-256 da URL
 * canônica>`. Chave só de dígitos perde os zeros à esquerda: na VTEX o JSON-LD da página traz o
 * SKU com zeros (04097714) e a API o `itemId` sem (4097714) — o mesmo produto tem o mesmo código
 * pelos dois caminhos (reimportar pelo outro caminho não duplica).
 */
export async function codigoDoProduto(host: string, chave: string | null, url: string): Promise<string> {
  const h = hostDoCodigo(host);
  let limpo = chave?.trim().replace(/\s+/g, '-').slice(0, 100);
  if (limpo && /^\d+$/.test(limpo)) limpo = limpo.replace(/^0+(?=\d)/, '');
  return limpo ? `site:${h}:${limpo}` : `site:${h}:u${await sha16(urlCanonica(url))}`;
}

const conferirDe = (p: { preco: number | null; foto: string | null; sku: string | null }) =>
  [p.preco === null ? 'sem_preco' : null, p.foto === null ? 'sem_foto' : null, p.sku === null ? 'sem_sku' : null].filter((x): x is string => !!x);

// ------------------------------------------------------------------ página de produto
// §8 209: o produto da página vem, nesta ordem, de (1) JSON-LD `Product`, (2) JSON-LD
// `ProductGroup` (Shopify: a 1ª variante de `hasVariant` com preço), (3) microdata
// `itemtype=schema.org/Product` e (4) `og:title` + `product:price:amount`/`og:price:amount`.
// Preço <= 0 vira vazio (sem_preco), nunca R$ 0. Em (3) e (4) o preço é obrigatório: sem ele a
// página não vira produto (toda página tem og:title).

type Obj = Record<string, unknown>;

/** Preço maior que zero, ou null. */
const precoPositivo = (v: unknown) => { const p = paraPreco(v); return p !== null && p > 0 ? p : null; };

const ehTipo = (o: Obj, t: string) => o['@type'] === t || (Array.isArray(o['@type']) && (o['@type'] as unknown[]).includes(t));

/** Os objetos do tipo pedido nos blocos JSON-LD da página (inclusive dentro de `@graph`). */
function objetosDoLd(html: string, tipo: string): Obj[] {
  const out: Obj[] = [];
  const visita = (x: unknown) => {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) return x.forEach(visita);
    const o = x as Obj;
    if (ehTipo(o, tipo)) out.push(o);
    if (o['@graph']) visita(o['@graph']);
  };
  for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visita(JSON.parse(m[1].trim())); } catch { /* bloco inválido */ }
  }
  return out;
}

/** Os objetos `Product` dos blocos JSON-LD da página (inclusive dentro de `@graph`). */
export const produtosDoLd = (html: string): Obj[] => objetosDoLd(html, 'Product');

const emEstoqueLd = (a: unknown) => typeof a === 'string' && /instock|limitedavailability|instoreonly|preorder/i.test(a.replace(/^https?:\/\/schema\.org\//i, ''));

/** As ofertas de um objeto JSON-LD (lista, AggregateOffer com `offers` ou uma só). */
function ofertasLd(p: Obj): Obj[] {
  const b = p.offers;
  if (!b || typeof b !== 'object') return [];
  if (Array.isArray(b)) return b.filter((o) => o && typeof o === 'object') as Obj[];
  const o = b as Obj;
  return ehTipo(o, 'AggregateOffer') && o.offers ? ([] as Obj[]).concat(o.offers as Obj[]) : [o];
}

/** Preço da 1ª oferta (ou o `lowPrice` do AggregateOffer). */
function precoLd(p: Obj): number | null {
  const ofertas = ofertasLd(p);
  const o = ofertas[0] ?? {};
  return precoPositivo(o.price ?? o.lowPrice ?? (p.offers as Obj | undefined)?.lowPrice);
}

const skuLd = (p: Obj) => {
  const s = [p.sku, p.mpn, p.productID, p.gtin13, p.gtin].find((x) => typeof x === 'string' || typeof x === 'number');
  return s === undefined ? null : textoPuro(String(s), 100);
};
const fotoLd = (p: Obj) => ([] as unknown[]).concat(p.image ?? []).map((i) => fotoHttps(typeof i === 'string' ? i : (i as Obj)?.url)).find((x) => x) ?? null;

type Lido = { nome: string | null; preco: number | null; foto: string | null; sku: string | null; url: string | null; categoria: string | null; descricao: string | null; em_estoque: boolean };

function doProductLd(p: Obj): Lido {
  const ofertas = ofertasLd(p);
  return {
    nome: textoPuro(p.name, 300), preco: precoLd(p), foto: fotoLd(p), sku: skuLd(p),
    url: typeof p.url === 'string' ? p.url : null, categoria: typeof p.category === 'string' ? textoPuro(p.category, 200) : null,
    descricao: textoPuro(p.description), em_estoque: ofertas.length ? ofertas.some((o) => emEstoqueLd(o.availability)) : true,
  };
}

/**
 * ProductGroup: nome, descrição e foto do grupo; preço e SKU da 1ª variante com preço; em estoque se
 * QUALQUER variante com oferta estiver (sem oferta nas variantes, vale a do grupo).
 */
function doGrupoLd(g: Obj): Lido {
  const base = doProductLd(g);
  const variantes = ([] as unknown[]).concat(g.hasVariant ?? []).filter((v) => v && typeof v === 'object') as Obj[];
  const comOferta = variantes.filter((x) => ofertasLd(x).length);
  const em_estoque = comOferta.length ? comOferta.some((x) => doProductLd(x).em_estoque) : base.em_estoque;
  const v = variantes.find((x) => precoLd(x) !== null);
  if (!v) return { ...base, em_estoque };
  const dv = doProductLd(v);
  return { ...base, preco: dv.preco, sku: dv.sku ?? base.sku, foto: base.foto ?? dv.foto, em_estoque };
}

// ---- microdata e meta

/** Atributo de uma tag de abertura (valor decodificado), ou null. */
function atributo(tag: string, nome: string): string | null {
  const m = new RegExp(`\\s${nome}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? decodificar(m[1] ?? m[2] ?? m[3] ?? '') : null;
}

const VAZIAS = new Set(['meta', 'link', 'img', 'source', 'br', 'hr', 'input']);

/** Fim do elemento que abre em `ini` (conta o aninhamento da mesma tag); sem fechamento = fim do html. */
function fimDoElemento(html: string, ini: number, abertura: string, tag: string): number {
  const depois = ini + abertura.length;
  if (VAZIAS.has(tag) || /\/\s*>$/.test(abertura)) return depois;
  const marca = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
  marca.lastIndex = depois;
  let nivel = 1;
  let t: RegExpExecArray | null;
  while ((t = marca.exec(html))) {
    if (t[1]) { if (--nivel === 0) return t.index + t[0].length; }
    else if (!/\/\s*>$/.test(t[0])) nivel++;
  }
  return html.length;
}

const ABERTURA = /<([a-z][a-z0-9-]*)\b[^>]*>/gi;

/** Os elementos (html inteiro) cuja tag de abertura passa no teste, sem sobrepor. */
function elementos(html: string, teste: (tag: string) => boolean): string[] {
  const out: string[] = [];
  const re = new RegExp(ABERTURA.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (!teste(m[0])) continue;
    const fim = fimDoElemento(html, m.index, m[0], m[1].toLowerCase());
    out.push(html.slice(m.index, fim));
    re.lastIndex = fim;
  }
  return out;
}

const comItemscope = (tag: string) => /\sitemscope\b/i.test(tag);
const ehItemtypeProduct = (tag: string) => comItemscope(tag) && (atributo(tag, 'itemtype') ?? '').trim().split(/\s+/).some((t) => /^https?:\/\/schema\.org\/Product\/?$/i.test(t));

/** O conteúdo do escopo SEM os escopos aninhados (marca, oferta, avaliação...). */
function semAninhados(escopo: string): string {
  const abre = /^<[^>]*>/.exec(escopo)?.[0] ?? '';
  let dentro = escopo.slice(abre.length);
  for (const filho of elementos(dentro, comItemscope)) dentro = dentro.replace(filho, ' ');
  return dentro;
}

/** Valor do 1º `itemprop` (content, src/href ou o texto do elemento) num pedaço de html. */
function valorProp(html: string, prop: string): string | null {
  const re = new RegExp(ABERTURA.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (!/\sitemprop\s*=/i.test(m[0])) continue;
    const props = atributo(m[0], 'itemprop')?.split(/\s+/) ?? [];
    if (!props.includes(prop)) continue;
    const tag = m[1].toLowerCase();
    const direto = atributo(m[0], 'content') ?? (tag === 'img' || tag === 'source' ? atributo(m[0], 'src') : null)
      ?? (tag === 'link' || tag === 'a' ? atributo(m[0], 'href') : null);
    if (direto !== null) return direto;
    return html.slice(m.index + m[0].length, fimDoElemento(html, m.index, m[0], tag)).replace(/<\/[a-z0-9-]+\s*>$/i, '');
  }
  return null;
}

function doMicrodata(html: string, urlPagina: string): Lido | null {
  const escopo = elementos(html, ehItemtypeProduct)[0];
  if (!escopo) return null;
  const proprio = semAninhados(escopo);
  const ofertas = elementos(escopo.slice(/^<[^>]*>/.exec(escopo)![0].length), (t) => comItemscope(t) && (atributo(t, 'itemprop')?.split(/\s+/) ?? []).includes('offers'));
  const oferta = ofertas.find((o) => precoPositivo(valorProp(o, 'price') ?? valorProp(o, 'lowPrice')) !== null);
  const preco = precoPositivo(valorProp(proprio, 'price')) ?? (oferta ? precoPositivo(valorProp(oferta, 'price') ?? valorProp(oferta, 'lowPrice')) : null);
  if (preco === null) return null;
  const sku = ['sku', 'mpn', 'productID', 'gtin13'].map((p) => valorProp(proprio, p)).find((x) => x?.trim());
  const estoque = oferta ? valorProp(oferta, 'availability') : valorProp(proprio, 'availability');
  const imagem = valorProp(proprio, 'image');
  return {
    nome: textoPuro(valorProp(proprio, 'name'), 300), preco, sku: sku ? textoPuro(sku, 100) : null,
    foto: imagem ? fotoHttps(new URL(imagem.trim(), urlPagina).href) : null,
    url: valorProp(proprio, 'url'), categoria: textoPuro(valorProp(proprio, 'category'), 200),
    descricao: textoPuro(valorProp(proprio, 'description')), em_estoque: estoque === null ? true : emEstoqueLd(estoque),
  };
}

/** `<meta property|name=... content=...>` → mapa (a 1ª de cada chave). */
function metas(html: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const chave = (atributo(m[0], 'property') ?? atributo(m[0], 'name'))?.toLowerCase();
    const valor = atributo(m[0], 'content');
    if (chave && valor !== null && !out.has(chave)) out.set(chave, valor);
  }
  return out;
}

function doOg(html: string): Lido | null {
  const mt = metas(html);
  const preco = precoPositivo(mt.get('product:price:amount') ?? mt.get('og:price:amount'));
  if (preco === null) return null;
  const estoque = mt.get('product:availability') ?? mt.get('og:availability');
  return {
    nome: textoPuro(mt.get('og:title'), 300), preco, sku: textoPuro(mt.get('product:retailer_item_id'), 100), foto: fotoHttps(mt.get('og:image')),
    url: mt.get('og:url') ?? null, categoria: null, descricao: textoPuro(mt.get('og:description')),
    em_estoque: estoque === undefined ? true : !/out.?of.?stock|^oos$|discontinued|esgotado/i.test(estoque.trim()),
  };
}

/** O produto da página (ordem acima) → Produto. Null se não houver ou sem nome. */
export async function produtoDaPagina(html: string, urlPagina: string, host: string): Promise<Produto | null> {
  const ld = produtosDoLd(html)[0];
  const grupo = ld ? undefined : objetosDoLd(html, 'ProductGroup')[0];
  const lido = ld ? doProductLd(ld) : grupo ? doGrupoLd(grupo) : doMicrodata(html, urlPagina) ?? doOg(html);
  if (!lido?.nome) return null;
  let urlProduto = urlPagina;
  try { if (lido.url) urlProduto = fotoHttps(new URL(lido.url, urlPagina).href) ?? urlPagina; } catch { /* url inválida: a da página */ }
  const { nome, preco, foto, sku } = lido;
  return {
    codigo: await codigoDoProduto(host, sku, urlProduto),
    sku, nome, preco, preco_promocional: null, categoria: lido.categoria,
    descricao: lido.descricao, foto, url: urlProduto, em_estoque: lido.em_estoque,
    conferir: conferirDe({ preco, foto, sku }),
  };
}

// ------------------------------------------------------------------ VTEX

type ItemVtex = {
  itemId?: string; name?: string; nameComplete?: string; ean?: string;
  referenceId?: { Key?: string; Value?: string }[];
  images?: { imageUrl?: string }[];
  sellers?: { commertialOffer?: { Price?: number; ListPrice?: number; AvailableQuantity?: number; IsAvailable?: boolean } }[];
};
type ProdutoVtex = { productName?: string; productReference?: string; link?: string; categories?: string[]; description?: string; items?: ItemVtex[] };

/** Caminho VTEX "/Cozinha/Utilidades/Facas/" → "Cozinha > Utilidades > Facas". */
export function categoriaVtex(cats: unknown): string | null {
  if (!Array.isArray(cats) || typeof cats[0] !== 'string') return null;
  const partes = (cats[0] as string).split('/').map((x) => x.trim()).filter(Boolean);
  return partes.length ? partes.join(' > ').slice(0, 200) : null;
}

/** Um Produto por SKU (item) da resposta da API de busca da VTEX. */
export async function produtosDaVtex(lista: unknown, host: string): Promise<Produto[]> {
  if (!Array.isArray(lista)) return [];
  const out: Produto[] = [];
  for (const p of lista as ProdutoVtex[]) {
    const itens = Array.isArray(p.items) ? p.items : [];
    const url = fotoHttps(p.link);
    if (!url) continue;
    for (const it of itens) {
      const nome = textoPuro(itens.length > 1 ? (it.nameComplete ?? it.name ?? p.productName) : (p.productName ?? it.nameComplete), 300);
      if (!nome) continue;
      // `sku` mostrado = o código de referência da loja (RefId); o CÓDIGO do produto vem do
      // `itemId`, que é o `sku` do JSON-LD da página (mesmo código pelos dois caminhos).
      const ref = it.referenceId?.find((r) => r?.Key === 'RefId')?.Value ?? it.referenceId?.[0]?.Value;
      const skuBruto = ref || it.itemId || p.productReference || null;
      const sku = skuBruto ? textoPuro(String(skuBruto), 100) : null;
      const chave = it.itemId ? textoPuro(String(it.itemId), 100) : sku;
      const oferta = it.sellers?.[0]?.commertialOffer ?? {};
      const venda = paraPreco(oferta.Price);
      const lista = paraPreco(oferta.ListPrice);
      const comDesconto = venda !== null && lista !== null && lista > venda;
      const preco = comDesconto ? lista : (venda && venda > 0 ? venda : null);
      const foto = (it.images ?? []).map((i) => fotoHttps(i?.imageUrl)).find((x) => x) ?? null;
      out.push({
        codigo: await codigoDoProduto(host, chave, url),
        sku, nome, preco, preco_promocional: comDesconto ? venda : null,
        categoria: categoriaVtex(p.categories), descricao: textoPuro(p.description), foto, url,
        em_estoque: (oferta.AvailableQuantity ?? 0) > 0 && oferta.IsAvailable !== false,
        conferir: conferirDe({ preco, foto, sku }),
      });
    }
  }
  return out;
}

/** "0-49/8505" (cabeçalho `resources` da VTEX) → 8505. */
export function totalVtex(resources: string | null): number | null {
  const m = resources?.match(/\/(\d+)\s*$/);
  return m ? Number(m[1]) : null;
}

export const FQ_VTEX = /^C:(\/\d{1,9}){1,4}\/$/;

// ------------------------------------------------------------------ sitemap

/** `<loc>` do XML do sitemap (índice ou lista), na ordem. */
export function locsDoSitemap(xml: string): { indice: boolean; locs: string[] } {
  const indice = /<sitemapindex[\s>]/i.test(xml);
  const locs = [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?([^<\]]+?)(?:\]\]>)?\s*<\/loc>/gi)].map((m) => decodificar(m[1].trim()));
  return { indice, locs };
}

/** `Sitemap:` do robots.txt. */
export function sitemapsDoRobots(txt: string): string[] {
  return [...txt.matchAll(/^\s*sitemap:\s*(\S+)\s*$/gim)].map((m) => m[1]);
}

/** §8 215: o endereço do `<link rel="canonical">` da página, ou o do `og:url`; null se nenhum. */
export function enderecoCanonico(html: string): string | null {
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    if ((atributo(m[0], 'rel') ?? '').toLowerCase().split(/\s+/).includes('canonical')) {
      const href = atributo(m[0], 'href')?.trim();
      if (href) return href;
    }
  }
  return metas(html).get('og:url')?.trim() || null;
}

/** Mesmo site: hostname igual, ignorando `www.`. */
export const mesmoSite = (a: string, b: string) => hostDoCodigo(a) === hostDoCodigo(b);
/** §8 178: o host do SITEMAP pode ser o próprio site ou um subdomínio dele (cdn.loja.com.br para
 *  loja.com.br; "www." tirado antes). Outro domínio não é buscado. */
export function sitemapDoSite(url: string, host: string): boolean {
  try {
    const h = hostDoCodigo(new URL(url).hostname);
    const base = hostDoCodigo(host);
    return h === base || h.endsWith(`.${base}`);
  } catch { return false; }
}
