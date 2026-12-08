import submarca from '@/assets/submarca.svg?raw';
import { cn } from '@/lib/utils';

// docs/04-DESIGN.md §Logo. O SVG vem inline (fill=currentColor), então a cor é a
// do texto: --text no claro, --primary-text no escuro. A altura vem de `className`.
// O logo principal fica em LogoPrincipal.tsx: só a submarca (o carregando) vai no pacote
// inicial (D04d).
export const COR = 'text-text dark:text-primary-text';
export const SVG = 'inline-flex shrink-0 [&>svg]:h-full [&>svg]:w-auto';

export function Submarca({ className }: { className?: string }) {
  return <span className={cn(SVG, COR, className)} dangerouslySetInnerHTML={{ __html: submarca }} />;
}
