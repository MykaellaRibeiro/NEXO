// docs/03-FLUXO.md §8 (D25.1, D25.2): regras puras da lista de Contatos. Arquivo sem alias
// `@/`: o teste em tests/unit importa direto. D25.2: busca, abas, período, ordem e página
// vão ao banco (`search_contacts`, `contatos_resumo`, `contatos_lista`, como o antigo em
// b180b86); aqui ficam o termo que vale a busca, as datas do período e o rótulo da página.

export type PeriodoDosContatos = 'hoje' | 7 | 30 | 'tudo';
export type OrdemDosContatos = 'recentes' | 'antigos' | 'nome';
/** Aba "Todos" e aba "Sem negócio" (contato sem etapa); as outras são ids de etapa. */
export const TODOS = 'todos';
export const SEM_NEGOCIO = 'sem-negocio';
export const POR_PAGINA = 50;

/** O termo que vai ao `search_contacts`, ou `null` (sem busca): mínimo 2 caracteres; só
 *  número (telefone) a partir de 3 dígitos. */
export function termoDaBusca(texto: string): string | null {
  const t = texto.trim();
  if (t.length < 2) return null;
  if (/^[\d\s()+.-]+$/.test(t) && t.replace(/\D/g, '').length < 3) return null;
  return t;
}

/** O período em datas locais do fuso da empresa ('AAAA-MM-DD', pontas inclusivas) para o
 *  `p_from`/`p_to`; "Tudo" = sem limite. `hoje` e `diasAtras` no fuso da empresa. */
export function datasDoPeriodo(periodo: PeriodoDosContatos, hoje: string, diasAtras: (dia: string, n: number) => string): { de: string | null; ate: string | null } {
  if (periodo === 'tudo') return { de: null, ate: null };
  return { de: periodo === 'hoje' ? hoje : diasAtras(hoje, periodo - 1), ate: hoje };
}

/** A página no banco: com o total da aba, as páginas e "1–50 de 60" (`naPagina` = linhas
 *  que vieram). Página fora do limite volta para dentro. */
export function paginaDe(total: number, pagina: number, naPagina: number): { pagina: number; paginas: number; rotulo: string } {
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const p = Math.min(Math.max(1, pagina), paginas);
  const ini = (p - 1) * POR_PAGINA;
  const n = (x: number) => x.toLocaleString('pt-BR');
  return { pagina: p, paginas, rotulo: total === 0 || naPagina === 0 ? `0 de ${n(total)}` : `${n(ini + 1)}–${n(ini + naPagina)} de ${n(total)}` };
}

/** "Última interação" da referência: "agora", "há N min", "há N h" (hoje), "ontem" ou
 *  "dd/mm"; a segunda linha é a data inteira. Dias no fuso da empresa. */
export function quandoFoi(iso: string | null, ctx: { agora: number; hoje: string; diaDe: (iso: string) => string; diasAtras: (dia: string, n: number) => string }): { curto: string; data: string } | null {
  if (!iso) return null;
  const dia = ctx.diaDe(iso);
  const data = `${dia.slice(8, 10)}/${dia.slice(5, 7)}/${dia.slice(0, 4)}`;
  const min = Math.floor((ctx.agora - Date.parse(iso)) / 60000);
  if (dia === ctx.hoje) {
    if (min < 1) return { curto: 'agora', data };
    if (min < 60) return { curto: `há ${min} min`, data };
    return { curto: `há ${Math.floor(min / 60)} h`, data };
  }
  if (dia === ctx.diasAtras(ctx.hoje, 1)) return { curto: 'ontem', data };
  return { curto: `${dia.slice(8, 10)}/${dia.slice(5, 7)}`, data };
}

/** Recusa do `delete_contact` (D21) em texto nosso, nunca o cru: 42501 (papel ou outra
 *  empresa), 22023 "já foi apagado"; o resto, a frase padrão. */
export function textoAoApagar(e: unknown): string {
  const { code, message } = (e ?? {}) as { code?: string; message?: string };
  if (code === '42501') return 'Você não tem permissão para apagar este contato.';
  if (typeof message === 'string' && message.includes('ja foi apagado')) return 'Este contato já foi apagado.';
  return 'Não deu para apagar. Tentar de novo.';
}
