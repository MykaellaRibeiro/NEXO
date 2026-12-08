import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveTenantContext } from "../_shared/auth.ts";
import { formatosDoNumero } from "../_shared/evolution-connect.ts";
import { validarZapi } from "./zapi.ts";
import { COLUNAS_DO_PERFIL, COLUNAS_SEM_SEGREDO, colunasDoProvedor } from "./colunas.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface ValidationResult {
  component: string;
  status: 'ok' | 'warning' | 'error';
  message: string;
  details?: string;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // QUEM CHAMOU + DE QUAL TENANT. Antes filtrava por `user_id`, o que fazia
    // este endpoint responder "Configuracoes nao encontradas" para todo membro
    // que nao fosse o dono original das linhas — o `agent` convidado via
    // dashboard com dois cards vermelhos. A config e do TENANT, nao de quem
    // abriu a tela. Corpo parseado com catch porque o front invoca sem corpo
    // (SystemHealthCard.tsx:71, StepFinish.tsx:104).
    const body = await req.json().catch(() => null);
    const { ctx, response } = await resolveTenantContext(req, body, corsHeaders, '[validate-setup]');
    if (!ctx) return response;

    // D17 item 4: credenciais Z-API do CORPO (onboarding, antes de salvar). So
    // com `provider:'zapi'` + `credentials`; o front antigo manda so `{tenant_id}`
    // e segue no caminho de sempre, abaixo. Nao le nem grava `nina_settings`.
    if (body?.provider === 'zapi' && body?.credentials && typeof body.credentials === 'object') {
      const responder = (payload: Record<string, unknown>, status: number) =>
        new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      // Mesma regra de quem configura o WhatsApp que a `whatsapp-connect`.
      const { data: pode, error: papelErr } = await supabase.rpc('pode_configurar', {
        _tenant_id: ctx.tenantId, _user_id: ctx.userId,
      });
      if (papelErr || pode !== true) return responder({ error: 'forbidden' }, 403);

      const c = body.credentials as Record<string, unknown>;
      const texto = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
      const instance = texto(c.instance), token = texto(c.token), clientToken = texto(c.clientToken) || null;
      // `phone` nao vai a Z-API: so o formato e conferido.
      if (!instance || !token || (c.phone != null && !formatosDoNumero(c.phone))) {
        return responder({ error: 'invalid_input' }, 400);
      }
      const r = await validarZapi({ instance, token, clientToken });
      console.log(`[validate-setup] zapi do corpo tenant=${ctx.tenantId} resultado=${r.ok ? 'ok' : r.error}`);
      if (r.ok) return responder({ ok: true }, 200);
      return responder(r.error === 'zapi_refused' ? { error: r.error, message: r.message } : { error: r.error }, r.http);
    }

    const results: ValidationResult[] = [];

    // 1. Check nina_settings (tenant-scoped). Service_role: so as colunas que
    // este diagnostico usa, e so a credencial do provedor ativo (§8 item 51).
    const { data: semSegredo, error: semSegredoError } = await supabase
      .from('nina_settings')
      .select(COLUNAS_SEM_SEGREDO)
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();
    let settings: any = semSegredo;
    let settingsError: unknown = semSegredoError;
    if (semSegredo) {
      const { data: credenciais, error: credError } = await supabase
        .from('nina_settings')
        .select(colunasDoProvedor(semSegredo.whatsapp_provider || 'cloud_api'))
        .eq('tenant_id', ctx.tenantId)
        .maybeSingle();
      settings = credError || !credenciais ? null : { ...semSegredo, ...(credenciais as unknown as Record<string, unknown>) };
      settingsError = credError;
    }

    if (settingsError || !settings) {
      results.push({
        component: 'nina_settings',
        status: 'error',
        message: 'Configurações não encontradas',
        details: 'Complete o onboarding para configurar a plataforma',
      });
    } else {
      // Check identity
      if (settings.company_name && settings.sdr_name) {
        results.push({
          component: 'identity',
          status: 'ok',
          message: `${settings.sdr_name} - ${settings.company_name}`,
        });
      } else {
        results.push({
          component: 'identity',
          status: 'warning',
          message: 'Identidade não configurada',
          details: 'Configure nome da empresa e SDR',
        });
      }

      // Check WhatsApp (provider-aware)
      const provider = settings.whatsapp_provider || 'cloud_api';
      if (provider === 'zapi') {
        if (settings.zapi_instance_id && settings.zapi_token) {
          try {
            const url = `https://api.z-api.io/instances/${settings.zapi_instance_id}/token/${settings.zapi_token}/status`;
            const headers: Record<string, string> = {};
            if (settings.zapi_client_token) headers['Client-Token'] = settings.zapi_client_token;
            const resp = await fetch(url, { headers });
            if (resp.ok) {
              const data = await resp.json().catch(() => ({}));
              results.push({
                component: 'whatsapp',
                status: 'ok',
                message: `Z-API conectado${data?.connected === false ? ' (aguardando pareamento)' : ''}`,
              });
            } else {
              results.push({
                component: 'whatsapp',
                status: 'error',
                message: 'Credenciais Z-API inválidas',
                details: 'Verifique instance_id e token',
              });
            }
          } catch {
            results.push({
              component: 'whatsapp',
              status: 'warning',
              message: 'Não foi possível validar Z-API',
            });
          }
        } else {
          results.push({
            component: 'whatsapp',
            status: 'error',
            message: 'Z-API não configurada',
            details: 'Informe instance_id e token',
          });
        }
      } else if (provider === 'evolution') {
        // ====================================================================
        // EVOLUTION — o ramo que faltava, e o bug que ele conserta
        // ====================================================================
        // Sem este `else if`, provider 'evolution' caia no `else` final deste
        // encadeamento (o de Cloud API, `:200-206` depois desta insercao) e
        // recebia `status: 'error'` com a mensagem "WhatsApp Cloud API nao
        // configurado" — provider errado na mensagem, e um `error` que
        // `overallStatus` (`:304`) transforma em 'error' geral, travando o
        // `canComplete` do wizard (`StepFinish.tsx:177`) e o botao de concluir
        // (`:338`). Ou seja: tenant em Evolution nao conseguia terminar o
        // onboarding. Mesma classe do bug do Z-API sem token.
        //
        // FICA DEPOIS DO RAMO DO Z-API E ANTES DO DA CLOUD API de proposito: a
        // Cloud API e o `else` sem teste de provider (ela e o default de
        // `:71`), entao qualquer provider novo TEM que ser testado acima dela.
        if (
          settings.evolution_base_url &&
          settings.evolution_instance_name &&
          settings.evolution_api_key
        ) {
          try {
            // A base URL pode vir com barra no fim (o COMMENT da coluna pede sem,
            // mas quem cola do navegador traz). Mesma normalizacao do provider de
            // envio (`_shared/whatsapp-provider.ts`, construtor do
            // EvolutionProvider) — sem ela a URL sai com `//instance` e da 404.
            const base = String(settings.evolution_base_url).replace(/\/+$/, '');

            // `fetchInstances` lista as instancias do servidor e traz
            // `connectionStatus` de cada uma. A key gravada e a GLOBAL do
            // servidor, entao a lista vem com TODAS as instancias daquele
            // servidor — por isso filtramos pelo nome do tenant em vez de
            // confiar na primeira. Medido em 08/09/2026: campo `name` e
            // `connectionStatus: 'open'` quando pareada.
            const resp = await fetch(`${base}/instance/fetchInstances`, {
              // Header `apikey`, nao `Authorization: Bearer`.
              headers: { apikey: String(settings.evolution_api_key) },
            });

            if (resp.ok) {
              const lista = await resp.json().catch(() => null);
              const itens: any[] = Array.isArray(lista)
                ? lista
                : Array.isArray(lista?.instances) ? lista.instances : [];

              const alvo = itens
                .map((i) => i?.instance ?? i)
                .find((i) => (i?.name ?? i?.instanceName) === settings.evolution_instance_name);

              if (!alvo) {
                // Credencial vale, mas o nome gravado nao existe naquele
                // servidor. E erro de configuracao E e o nome que amarra o
                // webhook ao tenant — se ele esta errado, a recepcao nunca casa.
                results.push({
                  component: 'whatsapp',
                  status: 'error',
                  message: 'Instância não encontrada no servidor Evolution',
                  details: `Nenhuma instância chamada "${settings.evolution_instance_name}" existe nesse servidor`,
                });
              } else {
                const status = alvo?.connectionStatus ?? alvo?.status;
                results.push({
                  component: 'whatsapp',
                  status: 'ok',
                  message: `Evolution conectado${status !== 'open' ? ' (aguardando pareamento)' : ''}`,
                });
              }
            } else {
              // NUNCA a key na mensagem nem no log — nem aqui, nem no catch. Só
              // o status HTTP, que e o que distingue key invalida (401) de
              // servidor com problema (5xx).
              results.push({
                component: 'whatsapp',
                status: 'error',
                message: 'Credenciais Evolution inválidas',
                details: `O servidor respondeu ${resp.status} em /instance/fetchInstances`,
              });
            }
          } catch {
            // `warning` e nao `error`, copiando o ramo do Z-API (`:94-100`):
            // servidor auto-hospedado fora do ar ou DNS ruim e falha de
            // AMBIENTE, e transformar isso em `error` travaria o onboarding de
            // quem esta com tudo certo. O `catch` e vazio de proposito: o objeto
            // de erro de um fetch com credencial pode carregar a URL e headers,
            // e nada dele deve ir para log.
            results.push({
              component: 'whatsapp',
              status: 'warning',
              message: 'Não foi possível validar Evolution',
            });
          }
        } else {
          // Nomes das colunas que faltam, NUNCA valores — a terceira e
          // credencial. Mesma escolha da guarda da fabrica em
          // `_shared/whatsapp-provider.ts`.
          const faltando = [
            !settings.evolution_base_url ? 'base URL' : null,
            !settings.evolution_instance_name ? 'nome da instância' : null,
            !settings.evolution_api_key ? 'API key' : null,
          ].filter(Boolean).join(', ');
          results.push({
            component: 'whatsapp',
            status: 'error',
            message: 'Evolution não configurada',
            details: `Informe ${faltando}`,
          });
        }
      } else if (settings.whatsapp_access_token && settings.whatsapp_phone_number_id) {
        try {
          const waResponse = await fetch(
            `https://graph.facebook.com/v21.0/${settings.whatsapp_phone_number_id}`,
            { headers: { Authorization: `Bearer ${settings.whatsapp_access_token}` } }
          );
          if (waResponse.ok) {
            const waData = await waResponse.json();
            results.push({
              component: 'whatsapp',
              status: 'ok',
              message: `WhatsApp conectado: ${waData.display_phone_number || 'Ativo'}`,
            });
          } else {
            results.push({
              component: 'whatsapp',
              status: 'error',
              message: 'Token do WhatsApp inválido ou expirado',
              details: 'Verifique as credenciais no Facebook Developer',
            });
          }
        } catch {
          results.push({
            component: 'whatsapp',
            status: 'warning',
            message: 'Não foi possível validar WhatsApp',
          });
        }
      } else {
        results.push({
          component: 'whatsapp',
          status: 'error',
          message: 'WhatsApp Cloud API não configurado',
          details: 'Configure o token e Phone Number ID',
        });
      }


      // Check Agent Prompt
      if (settings.system_prompt_override && settings.system_prompt_override.length > 100) {
        results.push({
          component: 'agent_prompt',
          status: 'ok',
          message: 'Prompt do agente configurado',
        });
      } else {
        results.push({
          component: 'agent_prompt',
          status: 'warning',
          message: 'Prompt do agente não personalizado',
          details: 'Recomendamos configurar um prompt personalizado',
        });
      }

      // O CHECK DE ELEVENLABS SAIU (09/09/2026). Ele lia
      // `settings.elevenlabs_api_key` e batia em `api.elevenlabs.io/v1/user`
      // para validar a chave — era o ultimo leitor daquela coluna nesta
      // function. O ElevenLabs saiu do produto; a transcricao de entrada usa
      // Grok STT, com secret de plataforma (`XAI_API_KEY`) e nao coluna de
      // tenant, entao nao ha o que validar POR TENANT no lugar dele.
      //
      // Quem consumia o `component: 'elevenlabs'` no front (`StepFinish.tsx:65`
      // filtrando o item, `StepVerification.tsx:63-65` documentando o filtro)
      // fica com codigo morto — esta no contrato do passo do front.

      // Check Meta Ads (optional) — mesma classe que o ElevenLabs tinha: ausencia e
      // 'warning', nao 'error'. W06: so a presenca de conta ATIVA em
      // `tenant_ad_accounts` (fonte unica; `meta_ad_account_id` aposentada) e
      // checada; NAO se toca no token e NAO se chama a Graph aqui: este endpoint
      // responde a cada abertura do dashboard. Conta invalida aparece na
      // meta-ads-sync (`meta_sync_runs`), que e quem de fato usa o token.
      const { data: contasMeta } = await supabase
        .from('tenant_ad_accounts')
        .select('ad_account_id')
        .eq('tenant_id', ctx.tenantId)
        .is('disconnected_at', null);
      const ativas = (contasMeta ?? []).map((c: { ad_account_id: string }) => c.ad_account_id);
      if (ativas.length > 0) {
        results.push({
          component: 'meta_ads',
          status: 'ok',
          message: ativas.length === 1
            ? `Meta Ads: conta conectada (${ativas[0]})`
            : `Meta Ads: ${ativas.length} contas conectadas`,
        });
      } else {
        results.push({
          component: 'meta_ads',
          status: 'warning',
          message: 'Meta Ads não configurado (opcional)',
          details: 'Campanhas e insights de anúncios não estarão disponíveis',
        });
      }

      // Check Business Hours
      if (settings.business_hours_start && settings.business_hours_end) {
        results.push({
          component: 'business_hours',
          status: 'ok',
          message: `Horário: ${settings.business_hours_start} - ${settings.business_hours_end}`,
        });
      } else {
        results.push({
          component: 'business_hours',
          status: 'warning',
          message: 'Horário comercial não configurado',
        });
      }
    }

    // 2. Check Anthropic API Key
    const anthropicApiKey = Deno.env.get('ANTHROPIC_API_KEY');
    if (anthropicApiKey && anthropicApiKey.length > 10) {
      results.push({
        component: 'anthropic_ai',
        status: 'ok',
        message: 'Anthropic configurada',
      });
    } else {
      results.push({
        component: 'anthropic_ai',
        status: 'error',
        message: 'ANTHROPIC_API_KEY não configurada',
        details: 'A IA não funcionará sem esta chave',
      });
    }

    // 3. Check Pipeline Stages (tenant-scoped)
    const { count: stagesCount } = await supabase
      .from('pipeline_stages')
      .select('*', { count: 'exact', head: true })
      .eq('is_active', true)
      .eq('tenant_id', ctx.tenantId);

    if (stagesCount && stagesCount > 0) {
      results.push({
        component: 'pipeline',
        status: 'ok',
        message: `${stagesCount} estágios no pipeline`,
      });
    } else {
      results.push({
        component: 'pipeline',
        status: 'warning',
        message: 'Pipeline não configurado',
      });
    }

    // 4. Check Profile — SEGUE POR user_id, de proposito. Perfil e do chamador,
    // nao do tenant: aqui `user_id` e a chave certa e nao ha nada a trocar. So
    // o nome da variavel mudou (`user.id` -> `ctx.userId`).
    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select(COLUNAS_DO_PERFIL)
      .eq('user_id', ctx.userId)
      .maybeSingle();

    console.log('[validate-setup] Profile check for user:', ctx.userId, '- Result:', profile ? 'FOUND' : 'NOT FOUND', profileError ? `Error: ${profileError.message}` : '');

    if (profile) {
      results.push({
        component: 'profile',
        status: 'ok',
        message: profile.full_name || 'Perfil criado',
      });
    } else {
      results.push({
        component: 'profile',
        status: 'warning',
        message: 'Perfil não encontrado',
        details: profileError?.message,
      });
    }

    // Calculate overall status
    const hasErrors = results.some(r => r.status === 'error');
    const hasWarnings = results.some(r => r.status === 'warning');
    const overallStatus = hasErrors ? 'error' : hasWarnings ? 'warning' : 'ok';

    // Count by status
    const okCount = results.filter(r => r.status === 'ok').length;
    const totalCount = results.length;

    return new Response(JSON.stringify({
      results,
      overallStatus,
      summary: {
        ok: okCount,
        total: totalCount,
        percentage: Math.round((okCount / totalCount) * 100),
      },
      message: overallStatus === 'ok' 
        ? '✅ Tudo configurado corretamente!' 
        : overallStatus === 'warning'
        ? '⚠️ Sistema funcional, mas há itens opcionais pendentes'
        : '❌ Há configurações obrigatórias pendentes',
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Error in validate-setup:', error);
    return new Response(JSON.stringify({ 
      error: error instanceof Error ? error.message : 'Unknown error' 
    }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
