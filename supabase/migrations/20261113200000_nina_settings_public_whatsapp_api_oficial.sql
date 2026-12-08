-- "É API oficial" numa regra só (tech lead, 13/11): whatsapp_provider = 'cloud_api' E
-- whatsapp_phone_number_id preenchido E token presente. Exposto como `whatsapp_api_oficial`
-- (booleano derivado, no molde do `whatsapp_conectado`) no FIM da `nina_settings_public`.
--
-- Por quê: a coluna `whatsapp_provider` é NOT NULL DEFAULT 'cloud_api' (20260714152224:11) — toda
-- empresa que nunca configurou WhatsApp "é cloud_api". Em 13/11, 4 clientes de QR sem nenhuma
-- credencial (2b166c9e, f63ed480, id-44, 1d92cc66) caíam no bloqueio de 24h da tela da API
-- oficial (ChatInterface.tsx:68, b421d47) e no limite de 23h do followup-sweeper.
--
-- `create or replace` (e não drop + create): a coluna nova entra no fim, a view não é recriada,
-- grants, dona e comentário ficam. Mesmo assim os grants vão explícitos e IGUAIS aos de hoje
-- (catálogo de 13/11: authenticated SÓ SELECT — 20261113120000, o furo de 12/11 —, anon e public
-- nada, service_role intocado). security_invoker=false, como hoje.
-- Para voltar: recriar a view sem a última coluna (drop + create da 20261112110000 + os grants
-- da 20261113120000).
create or replace view public.nina_settings_public with (security_invoker = false) as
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
    agent_profile,
    agent_tested_at,
    whatsapp_connected_at,
    tem_whatsapp_phone_number_id,
    CASE WHEN has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]) THEN whatsapp_numero_final END AS whatsapp_numero_final,
    whatsapp_provider = 'cloud_api'::whatsapp_provider AND COALESCE(whatsapp_phone_number_id, ''::text) <> ''::text AND COALESCE(whatsapp_access_token, ''::text) <> ''::text AS whatsapp_api_oficial
   FROM nina_settings
  WHERE is_tenant_member(tenant_id);

revoke all on public.nina_settings_public from public, anon, authenticated;
grant select on public.nina_settings_public to authenticated;

do $$
begin
  execute format('comment on view public.nina_settings_public is %L',
    coalesce(obj_description('public.nina_settings_public'::regclass, 'pg_class'), '')
    || ' 13/11: whatsapp_api_oficial = provider cloud_api E phone_number_id E token (regra única de "é API oficial"; o provider sozinho tem default cloud_api).');
end $$;
