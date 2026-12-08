// catalog-ai-import · a parte sem rede: pedido à Anthropic, leitura da resposta,
// as barreiras de preço e de código, e o CSV no formato da planilha modelo.
// Decisão do tech lead, 11/11 (proposta da sessão C). NÃO grava nada.
//
// Preço inventado, 3 barreiras:
//  1. o prompt manda deixar `preco` nulo quando o preço não está escrito, e copiar
//     o trecho literal em `trecho_preco`;
//  2. o servidor confere que o trecho existe no TEXTO do documento (texto do PDF
//     extraído aqui, ou o texto das páginas que o web_fetch trouxe) e que o número
//     está dentro do trecho;
//  3. linha que não passa sai com o preço VAZIO e a marca na coluna `conferir`.
// Código nunca inventado: o código só fica se estiver escrito no texto do
// documento; senão o servidor gera um determinístico do nome (`IA-…`) e marca.
import { COLUNAS_MODELO, paraNumero } from '../catalog-sync/mapear.ts';

export const MODELO = 'claude-sonnet-5-5';
export const LIMITE_PDF_BYTES = 15 * 1024 * 1024;
export const LIMITE_PAGINAS_PDF = 30;
export const LIMITE_PAGINAS_LINK = 10; // max_uses do web_fetch
export const LIMITE_URL = 250; // o web_fetch recusa URL maior (url_too_long)
// A saída é a lista inteira em JSON (~50-80 tokens por produto). Acima disso o
// catálogo não cabe numa importação: "divida o PDF".
export const MAX_TOKENS = 16000;

export type Produto = {
  codigo: string | null;
  nome: string;
  preco: number | null;
  trecho_preco: string | null;
  categoria: string | null;
  descricao: string | null;
  ativo: boolean;
  pagina: number | null;
};

const textoOuNulo = { anyOf: [{ type: 'string' }, { type: 'null' }] };
/** Esquema da saída (output_config.format). Conferido de novo em código (`lerSaida`). */
export const ESQUEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['produtos', 'aviso'],
  properties: {
    produtos: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['codigo', 'nome', 'preco', 'trecho_preco', 'categoria', 'descricao', 'ativo', 'pagina'],
        properties: {
          codigo: textoOuNulo,
          nome: { type: 'string' },
          preco: { anyOf: [{ type: 'number' }, { type: 'null' }] },
          trecho_preco: textoOuNulo,
          categoria: textoOuNulo,
          descricao: textoOuNulo,
          ativo: { type: 'boolean' },
          pagina: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
        },
      },
    },
    aviso: textoOuNulo,
  },
} as const;

export const SISTEMA = `Você extrai a lista de produtos de um catálogo (PDF ou site) para uma planilha.
Regras:
1. Só produtos que estão no documento. Não invente produto.
2. codigo: copie exatamente o código, SKU ou referência escrito no documento para aquele produto. Se não houver, null. Nunca crie um código.
3. preco: só se o preço daquele produto estiver escrito no documento; senão null. Nunca estime, calcule nem arredonde. Em trecho_preco copie, letra por letra, o trecho do documento onde o preço aparece (ex.: "R$ 59,90"); sem preço, null.
4. nome: como está escrito. categoria e descricao: do documento (descrição curta, até 300 caracteres) ou null.
5. ativo: true, a não ser que o documento diga que o produto saiu de linha.
6. pagina: no PDF, o número da página (1 = primeira); no site, a ordem da página que você abriu (1 = o link recebido); null se não souber.
7. aviso: se não achar produtos, ou se o conteúdo parecer incompleto (página montada por JavaScript, catálogo cortado), explique em uma frase; senão null.`;

export type Entrada =
  | { tipo: 'pdf'; base64: string }
  | { tipo: 'link'; url: string; dominio: string };

/** Corpo da Messages API: só o documento ou o link (nada da empresa vai junto). */
export function pedido(e: Entrada, anteriores: unknown[] = []) {
  const conteudo = e.tipo === 'pdf'
    ? [
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: e.base64 } },
      { type: 'text', text: 'Extraia os produtos deste catálogo em PDF.' },
    ]
    : [{
      type: 'text',
      text: `Extraia os produtos do catálogo deste site: ${e.url}\nAbra o link com a ferramenta web_fetch e, se a lista continuar em outras páginas do mesmo site (categorias, próxima página), abra até ${LIMITE_PAGINAS_LINK - 1} delas.`,
    }];
  return {
    model: MODELO,
    max_tokens: MAX_TOKENS,
    system: SISTEMA,
    // Extração: pouco raciocínio. A saída é conferida pelo esquema e pelas barreiras.
    output_config: { effort: 'low', format: { type: 'json_schema', schema: ESQUEMA } },
    ...(e.tipo === 'link'
      ? {
        // 20250910 (sem filtragem dinâmica) de propósito: a 20260209 pode filtrar a
        // página com código antes de chegar à resposta, e a barreira 2 precisa do
        // texto bruto que o web_fetch trouxe. Citações desligadas (padrão): são
        // incompatíveis com output_config.format.
        tools: [{ type: 'web_fetch_20250910', name: 'web_fetch', allowed_domains: [e.dominio], max_uses: LIMITE_PAGINAS_LINK }],
      }
      : {}),
    messages: [{ role: 'user', content: conteudo }, ...anteriores],
  };
}

type Bloco = { type?: string; text?: string; content?: unknown };

/** Texto das páginas que o web_fetch trouxe (só texto; PDF por link fica de fora). */
export function textoBuscado(blocos: Bloco[]): string[] {
  const out: string[] = [];
  for (const b of blocos) {
    if (b.type !== 'web_fetch_tool_result') continue;
    const r = b.content as { type?: string; content?: { source?: { type?: string; data?: unknown } } } | undefined;
    if (r?.type === 'web_fetch_result' && r.content?.source?.type === 'text' && typeof r.content.source.data === 'string') {
      out.push(r.content.source.data);
    }
  }
  return out;
}

const ehTexto = (v: unknown) => typeof v === 'string';
const textoOuNull = (v: unknown) => v === null || ehTexto(v);

/** O JSON do modelo conferido contra o esquema em código. Item fora do esquema sai e é contado. */
export function lerSaida(texto: string): { ok: true; produtos: Produto[]; descartados: number; aviso: string | null } | { ok: false } {
  let j: unknown;
  try { j = JSON.parse(texto); } catch { return { ok: false }; }
  const o = j as { produtos?: unknown; aviso?: unknown };
  if (!o || typeof o !== 'object' || !Array.isArray(o.produtos) || !textoOuNull(o.aviso ?? null)) return { ok: false };
  const produtos: Produto[] = [];
  let descartados = 0;
  for (const p of o.produtos as Record<string, unknown>[]) {
    const valido = p && typeof p === 'object'
      && textoOuNull(p.codigo) && ehTexto(p.nome) && (p.nome as string).trim() !== ''
      && (p.preco === null || (typeof p.preco === 'number' && Number.isFinite(p.preco)))
      && textoOuNull(p.trecho_preco) && textoOuNull(p.categoria) && textoOuNull(p.descricao)
      && typeof p.ativo === 'boolean' && (p.pagina === null || Number.isInteger(p.pagina));
    if (!valido) { descartados++; continue; }
    produtos.push(p as unknown as Produto);
  }
  return { ok: true, produtos, descartados, aviso: (o.aviso as string | null) ?? null };
}

/** Sem acento, minúsculo e sem espaço: o texto extraído do PDF quebra e junta espaços. */
export const normalizar = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, '');

/** Barreira 2: o trecho existe no documento e contém o número. */
export function precoConfere(preco: number, trecho: string | null, textoNorm: string): boolean {
  if (!trecho || !textoNorm) return false;
  const t = normalizar(trecho);
  if (t === '' || !textoNorm.includes(t)) return false;
  return (trecho.match(/\d[\d.,]*/g) ?? []).some((m) => {
    const n = paraNumero(m);
    return n !== null && Math.abs(n - preco) < 0.005;
  });
}

const ocorrencias = (texto: string, s: string): number[] => {
  const out: number[] = [];
  for (let i = texto.indexOf(s); i !== -1; i = texto.indexOf(s, i + 1)) out.push(i);
  return out;
};

/**
 * Codex R7 item 1: o preço só vale no TRECHO do produto. Trecho = do nome do produto
 * até o próximo nome de OUTRO produto da lista, ou o fim da página (texto
 * normalizado, página por página). Um trecho por ocorrência do nome. Antes, bastava
 * o preço existir em qualquer lugar do documento: o "Bone" ficava com o preço da
 * "Calca" que vinha antes dele na mesma página. Catálogo com o preço ANTES do nome
 * sai com o preço vazio e marcado (conservador). Ocorrência que é só o começo de um
 * nome mais longo da lista ("Camisa" dentro de "Camisa Polo") não conta.
 */
export function trechosDoProduto(nome: string, paginasNorm: string[], nomesNorm: string[]): string[] {
  const n = normalizar(nome);
  if (!n) return [];
  const outros = [...new Set(nomesNorm.filter((o) => o && o !== n))];
  const maiores = outros.filter((o) => o.length > n.length && o.includes(n));
  const trechos: string[] = [];
  for (const pg of paginasNorm) {
    const cobertos = maiores.flatMap((o) => ocorrencias(pg, o).map((s) => [s, s + o.length]));
    for (const i of ocorrencias(pg, n)) {
      if (cobertos.some(([s, e]) => s <= i && i + n.length <= e)) continue;
      let fim = pg.length;
      for (const o of outros) {
        const j = pg.indexOf(o, i + n.length);
        if (j !== -1 && j < fim) fim = j;
      }
      trechos.push(pg.slice(i, fim));
    }
  }
  return trechos;
}

/**
 * Auditoria B 14/11 (4.1/4.2): os PREÇOS POSSÍVEIS de um trecho = os valores
 * monetários distintos nele (texto normalizado: "r$" + número,
 * ou número com ",dd"). Mais de um = o trecho não diz qual é o dele: kit que cita o
 * produto ("acompanha Bone ... R$ 199,90" e depois "Bone R$ 39,90"), grade com os
 * nomes numa linha e os preços na de baixo ("Calca Bone Camisa R$ 129,90 R$ 39,90
 * R$ 59,90"), rodapé com frete. Nesses casos o preço sai vazio + "preço ambíguo":
 * nunca o do vizinho.
 */
const PRECO_POSSIVEL = /r\$\d[\d.]*(?:,\d{1,2})?|\d[\d.]*,\d{2}/g;
export function precosPossiveis(trechos: string[]): Set<number> {
  const valores = new Set<number>();
  for (const t of trechos) {
    for (const m of t.match(PRECO_POSSIVEL) ?? []) {
      const v = paraNumero(m.replace(/^r\$/, '').replace(/\.+$/, ''));
      if (v !== null) valores.add(Math.round(v * 100));
    }
  }
  return new Set([...valores].map((c) => c / 100));
}

async function codigoDoNome(nome: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalizar(nome))));
  return 'IA-' + Array.from(h.slice(0, 5), (x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export type Linha = { codigo: string; nome: string; preco: number | null; categoria: string; descricao: string; ativo: boolean; conferir: string };

/** Barreiras 2 e 3 + código nunca inventado. `textos` = texto do documento (páginas). */
export async function conferir(produtos: Produto[], textos: string[]): Promise<Linha[]> {
  const textoNorm = normalizar(textos.join('\n'));
  const paginasNorm = textos.map(normalizar);
  const nomesNorm = produtos.map((p) => normalizar(p.nome));
  const trechos = (nome: string) => trechosDoProduto(nome, paginasNorm, nomesNorm);
  const linhas: Linha[] = [];
  const gerados = new Map<string, number>();
  for (const p of produtos) {
    const marcas: string[] = [];
    let codigo = (p.codigo ?? '').trim();
    if (codigo && !(textoNorm && textoNorm.includes(normalizar(codigo)))) {
      marcas.push('código não encontrado no documento: código gerado');
      codigo = '';
    } else if (!codigo) {
      marcas.push('sem código no documento: código gerado');
    }
    if (!codigo) {
      const base = await codigoDoNome(p.nome);
      const n = (gerados.get(base) ?? 0) + 1;
      gerados.set(base, n);
      codigo = n === 1 ? base : `${base}-${n}`;
    }
    let preco: number | null = null;
    if (p.preco !== null) {
      if (p.preco < 0 || p.preco >= 1e10 || !precoConfere(p.preco, p.trecho_preco, textoNorm)) {
        marcas.push('preço não confirmado no documento');
      } else if (!trechos(p.nome).some((t) => precoConfere(p.preco!, p.trecho_preco, t))) {
        marcas.push('preço fora do trecho do produto');
      } else if (trechos(p.nome).filter((t) => precoConfere(p.preco!, p.trecho_preco, t)).every((t) => precosPossiveis([t]).size > 1)) {
        // Revisao C (R3): por TRECHO. Ambiguo so quando todo trecho do proprio produto que
        // contem o preco tem mais de um valor; o "Bone R$ 39,90" dele (um valor so) vale
        // mesmo com o Bone citado dentro do Kit.
        marcas.push('preço ambíguo');
      } else {
        preco = Math.round(p.preco * 100) / 100;
      }
    }
    linhas.push({
      codigo, nome: p.nome.trim(), preco, categoria: (p.categoria ?? '').trim(),
      descricao: (p.descricao ?? '').trim().slice(0, 300), ativo: p.ativo, conferir: marcas.join('; '),
    });
  }
  // Código escrito em dois produtos derruba a planilha inteira no catalog-sync: marca as duas.
  const vistos = new Map<string, Linha[]>();
  for (const l of linhas) vistos.set(l.codigo, [...(vistos.get(l.codigo) ?? []), l]);
  for (const ls of vistos.values()) {
    if (ls.length > 1) for (const l of ls) l.conferir = [l.conferir, 'código repetido'].filter(Boolean).join('; ');
  }
  return linhas;
}

const aspas = (s: string) => `"${s.replace(/"/g, '""')}"`;
const precoBr = (n: number | null) => n === null ? '' : n.toFixed(2).replace('.', ',');

/** Mesmo formato da export_catalog_csv (vírgula, tudo entre aspas, \n, sem BOM) + coluna `conferir`. */
export function paraCsv(linhas: Linha[]): string {
  const cab = [...COLUNAS_MODELO, 'conferir'].map(aspas).join(',');
  const corpo = linhas.map((l) =>
    [l.codigo, l.nome, precoBr(l.preco), l.categoria, l.descricao, l.ativo ? 'sim' : 'nao', '', l.conferir].map(aspas).join(',')
  );
  return [cab, ...corpo].join('\n') + '\n';
}

/** URL do link: https, sem usuário/senha, até 250 caracteres. Devolve o domínio para o allowed_domains. */
export function validarLink(v: unknown): { ok: true; url: string; dominio: string } | { ok: false; mensagem: string } {
  if (typeof v !== 'string' || v.trim() === '') return { ok: false, mensagem: 'Informe o link do catálogo.' };
  const s = v.trim();
  if (s.length > LIMITE_URL) return { ok: false, mensagem: `O link passa de ${LIMITE_URL} caracteres.` };
  let u: URL;
  try { u = new URL(s); } catch { return { ok: false, mensagem: 'O link não é um endereço válido.' }; }
  if (u.protocol !== 'https:') return { ok: false, mensagem: 'O link tem de começar com https://.' };
  if (u.username || u.password) return { ok: false, mensagem: 'O link não pode ter usuário ou senha.' };
  return { ok: true, url: u.toString(), dominio: u.hostname };
}
