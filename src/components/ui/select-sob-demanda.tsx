import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Select, SelectContent, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';

// F127 · Select do Radix montado só no primeiro uso. Fechado, o Select do Radix monta os itens
// escondidos (a coleção) e roda de novo a cada commit da tela; numa lista de cartões com três
// seletores cada, era o grosso da carga da Equipe. Até o primeiro uso, um botão igual ao gatilho
// (as mesmas classes do `SelectTrigger`, o mesmo texto que o `SelectValue` mostraria, `role`
// combobox e `aria-expanded`); no primeiro clique (mouse: ao apertar; toque: ao soltar, como o
// Radix) ou tecla de abrir (Enter, Espaço, setas), o Select de verdade monta já aberto e fica.
const CLASSES_DO_GATILHO =
  'flex h-control w-full items-center justify-between rounded-control border border-border-strong bg-surface px-2.5 text-body text-text transition-colors duration-150 ease-out data-[placeholder]:text-text-faint focus:outline-none focus-visible:border-primary-text focus-visible:ring-2 focus-visible:ring-primary-text focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:cursor-not-allowed disabled:opacity-50 [@media(pointer:coarse)]:h-touch [&>span]:line-clamp-1';
const TECLAS_DE_ABRIR = new Set([' ', 'Enter', 'ArrowDown', 'ArrowUp']);

export function SelectSobDemanda({
  value,
  onValueChange,
  disabled,
  rotulo,
  'aria-label': ariaLabel,
  'aria-busy': ariaBusy,
  className,
  icone,
  children,
}: {
  value: string;
  onValueChange: (v: string) => void;
  disabled?: boolean;
  /** O texto do item escolhido (o que o `SelectValue` mostraria). */
  rotulo: string;
  'aria-label': string;
  'aria-busy'?: boolean;
  className?: string;
  /** Antes do texto, dentro do gatilho (como os filtros do Pipeline). */
  icone?: ReactNode;
  /** Os `SelectItem`. */
  children: ReactNode;
}) {
  const [ativo, setAtivo] = useState(false);
  if (!ativo)
    return (
      <button
        type="button"
        role="combobox"
        aria-expanded={false}
        aria-autocomplete="none"
        // O Radix põe `dir` no gatilho (muda o `unicode-bidi` e o desenho do texto em subpixel).
        dir="ltr"
        aria-label={ariaLabel}
        aria-busy={ariaBusy}
        disabled={disabled}
        data-state="closed"
        className={cn(CLASSES_DO_GATILHO, className)}
        onPointerDown={(e) => {
          if (e.pointerType !== 'mouse' || e.button !== 0 || e.ctrlKey) return;
          e.preventDefault();
          setAtivo(true);
        }}
        onClick={() => setAtivo(true)}
        onKeyDown={(e) => {
          if (!TECLAS_DE_ABRIR.has(e.key)) return;
          e.preventDefault();
          setAtivo(true);
        }}
      >
        {icone}
        <span style={{ pointerEvents: 'none' }}>{rotulo}</span>
        <ChevronDown className="h-4 w-4 opacity-50" aria-hidden="true" />
      </button>
    );
  return (
    <Select value={value} onValueChange={onValueChange} disabled={disabled} defaultOpen>
      <SelectTrigger aria-label={ariaLabel} aria-busy={ariaBusy} className={className}>
        {icone}
        <SelectValue>{rotulo}</SelectValue>
      </SelectTrigger>
      <SelectContent>{children}</SelectContent>
    </Select>
  );
}
