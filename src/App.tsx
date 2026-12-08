import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useParams } from 'react-router-dom';
import { BarraSemConexao } from '@/components/layout/BarraSemConexao';
import { CarregandoRota } from '@/components/layout/CarregandoRota';
import { ErroDeCarga } from '@/components/layout/ErroDeCarga';
import { AuthProvider, useAuth } from '@/hooks/useAuth';
import { ConexaoProvider } from '@/hooks/useConexao';
import { guardarErroDoLink } from '@/lib/linkDoConvite';

// docs/03-FLUXO.md §1. Cada tela é um chunk próprio (R-53). O pacote inicial leva só
// as telas públicas; a área logada (guardas, layout, lateral, Tooltip, rotas) é um
// chunk só, carregado quando a rota não é pública (D04d, `AreaLogada`).
const Entrar = lazy(() => import('@/pages/Entrar'));
const EsqueciSenha = lazy(() => import('@/pages/EsqueciSenha'));
const RedefinirSenha = lazy(() => import('@/pages/RedefinirSenha'));
const Convite = lazy(() => import('@/pages/Convite'));
const RelatorioCompartilhado = lazy(() => import('@/pages/RelatorioCompartilhado'));

// D04c: o `#error_code` do link do convite (vencido ou já usado) é lido aqui, no
// carregamento do módulo, antes de o cliente (sob demanda) limpar a URL
// (igual a src/pages/AcceptInvite.tsx:29-30 da origin/main).
guardarErroDoLink(typeof window !== 'undefined' ? window.location.hash : '');
const AreaLogada = lazy(() => import('@/components/layout/AreaLogada'));

// Entrar e Esqueci a senha: o formulário só com "sem sessão". Enquanto a
// sessão salva é lida, o fallback da rota (submarca), nunca o formulário.
function SoDeslogado() {
  const { estado, tentarDeNovo } = useAuth();
  if (estado === 'falha-cliente') return <ErroDeCarga tentarDeNovo={tentarDeNovo} publica />;
  if (estado === 'carregando') return <CarregandoRota />;
  if (estado === 'com-sessao') return <Navigate to="/" replace />;
  return <Outlet />;
}

// Confirme email e Redefinir senha abrem com ou sem sessão; sem o cliente, erro de carga.
function ComCliente() {
  const { estado, tentarDeNovo } = useAuth();
  if (estado === 'falha-cliente') return <ErroDeCarga tentarDeNovo={tentarDeNovo} publica />;
  return <Outlet />;
}

// Link antigo do convite (main, App.tsx:132): vai para /convite/:token.
function ConviteLegado() {
  const { token } = useParams<{ token: string }>();
  return <Navigate to={token ? `/convite/${encodeURIComponent(token)}` : '/'} replace />;
}

function AppDoNexo() {
  return (
    <ConexaoProvider>
      <AuthProvider>
        <BrowserRouter>
          <BarraSemConexao />
          <Suspense fallback={<CarregandoRota />}>
            <Routes>
              <Route element={<SoDeslogado />}>
                <Route path="/login" element={<Entrar />} />
                <Route path="/esqueci-senha" element={<EsqueciSenha />} />
              </Route>
              {/* W02: cadastro só por convite (conta nova entra pelo link do convite, D04c). */}
              <Route path="/cadastro" element={<Navigate to="/login" replace />} />
              {/* URL do login do front antigo (lib/urlsAntigas.ts). */}
              <Route path="/auth" element={<Navigate to="/login" replace />} />
              <Route element={<ComCliente />}>
                {/* Fora do SoDeslogado: o link do email chega com a sessão de recuperação. */}
                <Route path="/redefinir-senha" element={<RedefinirSenha />} />
                {/* D04c: público, com ou sem sessão; o link do e-mail chega com a sessão do convite. */}
                <Route path="/convite/:token" element={<Convite />} />
              </Route>
              <Route path="/invite/:token" element={<ConviteLegado />} />
              {/* Todo o resto (área logada e rota desconhecida). */}
              <Route path="*" element={<AreaLogada />} />
            </Routes>
          </Suspense>
        </BrowserRouter>
      </AuthProvider>
    </ConexaoProvider>
  );
}

// e83: fora de todos os provedores, para quem está logado também ler só o retrato público.
export default function App() {
  if (!window.location.pathname.startsWith('/r/')) return <AppDoNexo />;
  return (
    <BrowserRouter>
      <Suspense fallback={<CarregandoRota />}>
        <Routes>
          <Route path="/r/:token" element={<RelatorioCompartilhado />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
