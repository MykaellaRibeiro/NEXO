import type { ReactNode } from 'react';

// docs/design/v15/onboarding3-*: cada bloco do passo numa grade de 240 px (número,
// título e ajuda) + o conteúdo, separados por uma linha.
export function SecaoDoPasso({
  numero,
  titulo,
  ajuda,
  idTitulo,
  obrigatorio,
  children,
}: {
  numero: number;
  titulo: string;
  ajuda?: string;
  idTitulo: string;
  // "*" de campo obrigatório (docs/03-FLUXO.md §4).
  obrigatorio?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={idTitulo}
      className="grid gap-x-7 gap-y-3 border-t border-divisor py-[22px] first:border-t-0 first:pt-0 md:grid-cols-[240px_minmax(0,1fr)]"
    >
      <div>
        <p className="text-small font-bold text-text-faint tabular-nums">{numero}</p>
        <h2 id={idTitulo} className="text-h2 text-text">
          {titulo}
          {obrigatorio && <span className="text-primary-text"> *</span>}
        </h2>
        {ajuda && <p className="mt-1 text-small text-text-faint">{ajuda}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
