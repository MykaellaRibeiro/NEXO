// Atividades (S2, /atividades) · o quadro da referência v15 (docs/design/v15/atividades-*.html)
// com a regra de src/pages/Activities.tsx da origin/main. Arquivo puro (sem imports): o teste
// em tests/unit importa direto. O dia de cada atividade vem de quem chama (`diaDe`, o
// `diaNoFuso` do api.ts com o fuso da empresa): aqui só se compara 'AAAA-MM-DD', a mesma
// regra do `deriveActivityCounters` da main (dia civil no fuso, nunca o instante) — o teste
// da api confere que os dois contam igual.

export type TipoDaAtividade = 'note' | 'call' | 'email' | 'meeting' | 'task';

/** Rótulos dos tipos (Activities.tsx:16-22 da origin/main). */
export const ROTULO_DO_TIPO: Record<TipoDaAtividade, string> = {
  call: 'Ligação',
  email: 'E-mail',
  meeting: 'Reunião',
  task: 'Tarefa',
  note: 'Nota',
};
const ORDEM_DOS_TIPOS: TipoDaAtividade[] = ['call', 'email', 'meeting', 'task', 'note'];

/** Os tipos que o "Nova atividade" oferece: Nota não tem data (Kanban.tsx:560 da main). */
export const TIPOS_DE_CRIAR: TipoDaAtividade[] = ['call', 'email', 'meeting', 'task'];

/** Rótulo de cada item das "Movimentações" (Activities.tsx:27-33 da origin/main). */
export const ROTULO_DA_MOVIMENTACAO: Record<string, string> = {
  note: 'Nota',
  activity: 'Atividade',
  stage_move: 'Etapa',
  deal_event: 'Negócio',
  transfer: 'Transferência',
};

interface Agendavel {
  type: string;
  scheduledAt?: string;
  isCompleted: boolean;
  completedAt?: string;
}

export interface Quadro<T> {
  atrasadas: T[];
  hoje: T[];
  amanha: T[];
  /** Depois de amanhã, e as pendentes sem data no fim (a nota sem lembrete). */
  proximos: T[];
  /** Concluídas na janela da leitura (30 dias), a mais recente primeiro. */
  concluidas: T[];
}

/** As colunas do quadro. A lista vem na ordem da leitura (`scheduled_at` crescente: a mais
 *  atrasada primeiro) e cada coluna mantém essa ordem. */
export function montarQuadro<T extends Agendavel>(lista: T[], diaDe: (iso: string) => string, hoje: string, amanha: string): Quadro<T> {
  const q: Quadro<T> = { atrasadas: [], hoje: [], amanha: [], proximos: [], concluidas: [] };
  const semData: T[] = [];
  for (const a of lista) {
    if (a.isCompleted) q.concluidas.push(a);
    else if (!a.scheduledAt) semData.push(a);
    else {
      const dia = diaDe(a.scheduledAt);
      if (dia < hoje) q.atrasadas.push(a);
      else if (dia === hoje) q.hoje.push(a);
      else if (dia === amanha) q.amanha.push(a);
      else q.proximos.push(a);
    }
  }
  q.proximos.push(...semData);
  q.concluidas.sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''));
  return q;
}

/** Só os do tipo escolhido ('todos' = sem filtro). */
export const filtrarPorTipo = <T extends Agendavel>(lista: T[], tipo: string): T[] => (tipo === 'todos' ? lista : lista.filter((a) => a.type === tipo));

/** Os tipos que aparecem na lista, na ordem fixa (a main: "nenhum tipo é inventado"). */
export const tiposPresentes = (lista: Agendavel[]): TipoDaAtividade[] => ORDEM_DOS_TIPOS.filter((t) => lista.some((a) => a.type === t));

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

/** O resumo do topo (v15): "7 atrasadas · nada pra hoje · 1 amanhã". */
export function resumoDoQuadro(q: Quadro<unknown>): string {
  return [
    q.atrasadas.length ? plural(q.atrasadas.length, 'atrasada', 'atrasadas') : 'nenhuma atrasada',
    q.hoje.length ? `${q.hoje.length} pra hoje` : 'nada pra hoje',
    q.amanha.length ? `${q.amanha.length} amanhã` : 'nada amanhã',
  ].join(' · ');
}

const emDias = (dia: string) => Date.UTC(Number(dia.slice(0, 4)), Number(dia.slice(5, 7)) - 1, Number(dia.slice(8, 10))) / 86_400_000;

/** Dias entre dois dias civis ('AAAA-MM-DD'), sem fuso nem horário de verão no meio. */
export const diasEntre = (de: string, ate: string): number => Math.round(emDias(ate) - emDias(de));

/** Quanto passou de uma atrasada: "ontem", "há N dias". */
export function haQuanto(dia: string, hoje: string): string {
  const n = diasEntre(dia, hoje);
  return n <= 1 ? 'ontem' : `há ${n} dias`;
}

/** "dd/mm" de um dia civil. */
export const ddmm = (dia: string): string => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`;

const DIAS_DA_SEMANA = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

export interface DiaDaFaixa {
  dia: string;
  rotulo: string;
  numero: string;
  ehHoje: boolean;
  /** Pendentes com data nesse dia. */
  pendentes: number;
}

/** A faixa da semana da v15: sete dias, começando dois antes de hoje (`semanas` desloca de
 *  sete em sete), com quantas pendentes cada dia tem. */
export function faixaDaSemana(lista: Agendavel[], diaDe: (iso: string) => string, hoje: string, semanas: number): DiaDaFaixa[] {
  const porDia = new Map<string, number>();
  for (const a of lista) if (!a.isCompleted && a.scheduledAt) porDia.set(diaDe(a.scheduledAt), (porDia.get(diaDe(a.scheduledAt)) ?? 0) + 1);
  const inicio = emDias(hoje) - 2 + 7 * semanas;
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date((inicio + i) * 86_400_000);
    const dia = d.toISOString().slice(0, 10);
    return { dia, rotulo: dia === hoje ? 'Hoje' : DIAS_DA_SEMANA[d.getUTCDay()], numero: dia.slice(8, 10), ehHoje: dia === hoje, pendentes: porDia.get(dia) ?? 0 };
  });
}
