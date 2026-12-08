import { Submarca } from '@/components/marca/Marca';

// docs/04-DESIGN.md §Logo: chunk da rota ainda não baixado = submarca, sem spinner.
// docs/03-FLUXO.md §1: "Carregando" só para tecnologia assistiva.
export function CarregandoRota() {
  return (
    <div role="status" className="flex min-h-[100dvh] flex-1 items-center justify-center" aria-busy="true">
      <span aria-hidden="true">
        <Submarca className="h-8 opacity-40" />
      </span>
      <span className="sr-only">Carregando</span>
    </div>
  );
}
