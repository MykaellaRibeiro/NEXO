import { CircleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';

// docs/03-FLUXO.md, padrão global de erro de carregamento; layout do "erro de
// bloco" (docs/04-DESIGN.md §8): ícone circle-alert --danger + secondary sm.
// `publica`: telas públicas (não há conta a carregar); sem ela, área logada.
export function ErroDeCarga({ tentarDeNovo, publica = false }: { tentarDeNovo: () => void; publica?: boolean }) {
  return (
    <div role="alert" className="flex min-h-[100dvh] flex-col items-center justify-center gap-3 p-6 text-center">
      <CircleAlert className="size-6 text-danger" aria-hidden="true" />
      <p className="text-body text-text-muted">
        {publica ? 'Não foi possível carregar a página. Confira a conexão e tente de novo.' : 'Não foi possível carregar sua conta.'}
      </p>
      <Button variant="secondary" size="sm" onClick={tentarDeNovo}>
        Tentar de novo
      </Button>
    </div>
  );
}
