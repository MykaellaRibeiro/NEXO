import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveTenantContext } from "../_shared/auth.ts";
import { codigoDe } from "../_shared/log-entrada.ts";
import { buscarSeguro, comoTexto, conferirUrl, ErroDeUrl, type Resposta } from "../_shared/url-segura.ts";
import {
  enderecoCanonico, FQ_VTEX, hostDoCodigo, locsDoSitemap, mesmoSite, sitemapDoSite, type Produto, produtoDaPagina, produtosDaVtex,
  sitemapsDoRobots, totalVtex,
} from "./ler.ts";

/**
 * CATÁLOGO PELO SITE (tech lead, 13/11; contrato em docs/provas/CATALOGO-SITE.md).
 *
 * Quem: JWT do usuário + `has_tenant_role(owner, admin)` na empresa do corpo. NÃO GRAVA NADA:
 * a tela chama em lotes, revisa e salva pela RPC `apply_catalog_import`.
 *   { tenant_id, acao:'descobrir', url }               → VTEX (fatias ≤ 2.500, até 10.000) ou sitemap (até 1.000 URLs)
 *   { tenant_id, acao:'ler', url, fq, de }              → VTEX: até 100 produtos da fatia
 *   { tenant_id, acao:'ler', url, urls:[≤10] }          → sitemap: JSON-LD Product de cada página
 * Toda saída de rede passa pela URL segura (`_shared/url-segura.ts`). Erro só por código da
 * lista fixa, com a mensagem pronta; log só com tenant, ação, contagens e códigos.
 *
 * `service_role` BYPASSA RLS a partir do client `admin`: usado SÓ para conferir o papel
 * (`has_tenant_role`) e se a empresa sincroniza por planilha (`catalog_sources`), sempre com
 * o `ctx.tenantId` provado pelo `resolveTenantContext`.
 */

const LOG = '[catalog-site-import]';
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const UA = 'Mozilla/5.0 (compatible; NexoCatalogo/1.0)';
export const LIMITE_VTEX = 10_000;
export const LIMITE_SITEMAP = 1_000;
const TETO_FATIA = 2_500; // a API de busca da VTEX não passa de _from 2.500
export const TIMEOUT_MS = 20_000;

export const MENSAGENS: Record<string, string> = {
  url_invalida: 'O endereço do site não é válido. Confira e tente de novo.',
  url_bloqueada: 'Esse endereço não pode ser lido pelo Nexo (endereço interno, local ou porta fora do padrão).',
  acao_invalida: 'Pedido inválido.',
  lote_invalido: 'Lote inválido. Recarregue a página e tente de novo.',
  forbidden: 'Só o dono ou um admin da conta importa o catálogo.',
  site_sem_produtos: 'Não encontramos produtos nesse site (nem pela loja VTEX, nem pelo sitemap).',
  site_bloqueia_leitura: 'Este site bloqueia leitura automática. Importe por planilha ou pelo link do feed de produtos da loja.',
  tem_planilha: 'Esta empresa sincroniza o catálogo por planilha. Para importar pelo site, desligue a sincronização da planilha antes.',
  site_fora: 'O site não respondeu agora. Tente de novo em alguns minutos.',
  resposta_grande: 'O site devolveu uma resposta grande demais para ler.',
  tipo_invalido: 'O site devolveu um conteúdo que o Nexo não lê.',
  unexpected: 'Não foi possível ler o site agora. Tente de novo.',
};
const STATUS: Record<string, number> = {
  url_invalida: 400, url_bloqueada: 400, acao_invalida: 400, lote_invalido: 400, forbidden: 403, site_sem_produtos: 404,
  tem_planilha: 409, site_fora: 502, site_bloqueia_leitura: 502, resposta_grande: 502, tipo_invalido: 502, unexpected: 500,
};
/** Status com que o site recusa leitura automática (WAF, login, limite). */
const BLOQUEIO = new Set([401, 403, 429]);
/** Por que o site nao deixou ler uma pagina (o resultado agrupa por motivo; a tela so mostra o agrupado). */
type Motivo = 'limite_de_acesso' | 'acesso_negado' | 'tempo_esgotado';
const motivoDoStatus = (status: number): Motivo => (status === 429 ? 'limite_de_acesso' : 'acesso_negado');
/** Lote do sitemap sem nenhum produto e com ao menos esta fração bloqueada = o site bloqueia a leitura. */
const FRACAO_BLOQUEIO = 0.8;

class Recusa extends Error {
  constructor(readonly codigo: string) { super(codigo); }
}

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
const buscar = (url: string, limiteBytes: number, tipos: string[], accept: string) =>
  buscarSeguro(url, { limiteBytes, timeoutMs: TIMEOUT_MS, tipos, headers: { 'user-agent': UA, accept } });
const json = (r: Resposta) => { try { return JSON.parse(comoTexto(r.bytes)); } catch { return null; } };

// ------------------------------------------------------------------ VTEX

/** A árvore de categorias da VTEX, ou null se o site não é VTEX. */
async function arvoreVtex(origem: string): Promise<{ id: number; name: string; children?: unknown[] }[] | null> {
  try {
    const r = await buscar(`${origem}/api/catalog_system/pub/category/tree/3`, 5_000_000, ['application/json'], 'application/json');
    const a = r.bytes ? json(r) : null;
    return Array.isArray(a) && a.length && a.every((x) => typeof x?.id === 'number') ? a : null;
  } catch (e) {
    if (e instanceof ErroDeUrl && e.codigo === 'url_bloqueada') throw e;
    return null;
  }
}

async function contarVtex(origem: string, fq: string): Promise<number> {
  const r = await buscar(`${origem}/api/catalog_system/pub/products/search?_from=0&_to=0&fq=${encodeURIComponent(fq)}`, 2_000_000, ['application/json'], 'application/json');
  return r.bytes ? totalVtex(r.headers.get('resources')) ?? 0 : 0;
}

type Fatia = { fq: string; nome: string; total: number };

/** Fatias de até 2.500 (o teto da busca VTEX): departamento grande desce para as categorias. */
async function fatiasVtex(origem: string, arvore: { id: number; name: string; children?: unknown[] }[]): Promise<Fatia[]> {
  const fatias: Fatia[] = [];
  let soma = 0;
  const visita = async (no: { id: number; name: string; children?: unknown[] }, caminho: number[], nome: string) => {
    if (soma >= LIMITE_VTEX) return;
    const fq = `C:/${[...caminho, no.id].join('/')}/`;
    const total = await contarVtex(origem, fq);
    if (total === 0) return;
    const filhos = (Array.isArray(no.children) ? no.children : []) as { id: number; name: string; children?: unknown[] }[];
    if (total > TETO_FATIA && filhos.length && caminho.length < 3) {
      for (const f of filhos) await visita(f, [...caminho, no.id], `${nome} > ${f.name}`);
      return;
    }
    const t = Math.min(total, TETO_FATIA);
    fatias.push({ fq, nome, total: t });
    soma += t;
  };
  for (const d of arvore) await visita(d, [], d.name);
  return fatias;
}

// ------------------------------------------------------------------ sitemap

const ehIp = (h: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':') || h.startsWith('[');

/**
 * §8 215: loja digitada pelo domínio SECUNDÁRIO (apelido) com o sitemap todo no principal. O
 * principal só vale como "mesmo site" quando DOIS sinais concordam: o canonical (ou og:url) da
 * página inicial E o host de um `Sitemap:` do robots.txt do domínio digitado (o mesmo domínio,
 * sem `www.`). Nome de domínio (não IP), diferente do digitado, público (url-segura) e página
 * inicial 200. Só é chamado quando o sitemap normal deu 0 (descobrir) ou quando uma URL do lote
 * não é do domínio digitado (ler). Qualquer falha = null (fica como antes).
 */
async function dominioAlternativo(origem: string, host: string): Promise<string | null> {
  try {
    const robots = await buscar(`${origem}/robots.txt`, 1_000_000, ['text/'], 'text/plain');
    const doRobots = new Set<string>();
    for (const s of sitemapsDoRobots(comoTexto(robots.bytes))) { try { doRobots.add(hostDoCodigo(new URL(s).hostname)); } catch { /* inválido */ } }
    if (!doRobots.size) return null;
    const home = await buscar(`${origem}/`, 3_000_000, ['text/html', 'application/xhtml'], 'text/html');
    if (home.status !== 200 || !home.bytes) return null;
    const canonico = enderecoCanonico(comoTexto(home.bytes));
    if (!canonico) return null;
    const u = new URL(canonico, origem);
    const h = hostDoCodigo(u.hostname);
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || ehIp(u.hostname) || !h.includes('.')
      || h === hostDoCodigo(host) || !doRobots.has(h)) return null;
    await conferirUrl(`https://${u.hostname}/`); // público: recusa domínio que resolve para dentro
    return u.hostname;
  } catch { return null; }
}

/**
 * `bloqueado`: o site recusou a leitura (401/403/429) em alguma busca do robots ou do sitemap.
 * `alternativo` (§8 215): domínio principal provado por `dominioAlternativo`, aceito como o digitado.
 */
async function urlsDoSitemap(origem: string, host: string, alternativo: string | null = null): Promise<{ urls: string[]; bloqueado: boolean }> {
  const doSite = (u: string) => sitemapDoSite(u, host) || (!!alternativo && sitemapDoSite(u, alternativo));
  const mesmo = (h: string) => mesmoSite(h, host) || (!!alternativo && mesmoSite(h, alternativo));
  let raizes: string[] = [];
  let bloqueado = false;
  try {
    const r = await buscar(`${origem}/robots.txt`, 1_000_000, ['text/'], 'text/plain');
    if (!r.bytes && BLOQUEIO.has(r.status)) bloqueado = true;
    // §8 178: Sitemap de outro domínio no robots.txt é ignorado sem busca.
    raizes = sitemapsDoRobots(comoTexto(r.bytes)).filter(doSite).slice(0, 5);
  } catch { /* sem robots: segue para o padrão */ }
  if (!raizes.length) raizes = [`${origem}/sitemap.xml`];
  const urls: string[] = [];
  const vistos = new Set<string>();
  const ler = async (u: string, nivel: number) => {
    if (urls.length >= LIMITE_SITEMAP || vistos.has(u) || vistos.size > 30) return;
    vistos.add(u);
    let r: Resposta;
    try { r = await buscar(u, 10_000_000, ['application/xml', 'text/xml', 'text/plain', 'application/octet-stream'], 'application/xml'); } catch { return; }
    if (!r.bytes) { if (BLOQUEIO.has(r.status)) bloqueado = true; return; }
    const { indice, locs } = locsDoSitemap(comoTexto(r.bytes));
    if (indice && nivel < 2) {
      const deProduto = locs.filter((l) => /product|produto/i.test(l));
      // §8 178: filho do índice só do mesmo site ou de subdomínio dele; outro domínio não é buscado.
      for (const filho of (deProduto.length ? deProduto : locs)) if (doSite(filho)) await ler(filho, nivel + 1);
      return;
    }
    for (const l of locs) {
      if (urls.length >= LIMITE_SITEMAP) break;
      try { if (mesmo(new URL(l).hostname) && !urls.includes(l)) urls.push(l); } catch { /* loc inválido */ }
    }
  };
  for (const raiz of raizes) await ler(raiz, 0);
  return { urls, bloqueado };
}

// ------------------------------------------------------------------ handler

// `Deno.serve`: o teste (index.test.ts) troca `Deno.serve` para pegar o handler.
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  const resp = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
  const recusar = (codigo: string) => resp({ error: codigo, message: MENSAGENS[codigo] ?? MENSAGENS.unexpected }, STATUS[codigo] ?? 400);
  if (req.method !== 'POST') return resp({ error: 'method_not_allowed' }, 405);

  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  const { ctx, response } = await resolveTenantContext(req, body, cors, LOG);
  if (!ctx) return response;
  const acao = body?.acao;

  try {
    // Daqui para baixo BYPASSA RLS (só leitura de papel e da fonte de planilha).
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: pode, error: papelErr } = await admin.rpc('has_tenant_role', {
      _tenant_id: ctx.tenantId, _roles: ['owner', 'admin'], _user_id: ctx.userId,
    });
    if (papelErr || pode !== true) throw new Recusa('forbidden');
    const { count: planilhas, error: fonteErr } = await admin.from('catalog_sources')
      .select('id', { count: 'exact', head: true }).eq('tenant_id', ctx.tenantId).eq('enabled', true);
    if (fonteErr) throw fonteErr;
    if ((planilhas ?? 0) > 0) throw new Recusa('tem_planilha');

    if (typeof body?.url !== 'string' || body.url.length > 2048) throw new Recusa('url_invalida');
    // Sem esquema ("loja.com.br") vira https; com outro esquema (file://, ftp://) a URL segura recusa.
    const bruta = body.url.trim();
    const site = await conferirUrl(/^[a-z][a-z0-9+.-]*:\/\//i.test(bruta) ? bruta : `https://${bruta}`);
    const origem = site.origin;
    const host = site.hostname;

    if (acao === 'descobrir') {
      const arvore = await arvoreVtex(origem);
      if (arvore) {
        const fatias = await fatiasVtex(origem, arvore);
        const total = Math.min(fatias.reduce((a, f) => a + f.total, 0), LIMITE_VTEX);
        if (!total) throw new Recusa('site_sem_produtos');
        console.log(`${LOG} tenant=${ctx.tenantId} descobrir origem=vtex fatias=${fatias.length} total=${total}`);
        return resp({ origem: 'vtex', host, total, limite: LIMITE_VTEX, fatias });
      }
      let { urls, bloqueado } = await urlsDoSitemap(origem, host);
      let alternativo = false;
      if (!urls.length && !bloqueado) {
        // §8 215: domínio secundário — só com canonical/og:url E robots apontando o mesmo principal.
        const outro = await dominioAlternativo(origem, host);
        if (outro) { ({ urls, bloqueado } = await urlsDoSitemap(origem, host, outro)); alternativo = true; }
      }
      if (!urls.length) throw new Recusa(bloqueado ? 'site_bloqueia_leitura' : 'site_sem_produtos');
      console.log(`${LOG} tenant=${ctx.tenantId} descobrir origem=sitemap urls=${urls.length} alternativo=${alternativo ? 'sim' : 'nao'}`);
      return resp({ origem: 'sitemap', host, total: urls.length, limite: LIMITE_SITEMAP, urls });
    }

    if (acao === 'ler' && typeof body?.fq === 'string') {
      const de = body.de;
      if (!FQ_VTEX.test(body.fq) || typeof de !== 'number' || !Number.isInteger(de) || de < 0 || de >= TETO_FATIA) throw new Recusa('lote_invalido');
      const produtos: Produto[] = [];
      let total = 0;
      for (const ini of [de, de + 50]) {
        if (ini >= TETO_FATIA || (ini > de && total && ini >= total)) break;
        const fim = Math.min(ini + 49, TETO_FATIA - 1);
        const r = await buscar(`${origem}/api/catalog_system/pub/products/search?_from=${ini}&_to=${fim}&fq=${encodeURIComponent(body.fq)}`,
          8_000_000, ['application/json'], 'application/json');
        if (!r.bytes) { if (ini === de) throw new ErroDeUrl('site_fora'); break; }
        total = totalVtex(r.headers.get('resources')) ?? total;
        produtos.push(...await produtosDaVtex(json(r), host));
      }
      const proximo = de + 100 < Math.min(total, TETO_FATIA) ? de + 100 : null;
      console.log(`${LOG} tenant=${ctx.tenantId} ler origem=vtex produtos=${produtos.length} proximo=${proximo ?? '-'}`);
      return resp({ produtos, proximo });
    }

    if (acao === 'ler' && Array.isArray(body?.urls)) {
      const urls = body.urls as unknown[];
      if (!urls.length || urls.length > 10 || urls.some((u) => typeof u !== 'string')) throw new Recusa('lote_invalido');
      // §8 215: URL de outro domínio só passa se ele for o principal provado (uma conta por lote).
      let alternativo: string | null | undefined;
      for (const u of urls as string[]) {
        let h: string;
        try { h = new URL(u).hostname; } catch { throw new Recusa('lote_invalido'); }
        if (mesmoSite(h, host)) continue;
        if (alternativo === undefined) alternativo = await dominioAlternativo(origem, host);
        if (!alternativo || !mesmoSite(h, alternativo)) throw new Recusa('lote_invalido');
      }
      const produtos: Produto[] = [];
      const falhas: { url: string; codigo: string; motivo?: Motivo }[] = [];
      // Bloqueio por motivo (so contagem). `bloqueadas` (401/403/429) segue sendo a regra de recusa de antes;
      // tempo esgotado entra no resultado, nao na regra: a busca gastou o TIMEOUT_MS inteiro.
      const porMotivo: Record<Motivo, number> = { limite_de_acesso: 0, acesso_negado: 0, tempo_esgotado: 0 };
      let bloqueadas = 0;
      for (const [i, u] of (urls as string[]).entries()) {
        if (i) await espera(300);
        const inicio = Date.now();
        try {
          const r = await buscar(u, 3_000_000, ['text/html', 'application/xhtml'], 'text/html');
          if (!r.bytes && BLOQUEIO.has(r.status)) {
            const motivo = motivoDoStatus(r.status);
            bloqueadas++; porMotivo[motivo]++; falhas.push({ url: u, codigo: 'pagina_bloqueada', motivo }); continue;
          }
          const p = r.bytes ? await produtoDaPagina(comoTexto(r.bytes), r.url, host) : null;
          if (p) produtos.push(p);
          else falhas.push({ url: u, codigo: r.bytes ? 'sem_json_ld' : 'pagina_falhou' });
        } catch (e) {
          if (e instanceof ErroDeUrl && e.codigo === 'url_bloqueada') { falhas.push({ url: u, codigo: 'url_bloqueada' }); continue; }
          // A busca so e cortada por tempo depois de TIMEOUT_MS; queda de conexao e 5xx rapidos nao sao "tempo esgotado".
          if (Date.now() - inicio >= TIMEOUT_MS) { porMotivo.tempo_esgotado++; falhas.push({ url: u, codigo: 'pagina_falhou', motivo: 'tempo_esgotado' }); continue; }
          falhas.push({ url: u, codigo: 'pagina_falhou' });
        }
      }
      // Nenhum produto e (quase) todas as páginas recusadas pelo site: não é "sem produtos", é bloqueio.
      if (!produtos.length && bloqueadas >= Math.ceil(urls.length * FRACAO_BLOQUEIO)) throw new Recusa('site_bloqueia_leitura');
      console.log(`${LOG} tenant=${ctx.tenantId} ler origem=sitemap produtos=${produtos.length} falhas=${falhas.length} bloqueadas=${bloqueadas}`);
      return resp({ produtos, falhas, bloqueadas: porMotivo });
    }

    throw new Recusa('acao_invalida');
  } catch (e) {
    const codigo = e instanceof Recusa ? e.codigo : e instanceof ErroDeUrl ? e.codigo : null;
    if (codigo) {
      console.warn(`${LOG} tenant=${ctx.tenantId} acao=${typeof acao === 'string' ? acao.slice(0, 20) : '-'} recusado=${codigo}`);
      return recusar(codigo);
    }
    console.error(`${LOG} tenant=${ctx.tenantId} erro=${e instanceof Error ? e.name : 'erro'} code=${codigoDe(e)}`);
    return recusar('unexpected');
  }
});
