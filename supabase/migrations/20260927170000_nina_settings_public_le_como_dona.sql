-- ============================================================================
-- nina_settings_public: todo membro do tenant lê a configuração pública.
--
-- O DEFEITO (achado do B6.2): a view era `security_invoker = true`, então a RLS
-- de nina_settings valia com o papel de quem lê — e ela só abre a linha para
-- owner/admin ("Owners admins manage tenant nina_settings"). Agent e viewer
-- recebiam 0 linhas: AiPauseToggle, DefaultMessagesEditor, useCompanySettings,
-- useEdicaoTravada e o timezone do funil (invariante 10) quebravam para eles.
-- Decisão de 27/09: agent e viewer leem tudo do tenant; credencial fica fora.
--
-- O CONSERTO: a view passa a ler com os direitos da DONA (postgres), e o
-- `where is_tenant_member(tenant_id)` — que já estava lá — vira o filtro que
-- manda. `is_tenant_member` é SECURITY DEFINER e usa `auth.uid()` do JWT de
-- quem consulta, então o recorte continua sendo "os tenants de que eu sou
-- membro". A RLS e os grants de nina_settings NÃO mudam: ler a tabela direto
-- continua só para owner/admin, e é ela que tem os tokens.
--
-- NENHUMA COLUNA DA VIEW É CREDENCIAL (conferido em 27/09): as 45 colunas são
-- configuração, identificadores (zapi_instance_id, whatsapp_phone_number_id,
-- whatsapp_business_account_id, evolution_base_url, evolution_instance_name,
-- elevenlabs_voice_id — nenhum autoriza nada sem o token correspondente) e dois
-- booleanos derivados (whatsapp_conectado, tem_prompt). zapi_token,
-- zapi_client_token, evolution_api_key, evolution_webhook_secret,
-- whatsapp_access_token, whatsapp_verify_token, meta_access_token,
-- elevenlabs_api_key e system_prompt_override continuam FORA.
--
-- ESCRITA PELA VIEW REVOGADA, e isso é parte do conserto, não extra: a view é
-- auto-atualizável e authenticated tinha INSERT/UPDATE/DELETE nela. Com a
-- dona lendo e escrevendo (postgres tem BYPASSRLS), um UPDATE pela view
-- passaria por cima da policy E do grant por coluna (20260927120000) — um
-- viewer trocaria `tenant_id` da linha ou gravaria em qualquer coluna, e um
-- INSERT criaria configuração em tenant alheio. Ninguém escreve pela view
-- (grep em src/ e supabase/functions/, 27/09); quem grava vai em nina_settings.
-- ============================================================================
create or replace view public.nina_settings_public
with (security_invoker = false)
as
select id,
    tenant_id,
    user_id,
    is_active,
    auto_response_enabled,
    adaptive_response_enabled,
    message_breaking_enabled,
    response_delay_min,
    response_delay_max,
    timezone,
    business_hours_start,
    business_hours_end,
    business_days,
    async_booking_enabled,
    route_all_to_receiver_enabled,
    company_name,
    sdr_name,
    ai_model_mode,
    audio_response_enabled,
    ai_scheduling_enabled,
    whatsapp_provider,
    whatsapp_phone_number_id,
    whatsapp_business_account_id,
    zapi_instance_id,
    (((coalesce(zapi_instance_id, ''::text) <> ''::text) and (coalesce(zapi_token, ''::text) <> ''::text))
      or ((coalesce(evolution_base_url, ''::text) <> ''::text) and (coalesce(evolution_instance_name, ''::text) <> ''::text) and (coalesce(evolution_api_key, ''::text) <> ''::text))
      or ((coalesce(whatsapp_phone_number_id, ''::text) <> ''::text) and (coalesce(whatsapp_access_token, ''::text) <> ''::text))) as whatsapp_conectado,
    (system_prompt_override is not null) as tem_prompt,
    elevenlabs_voice_id,
    elevenlabs_model,
    elevenlabs_stability,
    elevenlabs_similarity_boost,
    elevenlabs_style,
    elevenlabs_speaker_boost,
    elevenlabs_speed,
    elevenlabs_use_platform_account,
    created_at,
    updated_at,
    grouping_delay_seconds,
    evolution_base_url,
    evolution_instance_name,
    off_hours_message,
    handoff_message,
    followup_enabled,
    followup_delay_hours,
    followup_max_attempts,
    qualification_questions
   from public.nina_settings
  where is_tenant_member(tenant_id);

revoke insert, update, delete, truncate on public.nina_settings_public from authenticated, anon;
