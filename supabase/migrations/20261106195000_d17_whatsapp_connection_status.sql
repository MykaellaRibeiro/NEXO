-- ============================================================================
-- D17 (backend do Passo 1 do onboarding) · item 3 do pedido · PLANO §8 item 16
-- nina_settings.whatsapp_connection_status, gravado pela Edge `whatsapp-connect`
-- ============================================================================
-- ADITIVA: coluna nova com default; nada apagado nem renomeado.
--
-- Quem grava: so a `whatsapp-connect` (service_role), com o mesmo `status` que
-- ela devolve em `start`, `status`, `pairing_code` e `disconnect` quando a
-- Evolution foi consultada. Ninguem mais escreve: se a conexao cair sem
-- ninguem chamar a Edge, o valor fica velho (registrado no PLANO §8).
--
-- VIEW: `create or replace` com as colunas de hoje NA MESMA ORDEM e a nova no
-- fim. O front antigo le a view por nome; nada muda para ele. `create or
-- replace` mantem o ACL e o `security_invoker = false` de 20260927200200. A
-- lista abaixo e a definicao viva em producao (pg_get_viewdef, 06/11).
-- ============================================================================

alter table public.nina_settings
  add column whatsapp_connection_status text not null default 'disconnected'
  constraint nina_settings_whatsapp_connection_status_check
  check (whatsapp_connection_status in ('disconnected', 'connecting', 'connected'));

comment on column public.nina_settings.whatsapp_connection_status is
  'Estado da conexao Evolution como a whatsapp-connect o viu na ultima chamada (start/status/pairing_code/disconnect). Fica velho se a conexao cair sem ninguem chamar a Edge.';

create or replace view public.nina_settings_public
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
    qualification_questions,
    whatsapp_connection_status
from public.nina_settings
where is_tenant_member(tenant_id);
