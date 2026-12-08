import { WifiOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useConexao } from '@/hooks/useConexao';

// docs/04-DESIGN.md §8, faixa de aviso: 36 px, fundo *-soft, ícone 14 px + text-small.
export function BarraSemConexao() {
  const { semConexao, tentarAgora } = useConexao();
  if (!semConexao) return null;
  return (
    <div role="status" className="flex h-row items-center gap-2 bg-warning-soft px-4 text-small text-text">
      <WifiOff className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
      <span className="flex-1">Sem conexão com o Nexo. Tentando de novo…</span>
      <Button variant="ghost" size="sm" onClick={tentarAgora}>
        Tentar agora
      </Button>
    </div>
  );
}
