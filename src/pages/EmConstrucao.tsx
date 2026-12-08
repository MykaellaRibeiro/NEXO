import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { CabecalhoTela } from '@/components/layout/CabecalhoTela';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { useTitulo } from '@/hooks/useTitulo';
import { telasProntas } from '@/lib/acesso';

// docs/03-FLUXO.md §1: rota cuja tela ainda não existe = nome da tela + "Essa tela ainda
// está sendo construída." e atalhos para as telas prontas que o papel abre (D04d).
export default function EmConstrucao({ tela }: { tela: string }) {
  useTitulo(tela);
  const { tenant } = useAuth();
  const atalhos = tenant ? telasProntas(tenant.role) : [];
  return (
    <>
      <CabecalhoTela titulo={tela} subtitulo="Essa tela ainda está sendo construída." />
      {atalhos.length > 0 && (
        <nav aria-label="Telas prontas" className="flex flex-wrap items-center gap-2 px-1">
          <span className="text-body text-text-muted">Já dá para usar:</span>
          {atalhos.map((a) => (
            <Button key={a.para} asChild variant="secondary" size="sm">
              <Link to={a.para}>
                {a.rotulo}
                <ArrowRight aria-hidden="true" />
              </Link>
            </Button>
          ))}
        </nav>
      )}
    </>
  );
}
