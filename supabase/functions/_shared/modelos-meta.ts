// Modelos de mensagem (templates) da API oficial (§8 142 b e c; tech lead, 13/11).
// Fonte unica para a Edge `whatsapp-templates` (lista) e o `whatsapp-sender` (envio). Sem banco;
// o `fetch` vem de quem chama. Nunca loga nem devolve o token; da Graph so HTTP + code.
//
// Esta etapa envia SO variaveis POSICIONAIS no CORPO ({{1}}..{{n}}). Modelo com variavel no
// cabecalho, cabecalho de midia, botao com variavel ou parametros nomeados sai `suportado: false`
// na lista e e recusado no envio (`template_nao_suportado`).
import { GRAPH } from './meta-credenciais.ts';

export type ModeloDaGraph = {
  name?: string; language?: string; category?: string; status?: string; parameter_format?: string;
  components?: { type?: string; format?: string; text?: string; buttons?: { type?: string; url?: string }[] }[];
};

export type Modelo = { nome: string; idioma: string; categoria: string; texto: string; variaveis: number; suportado: boolean };

const CAMPOS = 'name,language,category,status,components,parameter_format';

/** Quantas variaveis posicionais o texto tem ({{1}}..{{n}}): o maior indice. */
export function contarVariaveis(texto: string): number {
  let n = 0;
  for (const m of texto.matchAll(/\{\{\s*(\d+)\s*\}\}/g)) n = Math.max(n, Number(m[1]));
  return n;
}

/** O que a tela mostra de um modelo, e se esta etapa sabe envia-lo. */
export function resumirModelo(t: ModeloDaGraph): Modelo {
  const comps = t.components ?? [];
  const corpo = comps.find((c) => c.type === 'BODY')?.text ?? '';
  const cabecalho = comps.find((c) => c.type === 'HEADER');
  const botoes = comps.find((c) => c.type === 'BUTTONS')?.buttons ?? [];
  const nomeados = t.parameter_format === 'NAMED' || /\{\{\s*[^\d\s}][^}]*\}\}/.test(corpo);
  const cabecalhoPede = !!cabecalho && (cabecalho.format !== undefined && cabecalho.format !== 'TEXT' || /\{\{/.test(cabecalho.text ?? ''));
  const botaoPede = botoes.some((b) => /\{\{/.test(b.url ?? '') || ['COPY_CODE', 'OTP', 'FLOW', 'CATALOG', 'MPM'].includes(b.type ?? ''));
  return {
    nome: t.name ?? '', idioma: t.language ?? '', categoria: t.category ?? '', texto: corpo,
    variaveis: nomeados ? 0 : contarVariaveis(corpo),
    suportado: !!corpo && !nomeados && !cabecalhoPede && !botaoPede,
  };
}

/** O texto final: {{n}} trocado pela n-esima variavel. Quantidade diferente = null. */
export function textoFinal(texto: string, variaveis: string[]): string | null {
  if (contarVariaveis(texto) !== variaveis.length) return null;
  if (variaveis.some((v) => typeof v !== 'string' || v.trim() === '')) return null;
  return texto.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, i) => variaveis[Number(i) - 1]);
}

export class ErroModelos extends Error {
  /** `http`: status da Graph; null = rede (sem resposta). */
  constructor(readonly codigo: 'token_invalido' | 'graph_indisponivel', readonly http: number | null, detalhe: string) {
    super(detalhe);
    this.name = 'ErroModelos';
  }
}

// Codex R8: a proxima pagina NUNCA segue o `paging.next` que a Graph devolve (uma URL qualquer
// levaria o token para fora). So o cursor `paging.cursors.after` e usado, sobre a URL montada
// aqui em cima de GRAPH.
async function pagina(f: typeof fetch, url: string, token: string): Promise<{ data: ModeloDaGraph[]; depois: string | null }> {
  let r: Response;
  try {
    r = await f(url, { headers: { Authorization: `Bearer ${token}` } });
  } catch (e) {
    throw new ErroModelos('graph_indisponivel', null, `rede (${e instanceof Error ? e.name : 'erro'})`);
  }
  if (!r.ok) {
    const j = await r.json().catch(() => null) as { error?: { code?: number } } | null;
    const auth = r.status === 401 || r.status === 403 || j?.error?.code === 190;
    throw new ErroModelos(auth ? 'token_invalido' : 'graph_indisponivel', r.status, `HTTP ${r.status}${j?.error?.code ? ` code=${j.error.code}` : ''}`);
  }
  const j = await r.json().catch(() => ({})) as { data?: ModeloDaGraph[]; paging?: { next?: string; cursors?: { after?: unknown } } };
  const after = j.paging?.cursors?.after;
  return { data: j.data ?? [], depois: j.paging?.next && typeof after === 'string' && after !== '' ? after : null };
}

/** Os modelos APROVADOS da WABA (ate 10 paginas de 100). */
export async function modelosAprovados(f: typeof fetch, waba: string, token: string): Promise<ModeloDaGraph[]> {
  const out: ModeloDaGraph[] = [];
  const base = `${GRAPH}/${encodeURIComponent(waba)}/message_templates?fields=${CAMPOS}&status=APPROVED&limit=100`;
  let after: string | null = null;
  for (let i = 0; i < 10; i++) {
    const p = await pagina(f, after ? `${base}&after=${encodeURIComponent(after)}` : base, token);
    out.push(...p.data.filter((t) => t.status === undefined || t.status === 'APPROVED'));
    if (!p.depois) break;
    after = p.depois;
  }
  return out;
}

/** UM modelo aprovado, por nome e idioma exatos; null se nao ha. */
export async function modeloAprovado(f: typeof fetch, waba: string, token: string, nome: string, idioma: string): Promise<ModeloDaGraph | null> {
  const p = await pagina(f, `${GRAPH}/${encodeURIComponent(waba)}/message_templates?fields=${CAMPOS}&status=APPROVED&name=${encodeURIComponent(nome)}&limit=100`, token);
  return p.data.find((t) => t.name === nome && t.language === idioma && (t.status === undefined || t.status === 'APPROVED')) ?? null;
}
