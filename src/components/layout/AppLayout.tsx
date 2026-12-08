import { Suspense, useState } from 'react';
import { Outlet } from 'react-router-dom';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { CarregandoRota } from './CarregandoRota';
import { FundoDeLuz } from './FundoDeLuz';
import { GavetaContext } from './gaveta';
import { Lateral } from './Lateral';
import { ProvedorNaoSalvo } from '@/hooks/useNaoSalvo';
import { useSino } from '@/hooks/useSino';

// docs/04-DESIGN.md §4: fundo de luz atrás de tudo, lateral de vidro solta a 16 px da
// borda e cada tela com o próprio cabeçalho. Abaixo de 768 px a lateral vira gaveta.
// F151: o "não salvo" fica por fora, para o sino (useSino) perguntar antes de trocar de empresa.
export default function AppLayout() {
  return (
    <ProvedorNaoSalvo>
      <CorpoDoLayout />
    </ProvedorNaoSalvo>
  );
}

function CorpoDoLayout() {
  const [recolhida, setRecolhida] = useState(false);
  const [gaveta, setGaveta] = useState(false);
  // F105: uma leitura do sino só, para a lateral e a gaveta.
  const sino = useSino();

  return (
    <GavetaContext.Provider value={() => setGaveta(true)}>
      <FundoDeLuz />
      <div className="flex min-h-[100dvh] gap-pagina p-pagina">
        <aside
          className={cn(
            'vidro sticky top-pagina hidden h-[calc(100dvh-2*var(--page-gap))] shrink-0 md:block',
            recolhida ? 'w-sidebar-collapsed' : 'w-sidebar',
          )}
        >
          <Lateral recolhida={recolhida} alternarRecolhida={() => setRecolhida((r) => !r)} sino={sino} />
        </aside>
        <Sheet open={gaveta} onOpenChange={setGaveta}>
          <SheetContent side="left" className="w-sidebar border-r p-0 md:hidden">
            <SheetTitle className="sr-only">Navegação</SheetTitle>
            <Lateral recolhida={false} aoNavegar={() => setGaveta(false)} sino={sino} />
          </SheetContent>
        </Sheet>
        <main className="flex min-w-0 flex-1 flex-col gap-4">
          <Suspense fallback={<CarregandoRota />}>
            <Outlet />
          </Suspense>
        </main>
      </div>
    </GavetaContext.Provider>
  );
}
