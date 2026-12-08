// F155 · O negócio da conversa no painel do contato, como o painel do lead da main
// (ChatInterface.tsx:169-195 e inbox/InboxView.tsx:362-385): a barra "{etapa} · n de N etapas"
// sobre as etapas da empresa em ordem, e a próxima tarefa (a pendente com data mais cedo). Datas
// só no fuso da empresa; sem fuso, "—" (nunca o fuso do navegador).
import type { EtapaDoFunil } from './pipeline.ts';

/** Onde o negócio está na barra: o nome da etapa, a posição (1…) e o total, pela `position`. */
export function posicaoNaBarra(etapas: EtapaDoFunil[], stageId: string): { nome: string; n: number; total: number } | null {
  const ordem = [...etapas].sort((a, b) => a.position - b.position);
  const i = ordem.findIndex((e) => e.id === stageId);
  return i < 0 ? null : { nome: ordem[i].title, n: i + 1, total: ordem.length };
}

type TarefaLida = { title: string; isCompleted: boolean; scheduledAt?: string | null };

/** A próxima tarefa: a pendente com data mais cedo (as sem data e as feitas não contam). O
 *  "quando" sai como "dd/mm, hh:mm" no fuso da empresa; sem fuso, "—". */
export function proximaTarefa(tarefas: TarefaLida[], fuso: string | null): { titulo: string; quando: string } | null {
  const primeira = tarefas
    .filter((t) => !t.isCompleted && !!t.scheduledAt)
    .sort((a, b) => Date.parse(a.scheduledAt as string) - Date.parse(b.scheduledAt as string))[0];
  if (!primeira) return null;
  const quando = fuso
    ? new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(primeira.scheduledAt as string))
    : '—';
  return { titulo: primeira.title, quando };
}

/** F155b · Quando a nota foi escrita, "dd/mm/aaaa hh:mm" no fuso da empresa. Sem fuso, `null`
 *  (a nota aparece sem data): a main usava o fuso do navegador, que aqui nunca entra. */
export function quandoDaNota(iso: string, fuso: string | null): string | null {
  if (!fuso || !Number.isFinite(Date.parse(iso))) return null;
  return new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(new Date(iso))
    .replace(',', '');
}
