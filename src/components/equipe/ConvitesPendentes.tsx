import { Copy, MailPlus, RotateCw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { dataCurta, ROTULO_DO_PAPEL } from '@/lib/equipe';
import { cn } from '@/lib/utils';
import type { ConviteDaEquipe } from '@/services/frente/equipe';
import type { Carga } from '@/hooks/useEquipe';

const BOTAO = 'flex size-[30px] shrink-0 items-center justify-center rounded-control text-text-muted transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text disabled:pointer-events-none disabled:opacity-50 [@media(pointer:coarse)]:size-touch';

// docs/03-FLUXO.md §13 (D19) · "Convites pendentes" (referência v15, à direita da meta),
// só para owner e admin (Team.tsx:148 da origin/main). Por linha: o e-mail, o papel e
// "expira em dd/mm" (fuso da empresa), como foi ("e-mail enviado" · "só link"),
// "Copiar link" só no convite que não foi por e-mail (o link do e-mail só vale a partir
// dele, Team.tsx:242-244), "Reenviar" e "Cancelar". O token nunca aparece na tela.
export function ConvitesPendentes({
  carga,
  diaDe,
  ocupado,
  aoCopiar,
  aoReenviar,
  aoCancelar,
  tentarDeNovo,
}: {
  carga: Carga<ConviteDaEquipe[]>;
  diaDe: (iso: string) => string | null;
  /** Id do convite com ação em andamento. */
  ocupado: string | null;
  aoCopiar: (c: ConviteDaEquipe) => void;
  aoReenviar: (c: ConviteDaEquipe) => void;
  aoCancelar: (c: ConviteDaEquipe) => void;
  tentarDeNovo: () => void;
}) {
  const n = carga.st === 'pronto' ? carga.valor.length : 0;
  return (
    <section aria-label="Convites pendentes" className="flex min-w-0 flex-col gap-2.5 rounded-panel border border-border bg-surface p-4 shadow-card">
      <div className="flex items-center gap-2">
        <h2 className="flex-1 text-body-strong text-text">Convites pendentes</h2>
        {n > 0 && <span className="rounded-full bg-primary-soft px-2 text-[11.5px] font-bold tabular-nums text-primary-text">{n}</span>}
      </div>
      {/* F114: a área da lista tem a altura de dois convites (56 px cada; 64 com toque) desde o
          primeiro quadro, lendo, vazia, com erro ou cheia; com mais de dois, rola por dentro. A
          contagem só chega com a leitura: assim a tela não cresce quando os convites chegam. */}
      <div className="h-[120px] overflow-y-auto overscroll-contain [@media(pointer:coarse)]:h-[136px]">
      {carga.st === 'carregando' ? (
        <div aria-busy="true" aria-label="Carregando convites" className="flex flex-col gap-2">
          {[0, 1].map((i) => (
            <div key={i} className="h-14 animate-pulse rounded-tile bg-field [@media(pointer:coarse)]:h-16" />
          ))}
        </div>
      ) : carga.st === 'erro' ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p className="flex-1 text-small text-text-muted">Não carregou os convites.</p>
          <Button type="button" size="sm" variant="secondary" onClick={tentarDeNovo}>
            Tentar de novo
          </Button>
        </div>
      ) : n === 0 ? (
        <p className="text-small text-text-muted">Nenhum convite esperando resposta.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {carga.valor.map((c) => {
            const dia = diaDe(c.expiraEm);
            return (
              <li key={c.id} className="flex items-center gap-2.5 rounded-tile bg-field p-2.5">
                <span aria-hidden="true" className="flex size-[34px] shrink-0 items-center justify-center rounded-full border-[1.5px] border-dashed border-border-strong text-text-faint">
                  <MailPlus className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body-strong text-text">{c.email}</p>
                  <p className="truncate text-small text-text-muted">
                    {ROTULO_DO_PAPEL[c.papel]}
                    {dia && ` · expira em ${dataCurta(dia).slice(0, 5)}`}
                    {c.envio && ` · ${c.envio === 'email' ? 'e-mail enviado' : 'só link'}`}
                  </p>
                </div>
                {c.envio !== 'email' && (
                  <button type="button" aria-label={`Copiar link do convite de ${c.email}`} disabled={ocupado === c.id} onClick={() => aoCopiar(c)} className={BOTAO}>
                    <Copy className="size-4" aria-hidden="true" />
                  </button>
                )}
                <button type="button" aria-label={`Reenviar convite para ${c.email}`} aria-busy={ocupado === c.id || undefined} disabled={ocupado === c.id} onClick={() => aoReenviar(c)} className={BOTAO}>
                  <RotateCw className={cn('size-4', ocupado === c.id && 'animate-spin')} aria-hidden="true" />
                </button>
                <button type="button" aria-label={`Cancelar convite de ${c.email}`} disabled={ocupado === c.id} onClick={() => aoCancelar(c)} className={cn(BOTAO, 'text-danger hover:bg-danger-soft hover:text-danger')}>
                  <X className="size-4" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      </div>
    </section>
  );
}
