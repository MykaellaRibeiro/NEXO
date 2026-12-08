import { ArrowLeft, X } from 'lucide-react';

// O carregando do painel do contato (D25.1b): o painel o usa enquanto lê o contato, e a
// página o mostra enquanto o chunk do painel baixa. Mesmo desenho nos dois: sem pulo.

/** "Voltar" (celular) e "Fechar" (desktop) do topo do painel. */
export function TopoDoPainel({ aoFechar }: { aoFechar: () => void }) {
  return (
    <div className="flex items-start justify-between gap-2">
      <button type="button" onClick={aoFechar} className="flex items-center gap-1.5 self-start rounded-control text-body font-bold text-primary-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text md:hidden [@media(pointer:coarse)]:min-h-touch">
        <ArrowLeft className="size-4" aria-hidden="true" />
        Voltar
      </button>
      <button type="button" aria-label="Fechar" onClick={aoFechar} className="ml-auto flex size-[30px] items-center justify-center rounded-control text-text-muted hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:hidden">
        <X className="size-[15px]" aria-hidden="true" />
      </button>
    </div>
  );
}

export function EsqueletoDoPainel({ aoFechar }: { aoFechar: () => void }) {
  return (
    <div className="flex flex-col gap-3.5">
      <TopoDoPainel aoFechar={aoFechar} />
      <div aria-busy="true" className="flex flex-col gap-3">
        <span className="flex items-center gap-3">
          <span className="size-12 animate-pulse rounded-full bg-field" />
          <span className="h-10 flex-1 animate-pulse rounded-tile bg-field" />
        </span>
        <span className="h-40 animate-pulse rounded-tile bg-field" />
      </div>
    </div>
  );
}
