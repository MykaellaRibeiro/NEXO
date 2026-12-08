import { useRef, useState } from 'react';
import { Briefcase, CalendarClock, Check, Ellipsis, Mail, MessageCircle, NotebookPen, Phone, SquareCheckBig, Users, type LucideIcon } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { horaNoFuso } from '@/lib/datasDaConversa';
import { ddmm, haQuanto, ROTULO_DO_TIPO, type TipoDaAtividade } from '@/lib/atividades';
import { iniciais } from '@/lib/iniciais';
import { cn } from '@/lib/utils';
import type { TenantActivity } from '@/services/api';

const ICONE_DO_TIPO: Record<TipoDaAtividade, LucideIcon> = { call: Phone, email: Mail, meeting: Users, task: SquareCheckBig, note: NotebookPen };

const ITEM =
  'flex w-full items-center gap-2 rounded-control px-2.5 py-2 text-left text-body text-text hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [&_svg]:size-4 [&_svg]:text-text-muted';

// Cartão da referência v15 (docs/design/v15/atividades-*.html): tipo, "há N dias" na
// atrasada, título, contato (abre a conversa), dia · hora no fuso da empresa e "Feita"
// (concluir/reabrir, Activities.tsx da origin/main). "Opções": reagendar, abrir a conversa
// e abrir o negócio. Quem só vê (viewer) não tem "Feita" nem "Reagendar": a RLS de
// `deal_activities` recusaria, a tela só não oferece.
export function CartaoDaAtividade({
  a,
  fuso,
  diaDe,
  hoje,
  atrasada,
  podeMexer,
  aoConcluir,
  aoReagendar,
  aoAbrirConversa,
  aoAbrirNegocio,
}: {
  a: TenantActivity;
  fuso: string;
  diaDe: (iso: string) => string;
  hoje: string;
  atrasada: boolean;
  podeMexer: boolean;
  aoConcluir: (feita: boolean) => void;
  aoReagendar: (botao: HTMLElement | null) => void;
  aoAbrirConversa: () => void;
  aoAbrirNegocio: () => void;
}) {
  const [opcoes, setOpcoes] = useState(false);
  const botaoDeOpcoes = useRef<HTMLButtonElement>(null);
  const tipo = (a.type in ROTULO_DO_TIPO ? a.type : 'task') as TipoDaAtividade;
  const Icone = ICONE_DO_TIPO[tipo];
  const dia = a.scheduledAt ? diaDe(a.scheduledAt) : null;
  const quando = a.scheduledAt && dia ? `${ddmm(dia)} · ${horaNoFuso(a.scheduledAt, fuso)}` : 'sem data';
  const negocio = a.dealTitle && a.dealTitle !== a.leadName ? a.dealTitle : null;
  const feita = a.isCompleted;
  return (
    <article aria-label={a.title} className="flex flex-col gap-2 rounded-tile border border-border bg-surface p-3 shadow-card">
      <div className="flex items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-[10.5px] font-extrabold uppercase tracking-[0.06em] text-text-muted">
          <Icone className="size-[13px]" aria-hidden="true" />
          {ROTULO_DO_TIPO[tipo]}
        </span>
        <span className="flex-1" />
        {atrasada && dia && <span className="rounded-full bg-danger-soft px-[7px] py-0.5 text-[11px] font-extrabold tabular-nums text-danger">{haQuanto(dia, hoje)}</span>}
        <Popover open={opcoes} onOpenChange={setOpcoes}>
          <PopoverTrigger asChild>
            <button
              ref={botaoDeOpcoes}
              type="button"
              aria-label={`Opções: ${a.title}`}
              className="-my-1 flex size-[28px] items-center justify-center rounded-control text-text-muted hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch [@media(pointer:coarse)]:min-w-touch"
            >
              <Ellipsis className="size-4" aria-hidden="true" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-56 p-1.5">
            <ul className="flex flex-col">
              {podeMexer && !feita && (
                <li>
                  <button
                    type="button"
                    className={ITEM}
                    onClick={() => {
                      setOpcoes(false);
                      aoReagendar(botaoDeOpcoes.current);
                    }}
                  >
                    <CalendarClock aria-hidden="true" />
                    Reagendar
                  </button>
                </li>
              )}
              {a.contactId && (
                <li>
                  <button
                    type="button"
                    className={ITEM}
                    onClick={() => {
                      setOpcoes(false);
                      aoAbrirConversa();
                    }}
                  >
                    <MessageCircle aria-hidden="true" />
                    Abrir conversa
                  </button>
                </li>
              )}
              <li>
                <button
                  type="button"
                  className={ITEM}
                  onClick={() => {
                    setOpcoes(false);
                    aoAbrirNegocio();
                  }}
                >
                  <Briefcase aria-hidden="true" />
                  Abrir negócio
                </button>
              </li>
            </ul>
          </PopoverContent>
        </Popover>
      </div>
      <p className={cn('text-body-strong text-text', feita && 'text-text-faint line-through')}>{a.title}</p>
      {a.description && <p className="line-clamp-2 text-small text-text-muted">{a.description}</p>}
      <div className="flex min-w-0 items-center gap-1.5 text-small">
        <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary-soft text-[8.5px] font-extrabold text-primary-text">
          {iniciais(a.leadName)}
        </span>
        {a.contactId ? (
          <button
            type="button"
            onClick={aoAbrirConversa}
            aria-label={`Abrir conversa com ${a.leadName}`}
            className="min-w-0 truncate rounded-sm font-bold text-primary-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
          >
            {a.leadName}
          </button>
        ) : (
          <span className="min-w-0 truncate font-bold text-text">{a.leadName}</span>
        )}
        {negocio && <span className="min-w-0 truncate text-text-faint">· {negocio}</span>}
      </div>
      <div className="flex items-center gap-2">
        <span className={cn('rounded-full bg-field px-[7px] py-0.5 text-[11px] font-extrabold tabular-nums text-text-muted', atrasada && 'bg-danger-soft text-danger')}>{quando}</span>
        <span className="flex-1" />
        {podeMexer && (
          <button
            type="button"
            aria-pressed={feita}
            aria-label={feita ? `Reabrir: ${a.title}` : `Marcar como feita: ${a.title}`}
            onClick={() => aoConcluir(!feita)}
            className={cn(
              'inline-flex h-[28px] items-center gap-1.5 rounded-full border border-border py-0 pl-1.5 pr-2.5 text-small font-bold text-text-muted transition-colors duration-150 ease-out hover:border-border-strong hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:h-touch',
              feita && 'border-success text-success',
            )}
          >
            <span aria-hidden="true" className={cn('flex size-4 items-center justify-center rounded-full border-2 border-text-faint', feita && 'border-success bg-success text-surface')}>
              {feita && <Check className="size-3" strokeWidth={3} />}
            </span>
            {feita ? 'Reabrir' : 'Feita'}
          </button>
        )}
      </div>
    </article>
  );
}
