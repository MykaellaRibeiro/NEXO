import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

// docs/03-FLUXO.md §5 (D26.1): moldura de vidro dos blocos do Dashboard (referência v15,
// `.g.card`). Cada bloco tem o seu carregando (altura fixa, sem pulo), o seu erro com
// "Tentar de novo" e o seu vazio.

export function Bloco({ rotulo, titulo, sub, extra, className, children }: { rotulo: string; titulo: ReactNode; sub?: ReactNode; extra?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section aria-label={rotulo} className={cn('vidro flex min-w-0 flex-col px-[22px] py-5 max-sm:px-4 max-sm:py-4', className)}>
      <div className="mb-3.5 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="text-h2 text-text">{titulo}</h2>
        {sub && <span className="text-body text-text-muted">{sub}</span>}
        {extra && <span className="flex flex-1 flex-wrap items-center justify-end gap-x-4 gap-y-1 max-sm:basis-full max-sm:justify-start">{extra}</span>}
      </div>
      {children}
    </section>
  );
}

/** Erro de leitura dentro do bloco: o texto do FLUXO (padrão "Não carregou.") e "Tentar de novo". */
export function ErroDoBloco({ tentarDeNovo, className, texto = 'Não carregou.' }: { tentarDeNovo: () => void; className?: string; texto?: string }) {
  return (
    <div role="alert" className={cn('flex flex-col items-start justify-center gap-2', className)}>
      <p className="text-body text-text-muted">{texto}</p>
      <Button type="button" size="sm" variant="secondary" onClick={tentarDeNovo}>
        Tentar de novo
      </Button>
    </div>
  );
}

/** Barra de esqueleto (carregando). */
export function Esqueleto({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn('block animate-pulse rounded-tile bg-field', className)} />;
}
