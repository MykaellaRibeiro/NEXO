// F182 · a Verificação (Edge `health-check`), igual ao passo Verificação do onboarding da main.
// Usada por duas rotas (o passo Testar do onboarding e Configurações → Verificação), por isso num
// arquivo próprio, importado só pela peça `ListaDaVerificacao`. Mesmas regras do bloco "Front
// novo": marcador literal, corpo inteiro no try, { ok }, a empresa no pedido, log só com o código.
// Nenhum texto da Edge sai daqui: só o componente e o estado de cada item; a tela escreve as frases.
import { supabase } from '@/integrations/supabase/client';
import { codigoDoErro } from '@/services/api';

/** Os itens que a `health-check` confere (supabase/functions/health-check/index.ts), na ordem da
 *  main (StepVerification.tsx:190-200: críticos, configuração, opcionais). */
export const ITENS_DA_VERIFICACAO = [
  'anthropic_api_key',
  'nina_settings',
  'pipeline_stages',
  'whatsapp',
  'identity',
  'agent_prompt',
  'teams',
  'tag_definitions',
  'business_hours',
] as const;
export type ItemDaVerificacao = (typeof ITENS_DA_VERIFICACAO)[number];
/** ok · aviso (opcional pendente) · falta (a main pinta de vermelho). */
export type EstadoDaVerificacao = 'ok' | 'aviso' | 'falta';
export interface Verificacao {
  geral: EstadoDaVerificacao;
  itens: { item: ItemDaVerificacao; estado: EstadoDaVerificacao }[];
}

const ESTADO: Record<string, EstadoDaVerificacao> = { ok: 'ok', warning: 'aviso', error: 'falta' };

/** O status HTTP de uma Edge que respondeu fora de 2xx (o supabase-js guarda a resposta em `context`). */
const statusDaEdge = (error: unknown): number | null => {
  const context = (error as { context?: unknown } | null)?.context;
  return context instanceof Response ? context.status : null;
};

/** Front novo · envelope de StepVerification.tsx:84 da origin/main (`functions.invoke('health-check')`,
 *  inline no componente, sem corpo). Aqui com `{ tenant_id }` da empresa aberta: a Edge aceita e
 *  confere se quem chama é membro (supabase/functions/_shared/auth.ts, `resolveTenantContext`); sem
 *  ela, quem tem mais de uma empresa leva `tenant_id_required`. Devolve só o estado de cada item
 *  conhecido (nunca a `message` da Edge); item desconhecido fica de fora. 401/403 → `forbidden`.
 *  Nunca lança. */
export async function lerVerificacao(tenantId: string): Promise<{ ok: true; verificacao: Verificacao } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { data, error } = await supabase.functions.invoke<{ status?: unknown; results?: unknown }>('health-check', { body: { tenant_id: tenantId } });
    if (error) {
      const status = statusDaEdge(error);
      console.error('[API] lerVerificacao falhou:', { code: status });
      return { ok: false, error: status === 401 || status === 403 ? 'forbidden' : 'unknown' };
    }
    const geral = ESTADO[String(data?.status)];
    if (!geral || !Array.isArray(data?.results)) {
      console.error('[API] lerVerificacao: resposta sem o formato da health-check');
      return { ok: false, error: 'unknown' };
    }
    const porItem = new Map<string, EstadoDaVerificacao>();
    for (const r of data.results as { component?: unknown; status?: unknown }[]) {
      const estado = ESTADO[String(r?.status)];
      if (typeof r?.component === 'string' && estado) porItem.set(r.component, estado);
    }
    const itens = ITENS_DA_VERIFICACAO.filter((i) => porItem.has(i)).map((item) => ({ item, estado: porItem.get(item)! }));
    return { ok: true, verificacao: { geral, itens } };
  } catch (e) {
    console.error('[API] lerVerificacao falhou:', { code: codigoDoErro(e) ?? 'lançou' });
    return { ok: false, error: 'unknown' };
  }
}
