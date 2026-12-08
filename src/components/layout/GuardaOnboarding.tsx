import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { CarregandoRota } from './CarregandoRota';
import { ErroDeCarga } from './ErroDeCarga';
import { useAuth } from '@/hooks/useAuth';
import { fazOnboarding } from '@/lib/acesso';
import { OnboardingProvider, useOnboarding } from '@/hooks/useOnboarding';

const ehOnboarding = (caminho: string) => caminho === '/onboarding' || caminho.startsWith('/onboarding/');

// docs/03-FLUXO.md §1: owner ou admin (como a main, F156) com `onboarding_completed_at` vazio
// vai sempre para /onboarding, de qualquer rota; com a data preenchida, /onboarding leva para /.
// Atendente e visualizador não passam por aqui (veem o Dashboard; /onboarding dá "Sem permissão").
// Esconder no front não é a permissão: quem recusa o dado é a RLS.
export default function GuardaOnboarding() {
  const { tenant } = useAuth();
  if (!tenant || !fazOnboarding(tenant.role)) return <Outlet />;
  return (
    <OnboardingProvider tenantId={tenant.tenantId}>
      <Redirecionamento />
    </OnboardingProvider>
  );
}

function Redirecionamento() {
  const { carregando, erro, concluidoEm, tentarDeNovo } = useOnboarding();
  const { pathname } = useLocation();
  if (carregando) return <CarregandoRota />;
  if (erro) return <ErroDeCarga tentarDeNovo={tentarDeNovo} />;
  if (!concluidoEm && !ehOnboarding(pathname)) return <Navigate to="/onboarding" replace />;
  if (concluidoEm && ehOnboarding(pathname)) return <Navigate to="/" replace />;
  return <Outlet />;
}
