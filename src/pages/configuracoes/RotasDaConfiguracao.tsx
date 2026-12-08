import { lazy } from 'react';
import { Navigate, Route, Routes, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { podeConfigurar } from '@/lib/acesso';
import { destinoDaSecao } from '@/lib/secaoAntiga';

// docs/03-FLUXO.md §14 (D18.1): tela de blocos + 3 páginas; aba antiga → blocos. As
// rotas ficam aqui, num chunk só, para o pacote inicial (App.tsx) ganhar uma entrada
// em vez de quatro. Cada página continua no próprio chunk.
const Configuracoes = lazy(() => import('./Configuracoes'));
const ConfigSuaIa = lazy(() => import('./ConfigSuaIa'));
const ConfigAtendimento = lazy(() => import('./ConfigAtendimento'));
const ConfigVendasEConta = lazy(() => import('./ConfigVendasEConta'));
const ConfigWhatsapp = lazy(() => import('./ConfigWhatsapp'));
const ConfigVerificacao = lazy(() => import('./ConfigVerificacao'));
const ConfigFunil = lazy(() => import('./ConfigFunil'));

// D18.3a: o atendente vê só o WhatsApp (AT-1 da main); qualquer outra página de
// Configurações leva a ele. `?secao=whatsapp` (URL antiga /settings?secao=whatsapp) abre a
// página do WhatsApp. A tranca de cada escrita é o banco e a Edge.
export default function RotasDaConfiguracao() {
  const { tenant } = useAuth();
  const [params] = useSearchParams();
  const soWhatsapp = !!tenant && !podeConfigurar(tenant.role);
  const paraWhatsapp = <Navigate to="/configuracoes/whatsapp" replace />;
  // F143: `?secao=` das URLs antigas vai direto ao lugar da seção (aba, página ou seção da Conta).
  const destino = destinoDaSecao(params.get('secao'));
  return (
    <Routes>
      <Route index element={soWhatsapp ? paraWhatsapp : destino ? <Navigate to={destino} replace /> : <Configuracoes />} />
      <Route path="whatsapp" element={<ConfigWhatsapp />} />
      {/* F143: uma aba por item do hub, cada uma com a URL dela; a URL sem aba abre a primeira. */}
      <Route path="ia" element={soWhatsapp ? paraWhatsapp : <Navigate to="/configuracoes/ia/identidade" replace />} />
      <Route path="ia/:aba" element={soWhatsapp ? paraWhatsapp : <ConfigSuaIa />} />
      <Route path="atendimento" element={soWhatsapp ? paraWhatsapp : <Navigate to="/configuracoes/atendimento/perguntas" replace />} />
      <Route path="atendimento/:aba" element={soWhatsapp ? paraWhatsapp : <ConfigAtendimento />} />
      <Route path="conta" element={soWhatsapp ? paraWhatsapp : <ConfigVendasEConta />} />
      {/* A aba Conhecimento saiu: link antigo cai em Como ela vende. */}
      <Route path="conhecimento" element={soWhatsapp ? paraWhatsapp : <Navigate to="/configuracoes/ia/como-vende" replace />} />
      {/* F182: a Verificação (health-check), só owner e admin. */}
      <Route path="verificacao" element={soWhatsapp ? paraWhatsapp : <ConfigVerificacao />} />
      <Route path="funil" element={soWhatsapp ? paraWhatsapp : <ConfigFunil />} />
      <Route path="*" element={<Navigate to={soWhatsapp ? '/configuracoes/whatsapp' : '/configuracoes'} replace />} />
    </Routes>
  );
}
