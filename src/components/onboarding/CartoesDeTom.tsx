import { Check } from 'lucide-react';
import type { Tom } from '@/lib/casarPlaybook';
import { cn } from '@/lib/utils';

// docs/03-FLUXO.md §4, Passo 2 · "Tom de voz": três cartões, cada um com um exemplo.
const TONS: { valor: Tom; rotulo: string; exemplo: string }[] = [
  { valor: 'formal', rotulo: 'Formal', exemplo: '“Bom dia! Como posso ajudar?”' },
  { valor: 'consultivo', rotulo: 'Consultivo', exemplo: '“Oi! Me conta o que você procura?”' },
  { valor: 'descontraido', rotulo: 'Descontraído', exemplo: '“Opa, tudo certo? Bora achar o seu?”' },
];

export function CartoesDeTom({ valor, aoEscolher, idTitulo }: { valor: Tom; aoEscolher: (tom: Tom) => void; idTitulo: string }) {
  return (
    <div role="radiogroup" aria-labelledby={idTitulo} className="flex flex-wrap gap-2.5">
      {TONS.map((t) => {
        const ativo = t.valor === valor;
        return (
          <button
            key={t.valor}
            type="button"
            role="radio"
            aria-checked={ativo}
            onClick={() => aoEscolher(t.valor)}
            className={cn(
              'flex min-w-[180px] flex-1 flex-col gap-1.5 rounded-tile border-[1.5px] p-3.5 text-left transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text',
              ativo ? 'border-primary bg-primary-soft' : 'border-border-strong bg-field hover:bg-surface-hover',
            )}
          >
            <span className="flex items-center gap-1.5 text-body-strong font-bold text-text">
              {t.rotulo}
              {ativo && <Check className="size-4 text-primary-text" aria-hidden="true" />}
            </span>
            <span className="text-small italic text-text-muted">{t.exemplo}</span>
          </button>
        );
      })}
    </div>
  );
}
