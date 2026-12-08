import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveTenantContext } from "../_shared/auth.ts";
import { ErroModelos, modelosAprovados, resumirModelo } from "../_shared/modelos-meta.ts";

/**
 * MODELOS DE MENSAGEM APROVADOS da empresa (API oficial; §8 142 b; tech lead, 13/11).
 *
 * Quem: JWT do usuario + `has_tenant_role(owner, admin, agent)` na empresa do corpo (o agent
 * tambem envia modelo). Corpo: { tenant_id }.
 * Resposta 200: { templates: [{ nome, idioma, categoria, texto, variaveis, suportado }] } — so
 * APPROVED; `suportado: false` quando o modelo pede variavel fora do corpo (esta etapa nao envia).
 * O envio NAO e aqui: e o caminho do "Enviar" (send_queue com message_type 'template'; o
 * whatsapp-sender monta o texto final).
 *
 * `service_role` BYPASSA RLS a partir do client `admin`: le o token da empresa provada pelo
 * `resolveTenantContext` + `has_tenant_role`, filtrando por `tenant_id`. O token nunca sai na
 * resposta nem no log.
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

export const MENSAGENS: Record<string, string> = {
  nao_e_api_oficial: 'Esta empresa não está na API oficial do WhatsApp: modelos de mensagem só existem lá.',
  token_invalido: 'O token da API oficial desta empresa foi recusado pela Meta. Configure de novo em Configurações → WhatsApp.',
  graph_indisponivel: 'A Meta não respondeu agora. Tente de novo em alguns minutos.',
};
const STATUS: Record<string, number> = { nao_e_api_oficial: 409, token_invalido: 400, graph_indisponivel: 502 };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  const json = (payload: Record<string, unknown>, status: number) =>
    new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  const recusar = (codigo: string) => json({ error: codigo, message: MENSAGENS[codigo] }, STATUS[codigo] ?? 400);
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  try {
    const body = await req.json().catch(() => null);
    const { ctx, response } = await resolveTenantContext(req, body, corsHeaders, '[whatsapp-templates]');
    if (!ctx) return response;

    // Daqui para baixo BYPASSA RLS.
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: pode, error: papelErr } = await admin.rpc('has_tenant_role', {
      _tenant_id: ctx.tenantId, _roles: ['owner', 'admin', 'agent'], _user_id: ctx.userId,
    });
    if (papelErr || pode !== true) {
      console.warn(`[whatsapp-templates] tenant=${ctx.tenantId} recusado: sem papel`);
      return json({ error: 'forbidden' }, 403);
    }

    const { data: cfg, error: cfgErr } = await admin.from('nina_settings')
      .select('whatsapp_provider, whatsapp_business_account_id, whatsapp_access_token')
      .eq('tenant_id', ctx.tenantId).maybeSingle();
    if (cfgErr) throw cfgErr;
    if (!cfg || cfg.whatsapp_provider !== 'cloud_api' || !cfg.whatsapp_business_account_id || !cfg.whatsapp_access_token) {
      return recusar('nao_e_api_oficial');
    }

    try {
      const modelos = (await modelosAprovados(fetch, cfg.whatsapp_business_account_id, cfg.whatsapp_access_token)).map(resumirModelo);
      console.log(`[whatsapp-templates] tenant=${ctx.tenantId} aprovados=${modelos.length} suportados=${modelos.filter((m) => m.suportado).length}`);
      return json({ templates: modelos }, 200);
    } catch (e) {
      if (e instanceof ErroModelos) {
        // Codex R7: so codigo + status + operacao; nunca e.message.
        console.warn(`[whatsapp-templates] tenant=${ctx.tenantId} op=listar_modelos codigo=${e.codigo} http=${e.http ?? 'rede'}`);
        return recusar(e.codigo);
      }
      throw e;
    }
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    console.error(`[whatsapp-templates] erro: ${e instanceof Error ? e.name : 'erro'}${typeof code === 'string' ? ` code=${code}` : ''}`);
    return json({ error: 'unexpected', message: 'Não foi possível listar os modelos agora. Tente de novo.' }, 500);
  }
});
