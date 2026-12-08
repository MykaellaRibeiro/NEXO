// docs/03-FLUXO.md §7 (D24.2a): o histórico do negócio no drawer, montado em português a
// partir do `kind` e do `meta` que a RPC `get_lead_timeline` devolve. A RPC manda o
// título pronto, mas sem acento e com "->" ("Proposta -> Ganho", "Valor: 100 -> 200");
// ele só é usado quando o `meta` não tem o que precisa, e nunca aparece um id.
// Arquivo puro (só imports relativos): o teste em tests/unit importa direto.
import { formatBRL } from './currency.ts';

/** A mesma forma de `ItemDoHistorico` do `api.ts` (bloco "Front novo"). */
export interface EventoDoHistorico {
  kind: 'note' | 'activity' | 'stage_move' | 'deal_event' | 'transfer';
  occurred_at: string;
  actor_name: string | null;
  title: string | null;
  body: string | null;
  meta: Record<string, unknown> | null;
}

export interface LinhaDoHistorico {
  tipo: EventoDoHistorico['kind'];
  titulo: string;
  detalhe: string | null;
  quem: string;
  /** "{dd/mm/aaaa} às {hh:mm}" no fuso da empresa; sem fuso (F54), `null`. */
  quando: string | null;
  /** Mudança de etapa e edição sem pessoa: evento do sistema, mostrado mais apagado. */
  doSistema: boolean;
}

export const ETAPA_SEM_NOME = 'uma etapa anterior';
const SETA = ' -> ';

/** O que a RPC escreve sem acento (ou como marcador) → como a tela mostra. */
const TROCAS: [RegExp, string][] = [
  [/\(etapa removida\)/g, ETAPA_SEM_NOME],
  [/\(sem responsavel\)/g, 'sem responsável'],
  [/\(vazio\)/g, 'vazio'],
  [/^Responsavel:/, 'Responsável:'],
  [/^Titulo:/, 'Título:'],
];
const emPortugues = (t: string) => TROCAS.reduce((s, [de, para]) => s.replace(de, para), t);
/** Título cru da RPC, só quando o `meta` não basta: "->" vira "→". */
const tituloCru = (t: string | null) => (t ? emPortugues(t).split(SETA).join(' → ') : '');

/** Os dois lados de "A -> B" no título da RPC (sem a parte antes de ": "). */
function ladosDoTitulo(titulo: string | null): [string, string] | null {
  if (!titulo) return null;
  const semCampo = titulo.includes(': ') ? titulo.slice(titulo.indexOf(': ') + 2) : titulo;
  const partes = semCampo.split(SETA);
  return partes.length === 2 ? [emPortugues(partes[0].trim()), emPortugues(partes[1].trim())] : null;
}

const texto = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const numero = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : null;
};
const reais = (v: unknown) => {
  const n = numero(v);
  return n === null ? 'sem valor' : formatBRL(n, 2);
};
const PRIORIDADE: Record<string, string> = { low: 'Baixa', medium: 'Média', high: 'Alta' };
const lista = (v: unknown) => (Array.isArray(v) && v.length ? v.filter((x) => typeof x === 'string').join(', ') : 'vazio');

/** Nome da etapa pelo id (do funil de agora) ou pelo título; nunca o id. */
function nomeDaEtapa(id: unknown, doTitulo: string | null, etapas: ReadonlyMap<string, string>): string {
  const daTela = typeof id === 'string' ? etapas.get(id) : undefined;
  if (daTela?.trim()) return daTela.trim();
  return doTitulo && doTitulo.trim() && doTitulo !== ETAPA_SEM_NOME ? doTitulo.trim() : ETAPA_SEM_NOME;
}

function tituloDaEtapa(e: EventoDoHistorico, etapas: ReadonlyMap<string, string>): string {
  const meta = e.meta ?? {};
  const lados = ladosDoTitulo(e.title);
  const para = nomeDaEtapa(meta.to_stage_id, lados ? lados[1] : e.title ? emPortugues(e.title) : null, etapas);
  if (meta.from_stage_id == null && !lados) return `Entrou em ${para}`;
  const de = nomeDaEtapa(meta.from_stage_id, lados ? lados[0] : null, etapas);
  return `De ${de} para ${para}`;
}

function tituloDoEvento(e: EventoDoHistorico): string {
  const m = e.meta ?? {};
  switch (m.field) {
    case 'value':
      return `Valor: ${reais(m.old_value)} → ${reais(m.new_value)}`;
    case 'title':
      return `Título: ${texto(m.old_value) ?? 'vazio'} → ${texto(m.new_value) ?? 'vazio'}`;
    case 'priority':
      return `Prioridade: ${PRIORIDADE[String(m.old_value)] ?? 'vazio'} → ${PRIORIDADE[String(m.new_value)] ?? 'vazio'}`;
    case 'tags':
      return `Tags: ${lista(m.old_value)} → ${lista(m.new_value)}`;
    case 'owner_id': {
      // O meta traz só ids de membro: os nomes estão no título da RPC.
      const lados = ladosDoTitulo(e.title);
      return lados ? `Responsável: ${lados[0]} → ${lados[1]}` : tituloCru(e.title) || 'Responsável mudou';
    }
    default:
      return tituloCru(e.title) || 'Negócio alterado';
  }
}

const formatos = new Map<string, Intl.DateTimeFormat>();
export function quandoNoFuso(iso: string, fuso: string): string {
  let f = formatos.get(fuso);
  if (!f) {
    f = new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    formatos.set(fuso, f);
  }
  return f.format(new Date(iso)).replace(',', ' às');
}

/** Um evento da RPC → a linha da tela. `etapas`: id → nome das etapas do funil de agora. */
export function linhaDoHistorico(e: EventoDoHistorico, etapas: ReadonlyMap<string, string>, fuso: string | null): LinhaDoHistorico {
  const semPessoa = !texto(e.actor_name);
  let titulo: string;
  let detalhe = texto(e.body);
  switch (e.kind) {
    case 'note':
      titulo = 'Nota';
      break;
    case 'activity':
      titulo = texto(e.title) ?? 'Atividade';
      break;
    case 'stage_move':
      titulo = tituloDaEtapa(e, etapas);
      break;
    case 'deal_event':
      titulo = tituloDoEvento(e);
      break;
    case 'transfer': {
      const lados = ladosDoTitulo(e.title);
      titulo = lados ? `De ${lados[0]} para ${lados[1]}` : tituloCru(e.title) || 'Responsável mudou';
      break;
    }
    default:
      titulo = tituloCru(e.title) || 'Evento';
      detalhe = texto(e.body);
  }
  return {
    tipo: e.kind,
    titulo,
    detalhe,
    quem: texto(e.actor_name) ?? 'Sistema',
    quando: fuso ? quandoNoFuso(e.occurred_at, fuso) : null,
    doSistema: e.kind === 'stage_move' || (e.kind === 'deal_event' && semPessoa),
  };
}
