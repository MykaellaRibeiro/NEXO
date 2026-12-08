// catalog-sync · parte pura: buscar a URL (com tetos) e mapear a lista
// (JSON com `items_path` + `field_map`, ou CSV da planilha modelo da Wolf).
// Sem banco e sem segredo aqui. Mensagens de erro = textos do FLUXO
// (docs/03-FLUXO.md:184 e :246), mostradas ao dono como estão.
//
// O valor do cabeçalho de autenticação NUNCA entra em mensagem nem log, e a
// URL também não (pode carregar chave na query string).

import { parse as lerCsv } from 'https://deno.land/std@0.224.0/csv/parse.ts';
import { buscarSeguro, type CodigoUrl, ErroDeUrl, type Resolvedor, resolvedorPadrao } from '../_shared/url-segura.ts';

// 10.000 para todos (decisão do tech lead, 11/11). Medido no QA com 10.000
// linhas: apply_catalog_sync 1,1 s na 1ª carga e 2,2 s regravando (CATALOGO-CSV.md).
export const LIMITE_ITENS = 10000;
export const LIMITE_BYTES = 10 * 1024 * 1024;
export const TIMEOUT_MS = 20_000;
export const OBRIGATORIOS = ['external_id', 'name', 'price'] as const;

export type FieldMap = Record<string, string>;

export type ItemMapeado = {
  external_id: string;
  name: string;
  price: number | null; // nulo só vem do CSV (preço opcional na planilha)
  description: string | null;
  price_promotional: number | null;
  category: string | null;
  sku: string | null;
  stock: number | null;
  image_url: string | null;
  product_url: string | null;
  active: boolean | null;
  raw: unknown;
};

export type LinhaIgnorada = { linha: number; motivo: string };

export type Mapeamento =
  | { ok: true; itens: ItemMapeado[]; recebidos: number; ignorados: number; linhasIgnoradas?: LinhaIgnorada[]; avisos?: LinhaIgnorada[] }
  | { ok: false; mensagem: string };

export type Leitura =
  | { ok: true; json: unknown; httpStatus: number }
  | { ok: false; mensagem: string; httpStatus: number | null };

export type LeituraTexto =
  | { ok: true; texto: string; httpStatus: number }
  | { ok: false; mensagem: string; httpStatus: number | null };

/** Caminho com ponto (`data.items`, `pricing.sale`, `fotos.0.url`). Vazio = o próprio valor. */
export function lerCaminho(valor: unknown, caminho: string): unknown {
  const c = (caminho ?? '').trim();
  if (!c) return valor;
  let atual: unknown = valor;
  for (const parte of c.split('.')) {
    if (atual === null || atual === undefined) return undefined;
    if (Array.isArray(atual) && /^\d+$/.test(parte)) atual = atual[Number(parte)];
    else if (typeof atual === 'object') atual = (atual as Record<string, unknown>)[parte];
    else return undefined;
  }
  return atual;
}

/** Número de JSON ou texto ("1.234,56", "R$ 99,90", "1234.5"). Inválido = null. */
export function paraNumero(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let s = v.replace(/[^\d,.-]/g, '');
  if (!/\d/.test(s)) return null;
  if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function paraTexto(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s === '' ? null : s;
}

function paraInteiro(v: unknown): number | null {
  const n = paraNumero(v);
  return n === null ? null : Math.trunc(n);
}

function paraBooleano(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  if (['true', '1', 'sim', 'yes', 'ativo', 'active', 's'].includes(s)) return true;
  if (['false', '0', 'nao', 'não', 'no', 'inativo', 'inactive', 'n'].includes(s)) return false;
  return null;
}

function campo(item: unknown, fieldMap: FieldMap, nome: string): unknown {
  const caminho = fieldMap[nome];
  return caminho ? lerCaminho(item, caminho) : undefined;
}

const obrigatorioOk = (item: unknown, fieldMap: FieldMap, nome: (typeof OBRIGATORIOS)[number]) =>
  nome === 'price' ? paraNumero(campo(item, fieldMap, nome)) !== null : paraTexto(campo(item, fieldMap, nome)) !== null;

/** JSON da fonte → itens prontos para o `apply_catalog_sync`. */
export function mapearCatalogo(json: unknown, itemsPath: string, fieldMap: FieldMap): Mapeamento {
  const lista = lerCaminho(json, itemsPath);
  if (!Array.isArray(lista)) {
    const chaves = json && typeof json === 'object' && !Array.isArray(json)
      ? Object.keys(json as Record<string, unknown>).slice(0, 20).join(', ')
      : '';
    return {
      ok: false,
      mensagem: `Não encontramos uma lista em \`${(itemsPath ?? '').trim() || '(raiz)'}\`. O JSON tem estas chaves no topo: ${chaves || '(nenhuma)'}.`,
    };
  }
  if (lista.length === 0) {
    return { ok: false, mensagem: 'A URL respondeu, mas não veio nenhum produto. Confira o caminho da lista nas configurações.' };
  }
  if (lista.length > LIMITE_ITENS) {
    return { ok: false, mensagem: 'Lemos mais de 10.000 produtos. O Nexo sincroniza até 10.000: filtre a URL ou fale com a Wolf.' };
  }
  for (const nome of OBRIGATORIOS) {
    if (!lista.some((item) => obrigatorioOk(item, fieldMap, nome))) {
      return { ok: false, mensagem: `O campo ${nome} não foi encontrado em nenhum item. Confira o mapeamento.` };
    }
  }

  const itens: ItemMapeado[] = [];
  let ignorados = 0;
  for (const item of lista) {
    if (!OBRIGATORIOS.every((nome) => obrigatorioOk(item, fieldMap, nome))) {
      ignorados++;
      continue;
    }
    itens.push({
      external_id: paraTexto(campo(item, fieldMap, 'external_id'))!,
      name: paraTexto(campo(item, fieldMap, 'name'))!,
      price: paraNumero(campo(item, fieldMap, 'price'))!,
      description: paraTexto(campo(item, fieldMap, 'description')),
      price_promotional: paraNumero(campo(item, fieldMap, 'price_promotional')),
      category: paraTexto(campo(item, fieldMap, 'category')),
      sku: paraTexto(campo(item, fieldMap, 'sku')),
      stock: paraInteiro(campo(item, fieldMap, 'stock')),
      image_url: paraTexto(campo(item, fieldMap, 'image_url')),
      product_url: paraTexto(campo(item, fieldMap, 'product_url')),
      active: paraBooleano(campo(item, fieldMap, 'active')),
      raw: item,
    });
  }
  if (itens.length === 0) {
    return { ok: false, mensagem: 'Nenhum produto tem código, nome e preço ao mesmo tempo. Confira o mapeamento.' };
  }
  return { ok: true, itens, recebidos: lista.length, ignorados };
}

// Colunas fixas da planilha modelo, na ordem do modelo (e da export_catalog_csv).
// `foto` (11/11) é obrigatória: o apply grava `image_url` de todo item, então uma
// planilha sem a coluna apagaria as fotos dos migrados.
export const COLUNAS_MODELO = ['codigo', 'nome', 'preco', 'categoria', 'descricao', 'ativo', 'foto'] as const;
type Coluna = (typeof COLUNAS_MODELO)[number];

export const LIMITE_FOTO = 2048;
/** Link da foto: https, até 2.048 caracteres, sem espaço. */
export function fotoValida(s: string): boolean {
  if (s.length > LIMITE_FOTO || /\s/.test(s)) return false;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && u.hostname !== '';
  } catch {
    return false;
  }
}
export const AVISO_FOTO = 'foto inválida (use um link https de até 2.048 caracteres): o produto entra sem foto';

const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

/**
 * CSV da planilha modelo → itens. Linha = número da linha na planilha (cabeçalho = 1).
 * Separador `,` (Google Sheets) ou `;` (Excel BR), decidido pelo cabeçalho.
 * Código repetido derruba tudo; linha sem código/nome, com preço ou ativo
 * inválido é ignorada e listada; linha toda vazia não conta. Preço vazio = nulo.
 * Foto vazia = sem foto; foto inválida NÃO derruba a linha (ignorar desativaria o
 * produto): entra sem foto e a linha vai em `avisos`.
 */
export function mapearCsv(texto: string): Mapeamento {
  const limpo = texto.replace(/^﻿/, '');
  const cab = limpo.split(/\r?\n/, 1)[0] ?? '';
  const separador = cab.split(';').length > cab.split(',').length ? ';' : ',';
  let linhas: string[][];
  try {
    linhas = lerCsv(limpo, { separator: separador }) as string[][];
  } catch (e) {
    const n = (e as { startLine?: number }).startLine;
    return { ok: false, mensagem: `A URL respondeu, mas não devolveu um CSV válido${n ? ` (aspas sem fechar perto da linha ${n})` : ''}. Confira o link "publicar na web" em CSV.` };
  }

  const semProdutos = { ok: false as const, mensagem: 'A URL respondeu, mas a planilha não tem nenhum produto abaixo do cabeçalho.' };
  if (linhas.length === 0) return semProdutos;
  const cabecalho = linhas[0].map(semAcento);
  const faltam = COLUNAS_MODELO.filter((c) => !cabecalho.includes(c));
  if (faltam.length > 0) {
    const quais = faltam.length === 1 ? `Falta a coluna ${faltam[0]}` : `Faltam as colunas ${faltam.join(', ')}`;
    return { ok: false, mensagem: `${quais} na primeira linha da planilha. As colunas do modelo são: ${COLUNAS_MODELO.join(', ')}.` };
  }

  const dados: { linha: number; v: Record<Coluna, string> }[] = [];
  linhas.slice(1).forEach((celulas, i) => {
    const v = Object.fromEntries(COLUNAS_MODELO.map((c) => [c, (celulas[cabecalho.indexOf(c)] ?? '').trim()])) as Record<Coluna, string>;
    if (COLUNAS_MODELO.some((c) => v[c] !== '')) dados.push({ linha: i + 2, v });
  });
  if (dados.length === 0) return semProdutos;
  if (dados.length > LIMITE_ITENS) {
    return { ok: false, mensagem: 'Lemos mais de 10.000 produtos. O Nexo sincroniza até 10.000: divida a planilha ou fale com a Wolf.' };
  }

  const porCodigo = new Map<string, number[]>();
  for (const { linha, v } of dados) if (v.codigo) porCodigo.set(v.codigo, [...(porCodigo.get(v.codigo) ?? []), linha]);
  const repetidos = [...porCodigo].filter(([, ls]) => ls.length > 1);
  if (repetidos.length > 0) {
    const lista = (ls: number[]) => `${ls.slice(0, -1).join(', ')} e ${ls[ls.length - 1]}`;
    const partes = repetidos.slice(0, 10).map(([c, ls]) => `"${c}" nas linhas ${lista(ls)}`);
    const mais = repetidos.length > 10 ? `; e mais ${repetidos.length - 10} códigos` : '';
    return { ok: false, mensagem: `Código repetido na planilha: ${partes.join('; ')}${mais}. Nada foi alterado.` };
  }

  const itens: ItemMapeado[] = [];
  const linhasIgnoradas: LinhaIgnorada[] = [];
  const avisos: LinhaIgnorada[] = [];
  for (const { linha, v } of dados) {
    const preco = v.preco === '' ? null : paraNumero(v.preco);
    const ativo = v.ativo === '' ? null : paraBooleano(v.ativo);
    // numeric(12,2): acima disso o apply inteiro falharia (ex.: código de barras na coluna de preço).
    const motivo = !v.codigo ? 'sem código'
      : !v.nome ? 'sem nome'
      : v.preco !== '' && (preco === null || preco < 0 || preco >= 1e10) ? 'preço inválido'
      : v.ativo !== '' && ativo === null ? 'ativo inválido (use sim ou não)'
      : null;
    if (motivo) { linhasIgnoradas.push({ linha, motivo }); continue; }
    const foto = v.foto !== '' && fotoValida(v.foto) ? v.foto : null;
    if (v.foto !== '' && !foto) avisos.push({ linha, motivo: AVISO_FOTO });
    itens.push({
      external_id: v.codigo, name: v.nome, price: preco, description: v.descricao || null,
      price_promotional: null, category: v.categoria || null, sku: null, stock: null,
      image_url: foto, product_url: null, active: ativo, raw: v,
    });
  }
  if (itens.length === 0) return { ok: false, mensagem: 'Nenhuma linha da planilha tem código e nome. Confira a planilha.' };
  return { ok: true, itens, recebidos: dados.length, ignorados: linhasIgnoradas.length, linhasIgnoradas, avisos };
}

/** GET na fonte: 20 s, até 10 MB, JSON. Sem segredo nas mensagens. */
export async function lerFonte(
  url: string,
  headerName: string | null,
  headerValue: string | null,
  fetchDeTeste?: typeof fetch,
  resolver: Resolvedor = resolvedorPadrao,
): Promise<Leitura> {
  const lido = await baixarTexto(url, headerName, headerValue, fetchDeTeste, 'application/json', resolver);
  if (!lido.ok) return lido;
  try {
    return { ok: true, httpStatus: lido.httpStatus, json: JSON.parse(lido.texto) };
  } catch {
    return { ok: false, httpStatus: lido.httpStatus, mensagem: 'A URL respondeu, mas não devolveu um JSON válido.' };
  }
}

// PLANO §8 153: a fonte passa pela URL SEGURA (_shared/url-segura.ts) — só http(s), IP
// público a cada salto (redirect manual, até 3), cabeçalho de autenticação só na mesma origem.
const MENSAGEM_DA_URL: Record<CodigoUrl, string> = {
  url_invalida: 'A URL não é válida. Confira o endereço.',
  url_bloqueada: 'A URL aponta para um endereço que o Nexo não acessa (interno, local ou porta fora do padrão).',
  site_fora: 'Não conseguimos acessar a URL (fora do ar ou sem resposta em 20 s). Confira o endereço.',
  resposta_grande: 'A URL devolveu mais de 10 MB. O Nexo lê até 10 MB por sincronização.',
  tipo_invalido: 'A URL devolveu um tipo de conteúdo que o Nexo não lê.',
};

/** GET na fonte: 20 s, até 10 MB, texto (UTF-8, o BOM sai no TextDecoder). Sem segredo nas mensagens. */
export async function baixarTexto(
  url: string,
  headerName: string | null,
  headerValue: string | null,
  fetchDeTeste: typeof fetch | undefined,
  accept: string,
  resolver: Resolvedor = resolvedorPadrao,
): Promise<LeituraTexto> {
  const headers: Record<string, string> = { accept };
  if (headerName && headerValue) headers[headerName] = headerValue;
  try {
    // Produção: sem `fetchDeTeste` -> a conexão vai no IP conferido (url-segura). O `fetch` de
    // teste nunca é passado pela Edge (auditoria C 2.1).
    const transporte = fetchDeTeste
      ? (u: URL, _ips: string[], init: { headers: Record<string, string>; signal: AbortSignal }) =>
        fetchDeTeste(u.href, { headers: init.headers, redirect: 'manual', signal: init.signal })
      : undefined;
    const r = await buscarSeguro(url, { transporte, resolver, limiteBytes: LIMITE_BYTES, timeoutMs: TIMEOUT_MS, headers });
    if (r.bytes === null) return { ok: false, httpStatus: r.status, mensagem: `A URL respondeu ${r.status}. Confira a URL e a autenticação.` };
    return { ok: true, httpStatus: r.status, texto: new TextDecoder().decode(r.bytes) };
  } catch (e) {
    if (e instanceof ErroDeUrl) return { ok: false, httpStatus: null, mensagem: MENSAGEM_DA_URL[e.codigo] };
    return { ok: false, httpStatus: null, mensagem: MENSAGEM_DA_URL.site_fora };
  }
}
