// F156 · funções da rota do onboarding (/onboarding/*) que o front escreve ficam aqui, importadas
// só por ela (regra da tech lead, PLANO-FRONT F95/F109). Mesmas regras do bloco "Front novo":
// marcador literal acima de cada export, corpo inteiro no try, { ok }, filtro de tenant, log só
// com o código. Os ajudantes comuns (codigoDoErro, erroSimples) ficam no api.ts.
import { supabase } from '@/integrations/supabase/client';
import { codigoDoErro, erroSimples, type ErroSimples } from '@/services/api';

// --- Front novo · ONBOARDING ---

/** Front novo · igual a src/App.tsx:99 da origin/main (`handleCloseOnboarding`): conclui o
 *  onboarding da empresa `tenantId` pela `complete_onboarding`, que grava só
 *  `tenants.onboarding_completed_at` (idempotente, owner e admin; 05-BACKEND §4) e NÃO exige
 *  o WhatsApp: a Wolf conclui, o WhatsApp é do cliente. Não liga a IA (isso é a `activate_agent`,
 *  em Configurações → WhatsApp). Devolve a data gravada. Nunca lança. */
export async function concluirOnboarding(tenantId: string): Promise<{ ok: true; concluidoEm: string } | { ok: false; error: ErroSimples }> {
  try {
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { data, error } = await supabase.rpc('complete_onboarding', { p_tenant_id: tenantId });
    if (error) {
      console.error('[API] concluirOnboarding falhou:', { code: codigoDoErro(error) });
      return { ok: false, error: erroSimples(error) };
    }
    if (typeof data !== 'string' || !data) {
      console.error('[API] concluirOnboarding: sem a data');
      return { ok: false, error: 'unknown' };
    }
    return { ok: true, concluidoEm: data };
  } catch (e) {
    console.error('[API] concluirOnboarding falhou:', { code: codigoDoErro(e) ?? 'lançou' });
    return { ok: false, error: 'unknown' };
  }
}
