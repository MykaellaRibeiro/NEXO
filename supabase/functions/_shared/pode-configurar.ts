// H06c · trava das Edges de IA da configuracao (extract-playbook, generate-prompt).
// TEMPORARIO junto com `pode_configurar` (H06b): sai quando a Wolf assumir a
// configuracao (P01), no maximo na D40.
//
// Antes, as duas so validavam o JWT: qualquer usuario logado gastava credito de IA
// em nome de qualquer empresa. Agora exigem `tenant_id` no corpo e
// `pode_configurar(tenant_id, usuario do JWT)` — owner/admin, ou agent com
// can_setup, DO MESMO tenant. Recusa ANTES de qualquer leitura e antes da IA.
// A RPC roda com o JWT de quem chamou (nada de service_role aqui).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Trava = { ok: true } | { ok: false; status: 400 | 403; error: 'tenant_id_required' | 'forbidden' };

export async function travaPodeConfigurar(authHeader: string, userId: string, tenantId: unknown, log: string): Promise<Trava> {
  if (typeof tenantId !== 'string' || !UUID.test(tenantId)) return { ok: false, status: 400, error: 'tenant_id_required' };
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const { data, error } = await sb.rpc('pode_configurar', { _tenant_id: tenantId, _user_id: userId });
  if (error || data !== true) {
    // Falha da RPC tambem recusa (fecha): sem a resposta, nao da para saber quem pode.
    console.warn(`${log} user=${userId} sem pode_configurar em tenant=${tenantId}${error ? ` erro=${error.code ?? 'sem_codigo'}` : ''}`);
    return { ok: false, status: 403, error: 'forbidden' };
  }
  return { ok: true };
}
