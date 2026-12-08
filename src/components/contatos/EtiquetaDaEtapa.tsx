import { cn } from '@/lib/utils';

// Etiqueta da etapa (referência v15 `.tg`): Ganho em verde, Perdido em vermelho, as
// abertas em roxo; sem negócio, neutra. Ganho e Perdido pelo `kind`, nunca pelo título.
const TOM = {
  open: 'bg-primary-soft text-primary-text',
  won: 'bg-success-soft text-success',
  lost: 'bg-danger-soft text-danger',
  nenhum: 'bg-field text-text-muted',
} as const;

export function EtiquetaDaEtapa({ nome, tipo }: { nome: string | null; tipo: 'open' | 'won' | 'lost' | null }) {
  return (
    <span className={cn('inline-flex h-[22px] max-w-full items-center gap-[5px] whitespace-nowrap rounded-full px-2 text-[11.5px] font-bold', TOM[nome ? (tipo ?? 'open') : 'nenhum'])}>
      <i aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      <span className="truncate">{nome ?? 'Sem negócio'}</span>
    </span>
  );
}
