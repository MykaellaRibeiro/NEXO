-- ============================================================================
-- B9.1 — nina_settings_public sem as quatro flags mortas.
--
-- SAEM DA VIEW: adaptive_response_enabled, route_all_to_receiver_enabled,
-- async_booking_enabled, audio_response_enabled. Nenhum leitor por nome em
-- src/ nem em supabase/functions/ (grep de 27/09: só types.ts gerado e dois
-- comentários, nina-orchestrator:1465 e health-check:189).
--
-- AS COLUNAS FICAM EM nina_settings: o nina-orchestrator (frente C) ainda lê a
-- linha inteira. O drop delas vem depois, num passo próprio.
--
-- DROP + CREATE, não create or replace: as quatro estão no meio da lista, e
-- create or replace não remove coluna. Nenhum objeto depende da view
-- (pg_depend/pg_proc conferidos em 27/09), então o drop não cascateia nada.
--
-- MESMA SEGURANÇA de 20260927170000: security_invoker = false (a dona lê) e
-- `where is_tenant_member(tenant_id)` é o filtro. O ACL volta ao que era
-- ({anon=xtm, authenticated=rxtm}): o default de postgres dá arwdxtm a
-- authenticated em relação nova, e o revoke abaixo tira a escrita pela view.
-- ============================================================================
drop view public.nina_settings_public;

create view public.nina_settings_public
with (security_invoker = false)
as
select id,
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

comment on view public.nina_settings_public is
  'Leitura de nina_settings para o cliente, sem credencial nenhuma. security_invoker=false (20260927170000): a view le com os direitos da dona e o WHERE is_tenant_member(tenant_id) e o filtro que manda; escrita pela view revogada. zapi_webhook_url SAIU (nao e mais exposta); zapi_instance_id FICA, porque e identificador e a tela de API tem campo para ele. whatsapp_conectado e tem_prompt substituem o que o front precisa saber: SE esta conectado e SE ha prompt, nunca COMO nem QUAL. whatsapp_conectado ignora whatsapp_provider de proposito — a coluna tem default cloud_api e mentiria para quem nunca configurou.';
