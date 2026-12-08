import type { ReactNode } from 'react';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';

// A gaveta do contato (abaixo de 1280 px), igual à que ficava na página do Atendimento.
// F110: baixa no primeiro clique em "Detalhes do contato".
export default function GavetaDoContato({ aberta, aoMudar, children }: { aberta: boolean; aoMudar: (aberta: boolean) => void; children: ReactNode }) {
  return (
    <Sheet open={aberta} onOpenChange={aoMudar}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-[360px] xl:hidden">
        <SheetTitle className="sr-only">Contato</SheetTitle>
        <div className="pt-8">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
