import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { resolveTenantContext } from '../_shared/auth.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface HealthCheckResult {
  component: string;
  status: 'ok' | 'warning' | 'error';
  message: string;
  details?: Record<string, unknown>;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const anthropicApiKey = Deno.env.get('ANTHROPIC_API_KEY');
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // QUEM CHAMOU + DE QUAL TENANT.
    //
    // O QUE SAIU DAQUI, e por que era o pior dos quatro: havia um fallback de
    // TRES DEGRAUS para achar `nina_settings` — (1) por `user_id`, (2) qualquer
    // linha com `user_id IS NULL`, (3) `limit(1)` SEM FILTRO NENHUM. O terceiro
    // degrau entregava a config de OUTRO tenant para quem abrisse a tela:
    // company_name, sdr_name, e a existencia de token de WhatsApp e chave da
    // ElevenLabs do vizinho. Nao era degradacao graciosa, era vazamento — e
    // silencioso, porque a tela mostrava tudo verde com o dado errado.
    //
    // Sem tenant resolvido a resposta agora e "nao configurado" / 401. Um
    // health-check que inventa um tenant e pior do que um que diz "nao sei".
    //
    // A function tambem deixou de aceitar chamada ANONIMA (antes `authHeader`
    // era opcional e `userId` podia ficar null). Quem chama e o onboarding
    // logado (StepVerification.tsx:87), que manda o JWT.
    const body = await req.json().catch(() => null);
    const { ctx, response } = await resolveTenantContext(req, body, corsHeaders, '[health-check]');
    if (!ctx) return response;

    const results: HealthCheckResult[] = [];

    // 1. Check ANTHROPIC_API_KEY
    console.log('[health-check] Checking ANTHROPIC_API_KEY...');
    if (anthropicApiKey && anthropicApiKey.length > 10) {
      results.push({
        component: 'anthropic_api_key',
        status: 'ok',
        message: 'ANTHROPIC_API_KEY está configurada',
        details: { configured: true },
      });
    } else {
      results.push({
        component: 'anthropic_api_key',
        status: 'error',
        message: 'ANTHROPIC_API_KEY não está configurada. A IA não funcionará.',
        details: { configured: false },
      });
    }

    // 2. Check nina_settings — UMA leitura, filtrada por tenant. Sem fallback.
    console.log('[health-check] Checking nina_settings...');
    const { data: settings, error: settingsError } = await supabase
      .from('nina_settings')
      .select('*')
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();

    if (settingsError) {
      results.push({
        component: 'nina_settings',
        status: 'error',
        message: 'Erro ao verificar configurações: ' + settingsError.message,
      });
    } else if (!settings) {
      results.push({
        component: 'nina_settings',
        status: 'error',
        message: 'Configurações não encontradas. Execute o onboarding.',
      });
    } else {
      // Check WhatsApp configuration
      const whatsappConfigured = !!(
        settings.whatsapp_access_token &&
        settings.whatsapp_phone_number_id
      );

      if (whatsappConfigured) {
        results.push({
          component: 'whatsapp',
          status: 'ok',
          message: 'WhatsApp está configurado',
          details: {
            hasAccessToken: !!settings.whatsapp_access_token,
            hasPhoneNumberId: !!settings.whatsapp_phone_number_id,
            hasBusinessAccountId: !!settings.whatsapp_business_account_id,
            hasVerifyToken: !!settings.whatsapp_verify_token,
          },
        });
      } else {
        results.push({
          component: 'whatsapp',
          status: 'warning',
          message: 'WhatsApp não está totalmente configurado',
          details: {
            hasAccessToken: !!settings.whatsapp_access_token,
            hasPhoneNumberId: !!settings.whatsapp_phone_number_id,
            hasBusinessAccountId: !!settings.whatsapp_business_account_id,
            hasVerifyToken: !!settings.whatsapp_verify_token,
          },
        });
      }

      // Check company identity
      if (settings.company_name && settings.sdr_name) {
        results.push({
          component: 'identity',
          status: 'ok',
          message: 'Identidade da empresa configurada',
          details: {
            companyName: settings.company_name,
            sdrName: settings.sdr_name,
          },
        });
      } else {
        results.push({
          component: 'identity',
          status: 'warning',
          message: 'Configure o nome da empresa e do agente',
          details: {
            hasCompanyName: !!settings.company_name,
            hasSdrName: !!settings.sdr_name,
          },
        });
      }

      // Check system prompt - now pre-filled by default
      if (settings.system_prompt_override && settings.system_prompt_override.length > 100) {
        results.push({
          component: 'agent_prompt',
          status: 'ok',
          message: 'Prompt do agente configurado',
          details: { promptLength: settings.system_prompt_override.length },
        });
      } else {
        results.push({
          component: 'agent_prompt',
          status: 'ok',
          message: 'Prompt do agente usa template padrão',
          details: { usingDefault: true },
        });
      }

      // Check business hours configuration
      const businessHoursConfigured = !!(
        settings.timezone &&
        settings.business_hours_start &&
        settings.business_hours_end &&
        settings.business_days?.length > 0
      );

      if (businessHoursConfigured) {
        results.push({
          component: 'business_hours',
          status: 'ok',
          message: 'Horário comercial configurado',
          details: {
            timezone: settings.timezone,
            start: settings.business_hours_start,
            end: settings.business_hours_end,
            days: settings.business_days,
          },
        });
      } else {
        results.push({
          component: 'business_hours',
          status: 'warning',
          message: 'Horário comercial não configurado',
        });
      }

      // O CHECK DE ELEVENLABS SAIU (09/09/2026). Ele lia
      // `settings.elevenlabs_api_key` e `settings.audio_response_enabled` e
      // devolvia `component: 'elevenlabs'` — o ultimo leitor dessas duas colunas
      // nesta function. O ElevenLabs saiu do produto e nao ha resposta em audio
      // para checar; a transcricao de entrada usa Grok STT, cuja chave e secret
      // de plataforma (`XAI_API_KEY`) e nao coluna de tenant, entao ela nao entra
      // aqui no lugar — nao ha nada por tenant que este check possa afirmar.
      //
      // O front FILTRAVA este componente (`StepFinish.tsx:65`,
      // `SystemHealthCard.tsx:43,55`): com ele fora, esses filtros viram codigo
      // morto. Estao no contrato do passo do front, nao aqui.

      results.push({
        component: 'nina_settings',
        status: 'ok',
        message: 'Configurações do sistema encontradas',
        details: {
          isActive: settings.is_active,
          autoResponseEnabled: settings.auto_response_enabled,
          aiModelMode: settings.ai_model_mode,
        },
      });
    }

    // 3. Check pipeline_stages
    //
    // O COMENTARIO "single-tenant - no user_id filter" QUE ESTAVA AQUI (e nos
    // dois blocos abaixo) era do tempo em que o produto tinha um cliente so.
    // Sem filtro, esta leitura contava os estagios de TODOS os tenants: a tela
    // dizia "12 estagios configurados" para um tenant que nao tem nenhum. Era a
    // mesma classe do fallback triplo, no mesmo arquivo, e consertar um e deixar
    // os outros deixaria a function ainda respondendo sobre o vizinho.
    // `idx_pipeline_stages_tenant_id` existe desde 20260715032122:171.
    console.log('[health-check] Checking pipeline_stages...');
    const { data: stages, error: stagesError } = await supabase
      .from('pipeline_stages')
      .select('id, title')
      .eq('is_active', true)
      .eq('tenant_id', ctx.tenantId);

    if (stagesError) {
      results.push({
        component: 'pipeline_stages',
        status: 'error',
        message: 'Erro ao verificar pipeline: ' + stagesError.message,
      });
    } else if (!stages || stages.length === 0) {
      results.push({
        component: 'pipeline_stages',
        status: 'error',
        message: 'Nenhum estágio de pipeline encontrado. Clique em "Inicializar Sistema".',
      });
    } else {
      results.push({
        component: 'pipeline_stages',
        status: 'ok',
        message: `${stages.length} estágios de pipeline configurados`,
        details: { count: stages.length, stages: stages.map(s => s.title) },
      });
    }

    // 4. Check tag_definitions — mesma correcao do bloco 3.
    console.log('[health-check] Checking tag_definitions...');
    const { data: tags, error: tagsError } = await supabase
      .from('tag_definitions')
      .select('id')
      .eq('is_active', true)
      .eq('tenant_id', ctx.tenantId);

    if (tagsError) {
      results.push({
        component: 'tag_definitions',
        status: 'error',
        message: 'Erro ao verificar tags: ' + tagsError.message,
      });
    } else if (!tags || tags.length === 0) {
      results.push({
        component: 'tag_definitions',
        status: 'warning',
        message: 'Nenhuma tag configurada',
      });
    } else {
      results.push({
        component: 'tag_definitions',
        status: 'ok',
        message: `${tags.length} tags configuradas`,
        details: { count: tags.length },
      });
    }

    // 5. Check teams — mesma correcao do bloco 3. `teams.name` ia no corpo da
    // resposta, entao aqui a falta de filtro devolvia o NOME das equipes de
    // outros clientes para a tela, nao so uma contagem inflada.
    console.log('[health-check] Checking teams...');
    const { data: teams, error: teamsError } = await supabase
      .from('teams')
      .select('id, name')
      .eq('is_active', true)
      .eq('tenant_id', ctx.tenantId);

    if (teamsError) {
      results.push({
        component: 'teams',
        status: 'error',
        message: 'Erro ao verificar equipes: ' + teamsError.message,
      });
    } else if (!teams || teams.length === 0) {
      results.push({
        component: 'teams',
        status: 'warning',
        message: 'Nenhuma equipe configurada',
      });
    } else {
      results.push({
        component: 'teams',
        status: 'ok',
        message: `${teams.length} equipes configuradas`,
        details: { count: teams.length, teams: teams.map(t => t.name) },
      });
    }

    // Calculate overall status
    const hasErrors = results.some(r => r.status === 'error');
    const hasWarnings = results.some(r => r.status === 'warning');
    const overallStatus = hasErrors ? 'error' : hasWarnings ? 'warning' : 'ok';

    console.log('[health-check] Complete:', { overallStatus, results });

    return new Response(
      JSON.stringify({
        success: true,
        status: overallStatus,
        message: hasErrors 
          ? 'Sistema precisa de configuração'
          : hasWarnings 
          ? 'Sistema funcional com algumas pendências' 
          : 'Sistema totalmente configurado',
        results,
        timestamp: new Date().toISOString(),
      }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      }
    );
  } catch (error) {
    console.error('[health-check] Error:', error);
    return new Response(
      JSON.stringify({
        success: false,
        status: 'error',
        message: error instanceof Error ? error.message : 'Erro desconhecido',
        results: [],
      }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 500,
      }
    );
  }
});
