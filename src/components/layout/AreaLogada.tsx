import { lazy, Suspense, useRef } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { CarregandoRota } from '@/components/layout/CarregandoRota';
import { ErroDeCarga } from '@/components/layout/ErroDeCarga';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useAuth } from '@/hooks/useAuth';
import { fazOnboarding, podeConectarWhatsapp, podeConfigurar, veMarketing, type Papel } from '@/lib/acesso';
import { URLS_ANTIGAS } from '@/lib/urlsAntigas';

// D04d: tudo o que não é tela pública fica aqui, num chunk carregado só quando a rota
// não é pública (docs/03-FLUXO.md §1). O pacote inicial leva só as telas públicas;
// guardas, layout, lateral, Tooltip e as rotas logadas chegam depois.
const AppLayout = lazy(() => import('@/components/layout/AppLayout'));
const PaginaSolta = lazy(() => import('@/components/layout/PaginaSolta'));
const GuardaOnboarding = lazy(() => import('@/components/layout/GuardaOnboarding'));
const Onboarding = lazy(() => import('@/pages/onboarding/Onboarding'));
const PassoAtendimento = lazy(() => import('@/pages/onboarding/PassoAtendimento'));
const PassoSuaIa = lazy(() => import('@/pages/onboarding/PassoSuaIa'));
const PassoTestar = lazy(() => import('@/pages/onboarding/PassoTestar'));
const EmConstrucao = lazy(() => import('@/pages/EmConstrucao'));
const SemPermissao = lazy(() => import('@/pages/SemPermissao'));
const RotasDaConfiguracao = lazy(() => import('@/pages/configuracoes/RotasDaConfiguracao'));
const Dashboard = lazy(() => import('@/pages/Dashboard'));
const Contatos = lazy(() => import('@/pages/Contatos'));
const Equipe = lazy(() => import('@/pages/Equipe'));
const Pipeline = lazy(() => import('@/pages/Pipeline'));
const Atendimento = lazy(() => import('@/pages/Atendimento'));
const Atividades = lazy(() => import('@/pages/Atividades'));
const Marketing = lazy(() => import('@/pages/Marketing'));
const Relatorios = lazy(() => import('@/pages/Relatorios'));
const Catalogo = lazy(() => import('@/pages/Catalogo'));
const SemEmpresa = lazy(() => import('@/components/layout/SemEmpresa'));
const Avisos = lazy(() => import('@/components/layout/Avisos'));
const UrlAntiga = lazy(() => import('@/components/layout/UrlAntiga'));

function paraLogin(caminho: string) {
  return `/login?next=${encodeURIComponent(caminho)}`;
}

// Rota não autenticada → /login com ?next= (padrão global do FLUXO); depois do Sair,
// /login sem ?next.
function SoLogado() {
  const avisosMontados = useRef(false);
  const { estado, saiu, carregando, erroTenant, tenant, tentarDeNovo } = useAuth();
  const { pathname, search } = useLocation();
  if (estado === 'falha-cliente') return <ErroDeCarga tentarDeNovo={tentarDeNovo} />;
  if (estado === 'sem-sessao') return <Navigate to={saiu ? '/login' : paraLogin(pathname + search)} replace />;
  // W02, regra da main (ProtectedRoute.tsx): conta sem empresa nenhuma não abre nada,
  // nem o onboarding; sem exceção para a equipe Wolf.
  const conteudo = carregando ? <CarregandoRota /> : erroTenant ? <ErroDeCarga tentarDeNovo={tentarDeNovo} /> : !tenant ? <SemEmpresa /> : <Outlet />;
  // O toast (sonner) só existe com empresa (a tela "sem empresa" não baixa o sonner, D04b);
  // fallback próprio para não trocar a tela pelo carregando enquanto o chunk baixa. F63:
  // montado uma vez, fica montado enquanto a empresa é relida (`tentarDeNovo` depois de
  // arquivar), senão o aviso de "arquivada" se perde.
  if (tenant && !carregando) avisosMontados.current = true;
  return (
    <>
      {conteudo}
      {avisosMontados.current && (
        <Suspense fallback={null}>
          <Avisos />
        </Suspense>
      )}
    </>
  );
}

// Rota que o papel não abre: "Sem permissão". Esconder no front não é a permissão;
// quem recusa o dado é a RLS (src/lib/acesso.ts).
function SoPapel({ tela, quem, pode }: { tela: string; quem: string; pode: (p: Papel) => boolean }) {
  const { tenant } = useAuth();
  if (!tenant || !pode(tenant.role)) return <SemPermissao tela={tela} quem={quem} />;
  return <Outlet />;
}

function RotaDesconhecida() {
  const { estado, tentarDeNovo } = useAuth();
  const { pathname, search } = useLocation();
  // Sem o cliente não se sabe se há sessão: vale o texto das telas públicas.
  if (estado === 'falha-cliente') return <ErroDeCarga tentarDeNovo={tentarDeNovo} publica />;
  if (estado === 'carregando') return <CarregandoRota />;
  return <Navigate to={estado === 'com-sessao' ? '/' : paraLogin(pathname + search)} replace />;
}

const TELAS: [string, string][] = [
  ['/links', 'Links rastreáveis'],
];

export default function AreaLogada() {
  return (
    <TooltipProvider delayDuration={300}>
      <Suspense fallback={<CarregandoRota />}>
        <Routes>
          <Route element={<SoLogado />}>
            {/* docs/03-FLUXO.md §1: owner ou admin sem onboarding concluído vai para /onboarding. */}
            <Route element={<GuardaOnboarding />}>
              <Route element={<PaginaSolta />}>
                <Route element={<SoPapel tela="Onboarding" quem="Só o responsável pela conta e os administradores acessam isso." pode={fazOnboarding} />}>
                  <Route path="/onboarding" element={<Onboarding />} />
                  {/* F156: /onboarding/whatsapp (o antigo passo 1) cai no /onboarding/* e vai ao passo atual. */}
                  <Route path="/onboarding/ia" element={<PassoSuaIa />} />
                  <Route path="/onboarding/atendimento" element={<PassoAtendimento />} />
                  <Route path="/onboarding/testar" element={<PassoTestar />} />
                  <Route path="/onboarding/*" element={<Navigate to="/onboarding" replace />} />
                </Route>
              </Route>
              <Route element={<AppLayout />}>
                {/* docs/03-FLUXO.md §5 (D26.1). */}
                <Route path="/" element={<Dashboard />} />
                {/* docs/03-FLUXO.md §8 (D25.1): lista e painel do contato. */}
                <Route path="/contatos" element={<Contatos />} />
                {/* D19: todo membro vê; só owner e admin mexem (Team.tsx da origin/main). */}
                <Route path="/equipe" element={<Equipe />} />
                <Route path="/contatos/:contactId" element={<Contatos />} />
                {/* docs/03-FLUXO.md §7 (D24.1). */}
                <Route path="/pipeline" element={<Pipeline />} />
                {/* docs/03-FLUXO.md §6 (D23.1). */}
                <Route path="/atendimento" element={<Atendimento />} />
                <Route path="/atendimento/:conversationId" element={<Atendimento />} />
                {/* S2: o Quadro da v15 com o que src/pages/Activities.tsx da origin/main faz. */}
                <Route path="/atividades" element={<Atividades />} />
                {/* Marketing.tsx da origin/main: todo papel menos o Atendente (App.tsx:240-249 da main). */}
                <Route element={<SoPapel tela="Marketing" quem="O Atendente não acessa o Marketing." pode={veMarketing} />}>
                  <Route path="/marketing" element={<Marketing />} />
                </Route>
                {/* Relatorios.tsx da origin/main: todo papel; o agent vê só "Seus números" (quem tranca é a RPC). */}
                <Route path="/relatorios" element={<Relatorios />} />
                {/* URLs do front antigo: a tela nova, com os parâmetros (lib/urlsAntigas.ts). */}
                {Object.keys(URLS_ANTIGAS).map((caminho) => (
                  <Route key={caminho} path={caminho} element={<UrlAntiga />} />
                ))}
                {TELAS.map(([caminho, tela]) => (
                  <Route key={caminho} path={caminho} element={<EmConstrucao tela={tela} />} />
                ))}
                {/* D31a: owner e admin; o atendente e o visualizador veem "Sem permissão". */}
                <Route element={<SoPapel tela="Catálogo" quem="Só o responsável pela conta e os administradores acessam isso." pode={podeConfigurar} />}>
                  <Route path="/catalogo" element={<Catalogo />} />
                </Route>
                <Route element={<SoPapel tela="Configurações" quem="Só o responsável pela conta, os administradores e os atendentes acessam isso." pode={podeConectarWhatsapp} />}>
                  {/* docs/03-FLUXO.md §14 (D18.1): blocos + 3 páginas. */}
                  <Route path="/configuracoes/*" element={<RotasDaConfiguracao />} />
                </Route>
              </Route>
            </Route>
          </Route>

          <Route path="*" element={<RotaDesconhecida />} />
        </Routes>
      </Suspense>
    </TooltipProvider>
  );
}
