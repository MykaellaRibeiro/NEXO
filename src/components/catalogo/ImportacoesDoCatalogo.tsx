import { lazy, Suspense, useState, type ReactNode } from 'react';
import { ChevronRight, FileText, Globe, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

// D31c · "Importar do site" e "Importar com IA" no Catálogo. As duas telas são pedaços à parte,
// baixados só quando a pessoa abre (pedido de 14/11): a rota /catalogo leva só estes dois
// cartões. Aberta, fica aberta (a leitura do site em andamento não some por um clique); trocar
// de empresa fecha as duas, porque a página remonta por empresa.
const ImportarDoSite = lazy(() => import('./ImportarDoSite'));
const ImportarComIa = lazy(() => import('./ImportarComIa'));

export function ImportacoesDoCatalogo({ empresa, fuso, aoSalvar }: { empresa: string; fuso: string | null; aoSalvar: () => void }) {
  const [site, setSite] = useState(false);
  const [ia, setIa] = useState(false);
  return (
    <section aria-labelledby="cat-importar" className="flex flex-col gap-3">
      <h2 id="cat-importar" className="px-1 text-body text-text-muted">
        <span className="mr-2 text-h2 text-text">Importar produtos</span>
        do site da loja ou de um PDF
      </h2>
      <div className="grid gap-3.5 md:grid-cols-2">
        <Cartao
          id="cat-site"
          Icone={Globe}
          titulo="Importar do site"
          frase="Lê os produtos do site, você revisa e salva no catálogo."
          aberto={site}
          abrir={() => setSite(true)}
        >
          <ImportarDoSite empresa={empresa} aoSalvar={aoSalvar} />
        </Cartao>
        <Cartao
          id="cat-ia"
          Icone={FileText}
          titulo="Importar com IA"
          frase="Um PDF vira a planilha modelo para conferir. Nada é gravado."
          aberto={ia}
          abrir={() => setIa(true)}
        >
          <ImportarComIa empresa={empresa} fuso={fuso} />
        </Cartao>
      </div>
    </section>
  );
}

function Cartao({
  id,
  Icone,
  titulo,
  frase,
  aberto,
  abrir,
  children,
}: {
  id: string;
  Icone: LucideIcon;
  titulo: string;
  frase: string;
  aberto: boolean;
  abrir: () => void;
  children: ReactNode;
}) {
  const cabecalho = (
    <>
      <span className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-[13px] bg-primary-soft text-primary-text">
        <Icone className="size-[18px]" aria-hidden="true" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
        <span id={`${id}-titulo`} className="text-h2 text-text">
          {titulo}
        </span>
        <span className="text-small text-text-muted">{frase}</span>
      </span>
    </>
  );
  if (!aberto)
    return (
      <div className="vidro flex">
        <button
          type="button"
          aria-expanded={false}
          aria-controls={`${id}-corpo`}
          onClick={abrir}
          className="group flex flex-1 items-center gap-3 rounded-[inherit] p-4 transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(hover:none)]:hover:bg-transparent"
        >
          {cabecalho}
          <ChevronRight className="size-4 shrink-0 text-text-faint transition-transform duration-150 ease-out group-hover:translate-x-0.5" aria-hidden="true" />
        </button>
      </div>
    );
  return (
    <section aria-labelledby={`${id}-titulo`} className={cn('vidro flex flex-col gap-4 p-5 max-md:p-4 md:col-span-2')}>
      <header className="flex items-center gap-3">{cabecalho}</header>
      <div id={`${id}-corpo`} className="border-t border-divisor pt-4">
        <Suspense
          fallback={
            <div className="flex flex-col gap-3" aria-busy="true">
              <span className="h-4 w-3/4 max-w-[520px] animate-pulse rounded-sm bg-surface-hover" />
              <span className="h-10 w-full animate-pulse rounded-control bg-surface-hover" />
            </div>
          }
        >
          {children}
        </Suspense>
      </div>
    </section>
  );
}
