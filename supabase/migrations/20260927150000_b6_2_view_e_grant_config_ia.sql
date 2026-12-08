-- ============================================================================
-- B6.2 (1/3) — Configurações: follow-up e qualificação na view; UPDATE por
-- coluna em ai_model_mode e followup_*; tenant novo nasce 'pro'.
--
-- VIEW: as quatro colunas entram no FIM da lista (create or replace só aceita
-- coluna nova no final). Resto idêntico a 20260908160000/20260821140000, e
-- `security_invoker = true` declarado de novo: a view filtra por
-- `is_tenant_member` e a RLS de nina_settings vale com o papel de quem lê.
-- `qualification_questions` na view é leitura para qualquer membro — é o texto
-- das perguntas que a IA faz ao lead, não credencial.
--
-- GRANT (invariante 16): ai_model_mode, followup_enabled, followup_delay_hours,
-- followup_max_attempts. `timezone` já tinha (20260927120000).
-- `qualification_questions` NÃO ganha grant: grava pelo RPC
-- update_tenant_qualification_questions, que valida item a item (20260927150100).
-- Quem grava continua decidido pela policy "Owners admins manage tenant
-- nina_settings": agent e viewer não alcançam a linha.
--
-- DEFAULT 'pro' (effort medium, nina-orchestrator:3093): seed_tenant_defaults
-- não passa ai_model_mode, então tenant novo herda este default.
-- ============================================================================
create or replace view public.nina_settings_public
with (security_invoker = true)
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
    -- B6.2
    followup_enabled,
    followup_delay_hours,
    followup_max_attempts,
    qualification_questions
   from public.nina_settings
  where is_tenant_member(tenant_id);

grant update (ai_model_mode, followup_enabled, followup_delay_hours, followup_max_attempts)
  on public.nina_settings to authenticated;

alter table public.nina_settings alter column ai_model_mode set default 'pro';
