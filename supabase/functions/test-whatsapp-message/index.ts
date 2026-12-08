import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.7.1";
import { providerFromSettings } from "../_shared/whatsapp-provider.ts";
import { resolveTenantContext } from "../_shared/auth.ts";
import { conversaAtivaOuNova } from "../_shared/conversa-ativa.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const body = await req.json();
    const { phone_number, message } = body;

    if (!phone_number || !message) {
      return new Response(
        JSON.stringify({ success: false, error: 'Número de telefone e mensagem são obrigatórios' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const cleanPhone = phone_number.replace(/[^0-9]/g, '');
    if (cleanPhone.length < 10) {
      return new Response(
        JSON.stringify({ success: false, error: 'Formato de número inválido. Use o formato internacional (ex: 5500000000000)' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // ========================================================================
    // Resolve o TENANT de quem chamou. Tudo abaixo é escopado por ele.
    // ========================================================================
    // Esta function sabia QUEM chamou (o JWT acima) e resolvia tudo por
    // `user_id`, a coluna do modelo antigo de dono. Duas consequências, e a
    // segunda é a que suja o banco:
    //
    //   1. LEITURA ERRADA — `nina_settings` por `user_id` acha a linha só de quem
    //      é o `created_by` do tenant. Membro convidado recebia "Sistema não
    //      configurado" com o sistema configurado. E dono de DOIS tenants tem
    //      duas linhas com o mesmo `user_id`: `.maybeSingle()` devolve erro, o
    //      `error` era descartado, e o resultado também era "não configurado".
    //   2. ESCRITA ÓRFÃ — `contacts`, `conversations` e `messages` eram inseridos
    //      SEM `tenant_id`. Isto roda com `service_role`, que bypassa RLS, e num
    //      banco VIVO: cada clique no botão de teste da tela de configurações
    //      gravava contato e conversa sem tenant. Conversa sem `tenant_id` é
    //      exatamente o gatilho da classe de fallback inteira (ver
    //      `docs/fallbacks-cross-tenant.md`, "O gatilho comum"), e ninguém a vê
    //      na interface, porque toda tela filtra por tenant.
    //
    // B2.1: o tenant vem de `resolveTenantContext` (_shared/auth.ts), o mesmo
    // portão das outras functions do usuário logado. Antes era
    // `current_tenant_id(_user_id)`, que devolve a empresa MAIS ANTIGA: dono de
    // duas empresas testava a errada sem saber. Agora `tenant_id` do corpo é
    // conferido por membership; sem ele, só deriva com exatamente 1 empresa, e
    // 2+ recebem 400 `tenant_id_required`. JWT inválido ou service key: 401.
    const { ctx, response: recusa } = await resolveTenantContext(req, body, corsHeaders, '[TestWhatsApp]');
    if (recusa) return recusa;
    const { userId, tenantId } = ctx;

    // PAPEL, NÃO SÓ MEMBERSHIP: enviar pelo número da empresa é escrita, e o
    // canal é tela de owner/admin (espec §3 e §4.9 — viewer não escreve nada).
    // `resolveTenantContext` prova só que é membro. `_user_id` explícito: com
    // service_role o `auth.uid()` default da função é nulo.
    const { data: podeEnviar, error: papelErr } = await supabase.rpc('has_tenant_role', {
      _tenant_id: tenantId,
      _roles: ['owner', 'admin'],
      _user_id: userId,
    });
    if (papelErr || podeEnviar !== true) {
      return new Response(
        JSON.stringify({ success: false, error: 'Só o dono ou um admin da empresa pode testar o envio.' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Fetch tenant settings — por tenant, e com o `error` conferido de verdade.
    // Só as colunas do providerFromSettings, mais `tenant:tenants(is_qa)`: sem o
    // embed o provider 'stub' é recusado mesmo no tenant de QA (whatsapp-sender:174).
    const { data: settings, error: settingsError } = await supabase
      .from('nina_settings')
      .select('whatsapp_provider, whatsapp_access_token, whatsapp_phone_number_id, whatsapp_messaging_account_id, zapi_instance_id, zapi_token, zapi_client_token, evolution_base_url, evolution_instance_name, evolution_api_key, tenant:tenants(is_qa)')
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (settingsError) {
      return new Response(
        JSON.stringify({ success: false, error: 'Erro ao ler a configuração da empresa: ' + settingsError.message }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!settings) {
      return new Response(
        JSON.stringify({ success: false, error: 'Sistema não configurado. Acesse /settings para configurar.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    let provider;
    try {
      provider = providerFromSettings(settings);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Provider não configurado';
      return new Response(
        JSON.stringify({ success: false, error: msg }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Contact — escopado por tenant, e criado COM tenant.
    // `user_id` continua indo porque é NOT NULL (`20260714152224:76`), não porque
    // alguma policy o use. Ver a linha 25 da lista "fora do escopo".
    const { data: existingContact } = await supabase
      .from('contacts')
      .select('*')
      .eq('phone_number', cleanPhone)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    let contactId: string;
    if (existingContact) {
      contactId = existingContact.id;
    } else {
      const { data: newContact, error: contactError } = await supabase
        .from('contacts')
        .insert({ phone_number: cleanPhone, whatsapp_id: cleanPhone, user_id: userId, tenant_id: tenantId })
        .select()
        .single();
      if (contactError) {
        return new Response(
          JSON.stringify({ success: false, error: 'Erro ao criar contato: ' + contactError.message }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      contactId = newContact.id;
    }

    // Conversation — escopada por tenant, e criada COM tenant. Era esta a linha
    // órfã mais custosa: conversa sem `tenant_id` é o gatilho da classe de
    // fallback, e é o que o nina-orchestrator e o whatsapp-sender agora recusam
    // com NoRetryError em vez de atender com a configuração de outro cliente.
    // e58: a ativa mais recente do contato (nunca falha com 2+ ativas); erro de
    // banco na leitura nao cria conversa (`_shared/conversa-ativa.ts`).
    const rc = await conversaAtivaOuNova(supabase, { tenantId, contactId, ownerId: userId });
    if ('erro' in rc) {
      const acao = rc.erro === 'leitura_falhou' ? 'ler' : 'criar';
      return new Response(
        JSON.stringify({ success: false, error: `Erro ao ${acao} conversa: code=${rc.codigo}` }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    const conversationId: string = rc.conversa.id;

    // Message
    const { data: newMessage, error: messageError } = await supabase
      .from('messages')
      .insert({
        conversation_id: conversationId,
        from_type: 'nina',
        type: 'text',
        content: message,
        status: 'processing',
        user_id: userId,
        tenant_id: tenantId,
      })
      .select()
      .single();

    if (messageError) {
      return new Response(
        JSON.stringify({ success: false, error: 'Erro ao criar mensagem: ' + messageError.message }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Send via configured provider
    try {
      const result = await provider.sendMessage({ to: cleanPhone, type: 'text', content: message });

      await supabase
        .from('messages')
        .update({ whatsapp_message_id: result.messageId, status: 'sent' })
        .eq('id', newMessage.id);

      await supabase
        .from('conversations')
        .update({ last_message_at: new Date().toISOString() })
        .eq('id', conversationId);

      return new Response(
        JSON.stringify({
          success: true,
          message_id: result.messageId,
          contact_id: contactId,
          conversation_id: conversationId,
          provider: provider.kind,
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    } catch (sendErr) {
      await supabase.from('messages').update({ status: 'failed' }).eq('id', newMessage.id);
      const msg = sendErr instanceof Error ? sendErr.message : 'Erro ao enviar mensagem';
      return new Response(
        JSON.stringify({ success: false, error: msg }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Erro inesperado';
    return new Response(
      JSON.stringify({ success: false, error: errorMessage }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
