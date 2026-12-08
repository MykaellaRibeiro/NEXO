import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { CabecalhoTela } from '@/components/layout/CabecalhoTela';
import { Button } from '@/components/ui/button';
import { useTitulo } from '@/hooks/useTitulo';

// docs/03-FLUXO.md §1, padrão global "Sem permissão": rota que o papel não abre. `quem`
// diz quem acessa (D24.2a): Configurações, o responsável pela conta e os administradores;
// Onboarding, só o responsável. Só a tela: quem nega o dado é a RLS.
export default function SemPermissao({ tela, quem }: { tela: string; quem: string }) {
  useTitulo(tela);
  return (
    <>
      <CabecalhoTela titulo={tela} />
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <Lock className="size-6 text-text-faint" aria-hidden="true" />
        <p className="text-body text-text-muted">{quem}</p>
        <Button asChild variant="secondary" size="sm">
          <Link to="/">Voltar ao início</Link>
        </Button>
      </div>
    </>
  );
}
