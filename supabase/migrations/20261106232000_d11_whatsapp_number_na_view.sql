-- ============================================================================
-- D11 / D17 · whatsapp_number na nina_settings_public
-- ============================================================================
-- A 20261106195100 criou `nina_settings.whatsapp_number`, mas não recriou a
-- view: o "como provar" da D11 (`select whatsapp_connection_status,
-- whatsapp_number from nina_settings_public`) quebrava. Corpo vivo da view
-- (pg_get_viewdef em 06/11/2026) com UMA coluna a mais, no fim (CREATE OR
-- REPLACE VIEW só acrescenta no fim). Mesmo filtro: só membros da empresa
-- (`is_tenant_member`). O número não é segredo: é o WhatsApp da empresa.
-- ============================================================================

create or replace view public.nina_settings_public
with (security_invoker = false)
as
 SELECT id,
    tenant_id,
    user_id,
    is_active,
    auto_response_enabled,
    message_breaking_enabled,
    response_delay_min,
    response_delay_max,
    timezone,
    business_hours_start,
    business_hours_end,
    business_days,
    company_name,
    sdr_name,
    ai_model_mode,
    ai_scheduling_enabled,
    whatsapp_provider,
    whatsapp_phone_number_id,
    whatsapp_business_account_id,
    zapi_instance_id,
    COALESCE(zapi_instance_id, ''::text) <> ''::text AND COALESCE(zapi_token, ''::text) <> ''::text OR COALESCE(evolution_base_url, ''::text) <> ''::text AND COALESCE(evolution_instance_name, ''::text) <> ''::text AND COALESCE(evolution_api_key, ''::text) <> ''::text OR COALESCE(whatsapp_phone_number_id, ''::text) <> ''::text AND COALESCE(whatsapp_access_token, ''::text) <> ''::text AS whatsapp_conectado,
    system_prompt_override IS NOT NULL AS tem_prompt,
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
    qualification_questions,
    whatsapp_connection_status,
    whatsapp_number
   FROM nina_settings
  WHERE is_tenant_member(tenant_id);

revoke all on public.nina_settings_public from anon;
revoke insert, update, delete, truncate on public.nina_settings_public from authenticated;
grant select on public.nina_settings_public to authenticated;
