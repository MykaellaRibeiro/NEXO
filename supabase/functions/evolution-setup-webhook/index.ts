import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveTenantContext } from "../_shared/auth.ts";
import { gerarSegredoWebhook, registrarWebhookEvolution } from "../_shared/evolution-webhook.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

/**
 * GERA O SEGREDO DO WEBHOOK E REGISTRA O WEBHOOK NA INSTANCIA DA EVOLUTION.
 *
 * O QUE ISTO SUBSTITUI: ate aqui os dois passos eram feitos A MAO — um UPDATE no
 * SQL Editor para gravar `evolution_webhook_secret` e um `POST /webhook/set` por
 * curl. Sem eles, o cliente cola base URL, nome da instancia e API key na tela,
 * a Evolution nunca recebe header nenhum, e o `evolution-webhook` recusa TODO
 * evento com `invalid_signature`. Falha silenciosa: a tela diz "salvo", o lead
 * manda mensagem, e nada entra.
 *
 * POR QUE FUNCTION PROPRIA, E NAO DENTRO DO `validate-setup`: aquele e
 * validador, e o `SystemHealthCard.tsx:71` o dispara a cada abertura do
 * Dashboard — registrar webhook no servidor do cliente a cada F5 e efeito
 * colateral escondido num caminho de leitura. Aqui e o sexto call site do padrao
 * de function chamada pelo usuario logado (`_shared/auth.ts:70`), nao um caminho
 * paralelo.
 *
 * IDEMPOTENTE, E A ORDEM E DELIBERADA:
 *   1. secret vazio -> gera e GRAVA no banco;
 *   2. SEMPRE re-registra na instancia com o valor gravado.
 * Nao rotaciona a cada chamada de proposito. Se rotacionasse e o `POST` falhasse
 * depois do `UPDATE`, a instancia ficaria com o segredo ANTIGO e o banco com o
 * NOVO — todo webhook recusado, exatamente o bug que esta function existe para
 * matar. Com "gera so se vazio", o pior caso (gravou, POST falhou) se autocorrige:
 * a proxima chamada nao regenera e re-posta o mesmo valor, convergindo.
 *
 * O SEGREDO NUNCA SAI DAQUI: nao vai no retorno, nao vai em log, nao vai em
 * mensagem de erro. E a `api_key` do tenant tambem nao. ATENCAO ao que as
 * respostas da Evolution carregam: tanto `/webhook/set` quanto `/webhook/find`
 * DEVOLVEM o objeto `headers` que acabamos de gravar — ou seja, o segredo volta
 * no corpo. Por isso nenhuma dessas respostas e logada nem repassada crua; so os
 * tres campos de confirmacao (`enabled`, `events`, `base64`) sao extraidos.
 *
 * `service_role` BYPASSA RLS a partir do client `admin`. A unica tranca de tenant
 * e o `.eq('tenant_id', ctx.tenantId)` na leitura e no UPDATE, com o
 * `ctx.tenantId` que o `resolveTenantContext` provou pertencer a quem chamou.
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

    // Corpo parseado aqui e passado como valor: `req.json()` consome o stream uma
    // vez so (`_shared/auth.ts:53-59`). `null` e legitimo — o `tenant_id` no
    // corpo e o primeiro degrau, mas usuario de um tenant so dispensa.
    const body = await req.json().catch(() => null);

    const { ctx, response } = await resolveTenantContext(req, body, corsHeaders, '[evolution-setup-webhook]');
    if (!ctx) return response;

    // Daqui para baixo BYPASSA RLS.
    const admin = createClient(supabaseUrl, supabaseServiceKey);

    const { data: settings, error: settingsError } = await admin
      .from('nina_settings')
      .select('whatsapp_provider, evolution_base_url, evolution_instance_name, evolution_api_key, evolution_webhook_secret')
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();

    // `error` conferido e separado de "nao achei": `.maybeSingle()` com duas
    // linhas devolve ERRO e `data` nulo, e concluir "nao configurado" a partir
    // disso e a classe de defeito corrigida em `whatsapp-sender:176-180`.
    if (settingsError) {
      console.error(`[evolution-setup-webhook] erro lendo nina_settings: ${JSON.stringify(settingsError)}`);
      return json({ error: 'settings_lookup_failed' }, 500);
    }
    if (!settings) {
      console.warn(`[evolution-setup-webhook] sem nina_settings para tenant=${ctx.tenantId}`);
      return json({ error: 'settings_not_found' }, 404);
    }

    // NOMES das colunas que faltam, nunca valores — a terceira e credencial.
    // Mesma escolha da guarda da fabrica em `_shared/whatsapp-provider.ts` e do
    // ramo novo do `validate-setup`.
    const faltando = [
      !settings.evolution_base_url ? 'evolution_base_url' : null,
      !settings.evolution_instance_name ? 'evolution_instance_name' : null,
      !settings.evolution_api_key ? 'evolution_api_key' : null,
    ].filter(Boolean);

    if (faltando.length > 0) {
      console.warn(`[evolution-setup-webhook] tenant=${ctx.tenantId} incompleto: ${faltando.join(', ')}`);
      return json({ error: 'evolution_not_configured', missing: faltando }, 400);
    }

    // ========================================================================
    // O SEGREDO — GERA SO SE VAZIO
    // ========================================================================
    // 32 bytes de `crypto.getRandomValues` em hex = 64 chars. Nao e `Math.random`
    // e nao e derivado de nada do tenant: e o segredo que autentica a recepcao,
    // entao previsibilidade aqui e porta aberta.
    let secret = (settings.evolution_webhook_secret ?? '').trim();
    let secretGerado = false;

    if (secret === '') {
      secret = gerarSegredoWebhook();

      // `.select('id')` e nao `.select()`: sem lista de colunas o PostgREST
      // devolve a linha inteira — o segredo que acabou de ser gravado, a api_key
      // e todas as outras credenciais de volta na resposta. So o `id` confirma.
      // E `.single()` para que zero linha casada seja ERRO em vez de sucesso
      // mudo: sem isso, tenant errado devolveria `error: null` e esta function
      // afirmaria ter gravado um segredo que nao existe.
      const { data: gravado, error: updateError } = await admin
        .from('nina_settings')
        .update({ evolution_webhook_secret: secret, updated_at: new Date().toISOString() })
        .eq('tenant_id', ctx.tenantId)
        .select('id')
        .single();

      if (updateError || !gravado) {
        console.error(`[evolution-setup-webhook] falha gravando o segredo: ${JSON.stringify(updateError)}`);
        return json({ error: 'secret_write_failed' }, 500);
      }
      secretGerado = true;
      // Diz QUE gerou, nunca O QUE gerou. Nem o comprimento — ele e fixo e
      // conhecido, entao nao ajuda a diagnosticar e so aproxima o valor do log.
      console.log(`[evolution-setup-webhook] segredo gerado para tenant=${ctx.tenantId}`);
    }

    // ========================================================================
    // REGISTRO NA INSTANCIA — miolo em `_shared/evolution-webhook.ts` (o mesmo
    // que a `whatsapp-connect` usa antes de gravar). Respostas iguais as de antes.
    // ========================================================================
    const r = await registrarWebhookEvolution({
      base: String(settings.evolution_base_url),
      instancia: String(settings.evolution_instance_name),
      apiKey: String(settings.evolution_api_key),
      segredo: secret,
      webhookUrl: `${supabaseUrl}/functions/v1/evolution-webhook`,
      log: `[evolution-setup-webhook] tenant=${ctx.tenantId}`,
    });
    if (!r.ok) {
      const { ok: _ok, ...corpo } = r;
      return json(corpo, r.error === 'webhook_set_failed' ? 502 : 400);
    }
    const { enabled, events, base64 } = r.webhook;

    console.log(
      `[evolution-setup-webhook] ok tenant=${ctx.tenantId} enabled=${enabled} events=${events.join(',')} base64=${base64} segredo_gerado=${secretGerado}`
    );

    // `secret_gerado` e booleano de proposito: o front precisa saber se algo novo
    // foi criado (para dizer "webhook registrado" com confianca), e nao precisa —
    // nem pode — saber o valor.
    return json({ ok: true, secret_gerado: secretGerado, webhook: { enabled, events, base64 } }, 200);

  } catch (error) {
    // Mensagem do Error e segura aqui (nao construimos nenhuma com segredo), mas
    // o objeto cru de um fetch com credencial nao vai para o log.
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[evolution-setup-webhook] erro inesperado:', message);
    return json({ error: 'unexpected', detail: message }, 500);
  }
});
