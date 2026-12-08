import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveTenantContext } from "../_shared/auth.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

/**
 * A URL DO WEBHOOK DESTE TENANT, MONTADA NO SERVIDOR.
 *
 * POR QUE EXISTE: o front montava a URL com `import.meta.env.VITE_SUPABASE_URL`
 * (`ApiSettings.tsx:241-242`, `OnboardingWizard.tsx:281`), e essa variavel NAO
 * EXISTE no build do Lovable — segredo de build e recurso Enterprise no plano
 * atual. Resultado: o campo que o cliente precisa copiar para colar no painel da
 * Z-API fica vazio. A guarda de 958fa25/45c1fae impediu gravar a string
 * "undefined/..." no banco, mas nao tinha como fazer a URL aparecer. Aqui ela e
 * montada com `SUPABASE_URL` do AMBIENTE DA FUNCTION, que sempre existe.
 *
 * ESTA FUNCTION NAO FALA COM NINGUEM DE FORA. E o ponto todo dela ser separada
 * do `validate-setup`: aquele bate na API do provider a cada chamada
 * (`validate-setup:75-78` no Z-API, e o ramo Evolution de 1f68dba), entao usa-lo
 * so para exibir uma URL faria cada abertura da tela de configuracoes disparar
 * uma requisicao ao servidor do cliente. Aqui: uma leitura de uma coluna, e volta.
 *
 * NENHUMA CREDENCIAL NO RETORNO, e nenhuma lida: o `select` pede UMA coluna,
 * `whatsapp_provider`, que nao e segredo. Nao ha o que vazar por aqui.
 *
 * `service_role` bypassa RLS a partir do client `admin`: a tranca e o
 * `.eq('tenant_id', ctx.tenantId)`, com o tenant que o `resolveTenantContext`
 * provou pertencer a quem chamou.
 */
serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const json = (payload: Record<string, unknown>, status: number) =>
    new Response(JSON.stringify(payload), {
      status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    const body = await req.json().catch(() => null);

    const { ctx, response } = await resolveTenantContext(req, body, corsHeaders, '[get-webhook-url]');
    if (!ctx) return response;

    const admin = createClient(supabaseUrl, supabaseServiceKey);

    const { data: settings, error: settingsError } = await admin
      .from('nina_settings')
      .select('whatsapp_provider')
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();

    // `error` conferido e separado de "nao achei": `.maybeSingle()` com duas
    // linhas devolve ERRO e `data` nulo, e concluir "sem provider" a partir disso
    // e a classe de defeito corrigida em `whatsapp-sender:176-180`.
    if (settingsError) {
      console.error(`[get-webhook-url] erro lendo nina_settings: ${JSON.stringify(settingsError)}`);
      return json({ error: 'settings_lookup_failed' }, 500);
    }
    if (!settings) {
      console.warn(`[get-webhook-url] sem nina_settings para tenant=${ctx.tenantId}`);
      return json({ error: 'settings_not_found' }, 404);
    }

    // Default 'cloud_api' igual ao resto da cadeia (`validate-setup:71`,
    // `_shared/whatsapp-provider.ts` na fabrica): coluna nula significa o
    // provider original, nao "desconhecido".
    const provider = settings.whatsapp_provider || 'cloud_api';

    // ========================================================================
    // O CAMINHO DE CADA PROVIDER
    // ========================================================================
    // As tres functions de recepcao existem e sao as que a plataforma expoe sem
    // JWT (`config.toml`): `whatsapp-webhook`, `zapi-webhook` e
    // `evolution-webhook`. O nome NAO e derivado do provider por interpolacao de
    // proposito — mapa explicito, para um valor novo de enum aparecer aqui como
    // `null` em vez de gerar silenciosamente uma URL para uma function que nao
    // existe.
    //
    // A URL DA EVOLUTION E INFORMATIVA. Quem registra o webhook na instancia e o
    // `evolution-setup-webhook` (:151, de onde este caminho e copiado), e ele
    // registra com o header `x-nexo-secret`. Colar esta URL no painel da
    // Evolution na mao, SEM esse header, faz todo evento ser recusado. Ela
    // aparece para o cliente conferir para onde a instancia dele aponta — nao
    // para ser colada.
    const caminhos: Record<string, string> = {
      cloud_api: '/functions/v1/whatsapp-webhook',
      zapi: '/functions/v1/zapi-webhook',
      evolution: '/functions/v1/evolution-webhook',
    };

    const caminho = caminhos[provider];

    if (!caminho) {
      // Provider que o enum aceita e este mapa nao conhece. Falha explicita em
      // vez de URL adivinhada — ver o comentario do mapa.
      console.warn(`[get-webhook-url] tenant=${ctx.tenantId} provider=${provider} sem caminho conhecido`);
      return json({
        webhook_url: null,
        provider,
        motivo: 'provider sem webhook conhecido',
      }, 200);
    }

    // `SUPABASE_URL` DO AMBIENTE, nunca literal. E o mesmo valor que o
    // `nina-orchestrator` usa para chamar as outras functions, entao a URL
    // devolvida aponta necessariamente para este projeto — nao ha como ela
    // divergir do ambiente em que roda.
    const webhookUrl = `${supabaseUrl}${caminho}`;

    console.log(`[get-webhook-url] tenant=${ctx.tenantId} provider=${provider}`);
    return json({ webhook_url: webhookUrl, provider }, 200);

  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[get-webhook-url] erro:', message);
    return json({ error: 'unexpected', detail: message }, 500);
  }
});
