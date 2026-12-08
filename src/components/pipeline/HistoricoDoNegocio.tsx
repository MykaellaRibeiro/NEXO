import { useEffect, useMemo, useState } from 'react';
import { ArrowRightLeft, CalendarCheck, FileText, History, Pencil, UserCheck, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { linhaDoHistorico, type EventoDoHistorico } from '@/lib/historico';
import { cn } from '@/lib/utils';
import { fetchHistoricoDoContato } from '@/services/api';

const ICONE: Record<EventoDoHistorico['kind'], LucideIcon> = {
  note: FileText,
  activity: CalendarCheck,
  stage_move: ArrowRightLeft,
  deal_event: Pencil,
  transfer: UserCheck,
};

// docs/03-FLUXO.md §7 (D24.2a) e igual a src/components/lead/LeadTimeline.tsx
// (origin/main): o histórico do contato do negócio, do mais recente ao mais antigo, com o
// texto montado em português (`lib/historico.ts`). Evento do sistema fica mais apagado.
export function HistoricoDoNegocio({ contactId, etapas, fuso, titulo = 'Histórico' }: { contactId: string; etapas: ReadonlyMap<string, string>; fuso: string | null; titulo?: string }) {
  const [estado, setEstado] = useState<{ carga: 'carregando' } | { carga: 'erro' } | { carga: 'pronto'; itens: EventoDoHistorico[] }>({ carga: 'carregando' });
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let vivo = true;
    setEstado({ carga: 'carregando' });
    fetchHistoricoDoContato(contactId).then((r) => {
      if (!vivo) return;
      setEstado('error' in r ? { carga: 'erro' } : { carga: 'pronto', itens: r.itens });
    });
    return () => {
      vivo = false;
    };
  }, [contactId, tentativa]);

  const linhas = useMemo(
    () => (estado.carga === 'pronto' ? estado.itens.map((e) => linhaDoHistorico(e, etapas, fuso)) : []),
    [estado, etapas, fuso],
  );

  return (
    <section aria-labelledby="historico-do-negocio" className="flex flex-col gap-3 border-t border-divisor pt-4">
      <h3 id="historico-do-negocio" className="flex items-center gap-1.5 text-label text-text-faint">
        <History className="size-3.5" aria-hidden="true" />
        {titulo}
      </h3>
      {estado.carga === 'carregando' && (
        <ul aria-busy="true" aria-label="Carregando o histórico" className="flex flex-col gap-2">
          {[0, 1, 2].map((i) => (
            <li key={i} className="h-14 animate-pulse rounded-tile bg-surface-hover" />
          ))}
        </ul>
      )}
      {estado.carga === 'erro' && (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className="text-body text-text-muted">Não carregou o histórico.</p>
          <Button variant="secondary" size="sm" onClick={() => setTentativa((n) => n + 1)}>
            Tentar de novo
          </Button>
        </div>
      )}
      {estado.carga === 'pronto' && linhas.length === 0 && <p className="text-body text-text-muted">Nada registrado ainda.</p>}
      {estado.carga === 'pronto' && linhas.length > 0 && (
        <ol className="flex flex-col gap-2">
          {linhas.map((l, i) => {
            const Icone = ICONE[l.tipo] ?? FileText;
            return (
              <li key={`${l.tipo}-${l.quando}-${i}`} className="flex items-start gap-3 rounded-tile border border-divisor bg-field p-3">
                <span
                  className={cn(
                    'flex size-7 shrink-0 items-center justify-center rounded-[8px]',
                    l.doSistema ? 'bg-surface-hover text-text-faint' : 'bg-primary-soft text-primary-text',
                  )}
                  aria-hidden="true"
                >
                  <Icone className="size-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className={cn('text-body-strong', l.doSistema ? 'text-text-muted' : 'text-text')}>{l.titulo}</p>
                  {l.detalhe && <p className="mt-0.5 whitespace-pre-wrap break-words text-small text-text-muted">{l.detalhe}</p>}
                  <p className="mt-1 text-small text-text-faint">
                    {l.quando ? `${l.quando} · ${l.quem}` : l.quem}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
