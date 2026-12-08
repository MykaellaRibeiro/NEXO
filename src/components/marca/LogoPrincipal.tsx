import logoPrincipal from '@/assets/logo-principal.svg?raw';
import { cn } from '@/lib/utils';
import { COR, SVG } from './Marca';

// docs/04-DESIGN.md §Logo. Módulo próprio (D04d): o logo principal não entra no pacote
// inicial, só a submarca do carregando.
export function LogoPrincipal({ className }: { className?: string }) {
  return <span className={cn(SVG, COR, className)} dangerouslySetInnerHTML={{ __html: logoPrincipal }} />;
}
