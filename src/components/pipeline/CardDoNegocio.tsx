import { useState, type DragEvent } from 'react';
import { ArrowRight, CircleCheck, CircleX, MoreHorizontal, TriangleAlert } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { formatBRL } from '@/lib/currency';
import { ehTerminal, empresaDoNegocio, estaParado, nomeDoNegocio, origemDoNegocio, semWhatsapp, tempoNaEtapa, tempoNoFunil, type EtapaDoFunil } from '@/lib/pipeline';
import { cn } from '@/lib/utils';
import type { Deal } from '@/types';
import { IconeDaOrigem } from './OrigemDoContato';

export const TIPO_DO_ARRASTO = 'application/x-nexo-negocio';

const ITEM_DO_MENU =
  'flex min-h-10 w-full items-center gap-2 rounded-control px-2.5 text-left text-body text-text transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-text-muted';

// docs/04-DESIGN.md §8 "Card do Kanban" e docs/03-FLUXO.md §7. O card é arrastável
// (fora das etapas de sistema); a alternativa sem mouse é o menu "Ações", que tem
// "Mover para…", "Marcar como ganho" e "Marcar como perdido". F129: clicar em qualquer parte
// do card abre o painel (menos o ⋯ e o menu dele); pelo teclado, o nome é o foco do card
// (um Tab por card; Enter e Espaço abrem), e o anel de foco contorna o card inteiro.
const BOTAO_DO_MENU =
  'flex h-7 w-7 shrink-0 items-center justify-center rounded-control text-text-faint transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:h-touch [@media(pointer:coarse)]:w-touch';

export function CardDoNegocio({
  negocio,
  etapa,
  destinos,
  agora,
  aoAbrir,
  aoMover,
  aoGanhar,
  aoPerder,
  aoArrastar,
  podeMexer,
  temAnuncio,
}: {
  negocio: Deal;
  etapa: EtapaDoFunil;
  // Etapas para onde o card pode ir ("Mover para…"); vazio = card numa etapa de sistema.
  destinos: EtapaDoFunil[];
  agora: number;
  aoAbrir: () => void;
  aoMover: (stageId: string) => void;
  aoGanhar: () => void;
  aoPerder: () => void;
  // Avisa a página que o arrasto começou/terminou (para as colunas saberem se aceitam).
  aoArrastar: (ativo: boolean) => void;
  /** F187 · agent ou acima (`podeEditarNegocio`): o viewer só lê, sem arrastar nem o menu ⋯.
   *  Só esconde: quem tranca é o banco (`move_deal_stage`, `close_deal`). */
  podeMexer: boolean;
  /** #5 (PORT-A2, e60): o NEGÓCIO (não o contato) veio de um anúncio da Meta
   *  (`anuncios_dos_negocios`) — tem prioridade sobre `contactSource` (contato que já
   *  existia antes do anúncio fica com source 'whatsapp'). `undefined` enquanto não
   *  respondeu: ícone pelo `contactSource`, sem trocar depois que a resposta chegar vazia. */
  temAnuncio?: boolean;
}) {
  const [menu, setMenu] = useState(false);
  // F127: o Popover do Radix (≈10 componentes) só monta no primeiro clique; até lá, o mesmo botão.
  const [menuUsado, setMenuUsado] = useState(false);
  const [arrastando, setArrastando] = useState(false);
  const nome = nomeDoNegocio(negocio);
  const empresa = empresaDoNegocio(negocio);
  const tempo = tempoNaEtapa(negocio, agora);
  const parado = estaParado(negocio, etapa, agora);
  // #33 (PORT-A2): tempo no funil inteiro, só quando diferente do tempo na etapa (o chip
  // já mostra a etapa) e só em etapa aberta — Ganho/Perdido não tem "há quanto tempo".
  const noFunil = !ehTerminal(etapa) ? tempoNoFunil(negocio, agora) : null;
  const mostrarNoFunil = noFunil && noFunil !== tempo;
  // Arrastar e o menu ⋯: fora das etapas de sistema e só para quem pode mexer no negócio (F187).
  const aberto = !ehTerminal(etapa) && podeMexer;

  const comecarArrasto = (e: DragEvent) => {
    e.dataTransfer.setData(TIPO_DO_ARRASTO, negocio.id);
    e.dataTransfer.effectAllowed = 'move';
    setArrastando(true);
    aoArrastar(true);
  };

  return (
    <li>
      <article
        draggable={aberto}
        onDragStart={aberto ? comecarArrasto : undefined}
        onDragEnd={() => {
          setArrastando(false);
          aoArrastar(false);
        }}
        onClick={(e) => {
          // O menu ⋯ abre num portal: o clique nele borbulha pelo React até aqui, mas não está
          // dentro do card. Botões do card (⋯, o próprio nome) cuidam do seu clique.
          const alvo = e.target as HTMLElement;
          if (!e.currentTarget.contains(alvo) || alvo.closest('button')) return;
          aoAbrir();
        }}
        aria-label={nome}
        className={cn(
          'flex flex-col gap-2 rounded-tile border border-border [background:var(--kanban-card-fundo)] p-3 shadow-card transition-[box-shadow,transform] duration-150 ease-out has-[[data-abre-o-card]:focus-visible]:ring-2 has-[[data-abre-o-card]:focus-visible]:ring-primary-text',
          aberto ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
          arrastando && 'rotate-1 shadow-popover motion-reduce:rotate-0',
        )}
      >
        <div className="flex items-start gap-2">
          <button
            type="button"
            data-abre-o-card
            onClick={aoAbrir}
            className="min-w-0 flex-1 truncate rounded-sm text-left text-body-strong text-text focus-visible:outline-none"
          >
            {nome}
          </button>
          <IconeDaOrigem origem={temAnuncio ? 'meta_ads' : origemDoNegocio(negocio)} />
        </div>
        {empresa && <p className="-mt-1 truncate text-small text-text-muted">{empresa}</p>}
        {semWhatsapp(negocio) && (
          <p className="flex items-center gap-1.5 text-small font-bold text-warning">
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
            Número sem WhatsApp
          </p>
        )}
        <div className="flex items-center gap-1.5">
          {negocio.value > 0 && <b className="text-body-strong tabular-nums text-text">{formatBRL(negocio.value, 0)}</b>}
          <span className="flex-1" />
          {tempo && (
            <span
              title={parado ? 'Parado: 3 dias ou mais na mesma etapa.' : 'Tempo na etapa'}
              className={cn(
                'inline-flex h-5 items-center rounded-full px-1.5 text-[11px] font-bold tabular-nums',
                parado ? 'bg-warning-soft text-warning' : 'bg-surface-hover text-text-muted',
              )}
            >
              {tempo}
              {parado && <span className="sr-only"> · parado</span>}
            </span>
          )}
          {aberto && !menuUsado && (
            <button
              type="button"
              aria-label={`Ações de ${nome}`}
              aria-haspopup="dialog"
              aria-expanded={false}
              onClick={() => {
                setMenuUsado(true);
                setMenu(true);
              }}
              className={BOTAO_DO_MENU}
            >
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </button>
          )}
          {aberto && menuUsado && (
            <Popover open={menu} onOpenChange={setMenu}>
              <PopoverTrigger asChild>
                <button type="button" aria-label={`Ações de ${nome}`} className={BOTAO_DO_MENU}>
                  <MoreHorizontal className="size-4" aria-hidden="true" />
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-60 p-1.5">
                <p className="px-2.5 pb-1 pt-1.5 text-label font-bold text-text-faint">Mover para…</p>
                <ul>
                  {destinos.map((d) => (
                    <li key={d.id}>
                      <button
                        type="button"
                        className={ITEM_DO_MENU}
                        onClick={() => {
                          setMenu(false);
                          aoMover(d.id);
                        }}
                      >
                        <ArrowRight aria-hidden="true" />
                        <span className="truncate">{d.title}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="my-1 h-px bg-divisor" />
                <button
                  type="button"
                  className={ITEM_DO_MENU}
                  onClick={() => {
                    setMenu(false);
                    aoGanhar();
                  }}
                >
                  <CircleCheck aria-hidden="true" />
                  Marcar como ganho
                </button>
                <button
                  type="button"
                  className={ITEM_DO_MENU}
                  onClick={() => {
                    setMenu(false);
                    aoPerder();
                  }}
                >
                  <CircleX aria-hidden="true" />
                  Marcar como perdido
                </button>
              </PopoverContent>
            </Popover>
          )}
        </div>
        {mostrarNoFunil && (
          <p className="truncate text-small text-text-muted" title={`No funil há ${noFunil}`}>
            No funil há {noFunil}
          </p>
        )}
      </article>
    </li>
  );
}
