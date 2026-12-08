// knowledge-ingest · a parte sem rede: limites, texto do HTML, normalização e os
// pedaços (contrato: docs/05-BACKEND.md §4.8 e §5; desenho em
// docs/provas/BASE-CONHECIMENTO-DESENHO.md).

export const LIMITE_PDF_BYTES = 15 * 1024 * 1024; // como o catalog-ai-import
export const LIMITE_PAGINAS_PDF = 30;
export const LIMITE_CARACTERES = 200_000; // texto extraído, por material
export const LIMITE_TITULO = 120;
export const LIMITE_LINK_BYTES = 2 * 1024 * 1024;
export const TIMEOUT_LINK_MS = 10_000;
export const LIMITE_URL = 2000;

// Pedaço de até 1.200 caracteres, cortado em parágrafo, fim de frase ou espaço
// depois dos 900; o seguinte começa ~150 antes do fim (sobreposição, numa palavra
// inteira). Cada pedaço traz pelo menos 750 caracteres novos: a soma dos pedaços
// fica abaixo de 1,2 × o texto, dentro do teto que `gravar_material_conhecimento`
// confere (1,25 × + 1.500).
export const TAMANHO_PEDACO = 1200;
export const MINIMO_PEDACO = 900;
export const SOBREPOSICAO = 150;

export type TipoMaterial = 'texto' | 'pdf' | 'link';

/** Espaços e quebras: CRLF vira LF, espaço repetido vira um, 3+ quebras viram 2. */
export function normalizar(t: string): string {
  return t
    .replace(/\r\n?/g, '\n')
    .replace(/[\t\f\v  -​  　]/g, ' ')
    .split('\n').map((l) => l.replace(/ {2,}/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const NOMEADAS: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ordm: 'º', ordf: 'ª', deg: '°', euro: '€', copy: '©', reg: '®', hellip: '…', ndash: '–', mdash: '—', laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’' };
const ACENTOS: Record<string, string> = { acute: '\u0301', grave: '\u0300', circ: '\u0302', tilde: '\u0303', uml: '\u0308', cedil: '\u0327' };

/** Entidades HTML: numéricas, as comuns e as letras acentuadas (`&eacute;`, `&ccedil;`...). */
export function decodificarEntidades(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    if (NOMEADAS[e.toLowerCase()] !== undefined) return NOMEADAS[e.toLowerCase()];
    const a = /^([a-z])(acute|grave|circ|tilde|uml|cedil)$/i.exec(e);
    return a ? (a[1] + ACENTOS[a[2].toLowerCase()]).normalize('NFC') : m;
  });
}

// §8 172 (K1): tag de abertura que esconde o elemento: atributo `hidden`, `aria-hidden="true"` ou
// `style` com `display:none` / `visibility:hidden`. Classe de CSS (.d-none etc.) NÃO é lida (limite, §8).
const ESCONDIDO = /<([a-z][a-z0-9-]*)\b(?=[^>]*?(?:\shidden(?=[\s=>/])|\saria-hidden\s*=\s*["']?true\b|\sstyle\s*=\s*(["'])[^"']*?(?:display\s*:\s*none|visibility\s*:\s*hidden)[^"']*\2))[^>]*>/i;
const VAZIOS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/** Tira cada elemento escondido com TUDO o que tem dentro (conta o aninhamento da mesma tag). */
export function semEscondidos(html: string): string {
  let s = html;
  for (let voltas = 0; voltas < 10_000; voltas++) {
    const m = ESCONDIDO.exec(s);
    if (!m) break;
    const tag = m[1].toLowerCase();
    const ini = m.index;
    let fim = ini + m[0].length;
    if (!VAZIOS.has(tag) && !/\/\s*>$/.test(m[0])) {
      const marca = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
      marca.lastIndex = fim;
      let nivel = 1;
      let t: RegExpExecArray | null;
      fim = s.length; // sem fechamento: o resto da página estava dentro do escondido
      while ((t = marca.exec(s))) {
        if (t[1]) { if (--nivel === 0) { fim = t.index + t[0].length; break; } }
        else if (!/\/\s*>$/.test(t[0])) nivel++;
      }
    }
    s = s.slice(0, ini) + ' ' + s.slice(fim);
  }
  return s;
}

/** Texto visível de uma página HTML: sem script, style, nav, svg, comentários e elementos escondidos. */
export function textoDoHtml(html: string): string {
  const semRuido = semEscondidos(html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|nav|svg|template|iframe|head)\b[\s\S]*?<\/\1\s*>/gi, ' '));
  const comQuebras = semRuido
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|section|article|main|aside|header|footer|li|ul|ol|tr|table|h[1-6]|blockquote|pre|dd|dt|dl)\b[^>]*>/gi, '\n\n');
  return normalizar(decodificarEntidades(comQuebras.replace(/<[^>]+>/g, ' ')));
}

/** Os pedaços, na ordem. Texto vazio = nenhum pedaço. */
export function emPedacos(texto: string): string[] {
  const out: string[] = [];
  const n = texto.length;
  let i = 0;
  while (i < n) {
    let fim = Math.min(i + TAMANHO_PEDACO, n);
    if (fim < n) {
      const base = i + MINIMO_PEDACO;
      const janela = texto.slice(base, fim);
      let corte = janela.lastIndexOf('\n\n');
      if (corte < 0) {
        let ultimo = -1;
        for (const m of janela.matchAll(/[.!?…](?=\s)/g)) ultimo = m.index! + 1;
        corte = ultimo;
      }
      if (corte < 0) corte = Math.max(janela.lastIndexOf('\n'), janela.lastIndexOf(' '));
      if (corte >= 0) fim = base + corte;
    }
    const pedaco = texto.slice(i, fim).trim();
    if (pedaco) out.push(pedaco);
    if (fim >= n) break;
    let prox = fim - SOBREPOSICAO;
    const espaco = texto.slice(prox, fim).search(/\s/);
    prox = espaco >= 0 ? prox + espaco + 1 : fim;
    i = Math.max(prox, i + 1);
  }
  return out;
}

/** Título: 1 a 120 caracteres depois do trim; null se não servir. */
export function tituloValido(t: unknown): string | null {
  if (typeof t !== 'string') return null;
  const s = t.trim().replace(/\s+/g, ' ');
  return s.length >= 1 && s.length <= LIMITE_TITULO ? s : null;
}

/** Mensagem pronta para a tela, por código. Nenhuma cita o material. */
export const MENSAGENS: Record<string, string> = {
  unauthorized: 'Faça login de novo.',
  forbidden: 'Só o dono ou um admin da conta sobe material.',
  tenant_id_required: 'Empresa não informada.',
  invalid_input: 'Envie um texto, um PDF ou um link (um deles).',
  titulo_invalido: `Dê um título de 1 a ${LIMITE_TITULO} caracteres.`,
  pdf_grande: `O PDF passa de 15 MB ou de ${LIMITE_PAGINAS_PDF} páginas: divida o arquivo.`,
  pdf_ilegivel: 'Não conseguimos abrir o PDF (protegido por senha ou corrompido).',
  sem_texto: 'Não achamos texto no material (PDF escaneado não é lido).',
  texto_grande: 'O material passa de 200 mil caracteres: divida em partes.',
  limite_da_empresa: 'A empresa já tem 20 materiais ou 1 milhão de caracteres: apague algum antes.',
  url_invalida: 'O link não é um endereço válido.',
  url_bloqueada: 'Esse link não pode ser lido (endereço interno ou não permitido).',
  site_fora: 'O site não respondeu. Tente de novo ou cole o texto.',
  resposta_grande: 'A página passa de 2 MB: cole o texto.',
  tipo_invalido: 'O link não é uma página nem um PDF.',
  erro_ao_gravar: 'Não conseguimos gravar agora. Tente de novo.',
};
