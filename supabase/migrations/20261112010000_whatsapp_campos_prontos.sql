-- Codex R5 item 14 (tech lead, 12/11): a tela baixava `whatsapp_phone_number_id` e
-- `whatsapp_number` COMPLETOS só para saber se existem e mostrar o final. Campos prontos,
-- ADITIVOS, onde a tela lê:
--
--   nina_settings (owner/admin, pela RLS da tabela; grant por coluna a authenticated):
--     tem_whatsapp_phone_number_id  boolean  gerada: phone_number_id preenchido
--     whatsapp_numero_final         text     gerada: os 4 últimos DÍGITOS de whatsapp_number
--                                             (nulo sem número) — o mesmo padrão dos tem_*
--   nina_settings_public (todo membro), no FIM da view:
--     tem_whatsapp_phone_number_id  boolean
--     whatsapp_numero_final         text     só para owner/admin (has_tenant_role de quem lê);
--                                             null para agent e viewer
--
-- O REVOKE de SELECT de `whatsapp_number`/`whatsapp_phone_number_id` NÃO entra aqui: hoje duas
-- telas ainda leem o valor completo (grep de 12/11) —
--   - src/components/settings/ApiSettings.tsx:59/:270/:382 (a sessão D troca para os campos acima);
--   - src/components/OnboardingWizard.tsx:399/:454/:712 lê o phone_number_id só para REGRAVÁ-LO
--     no save (o campo não tem tela). Revogar antes de tirar isso quebraria o carregamento do
--     assistente e o save gravaria null por cima do phone_number_id da empresa.
-- Além disso a própria view ainda expõe `whatsapp_phone_number_id` e `whatsapp_number` a todo
-- membro; tirá-los exige recriar a view (drop + create). Registrado no §8.
--
-- View recriada IGUAL à de antes (pg_get_viewdef de 12/11, md5 60fb56020563943f691c4686591f159a,
-- 46 colunas, security_invoker=false) + 2 colunas no fim; grants da view ficam. Para voltar:
-- recriar sem as 2 últimas (drop + create + grant select a authenticated) e
-- `alter table public.nina_settings drop column tem_whatsapp_phone_number_id, drop column whatsapp_numero_final`.
alter table public.nina_settings
  add column if not exists tem_whatsapp_phone_number_id boolean
    generated always as (coalesce(whatsapp_phone_number_id, '') <> '') stored,
  add column if not exists whatsapp_numero_final text
    generated always as (nullif(right(regexp_replace(coalesce(whatsapp_number, ''), '\D', '', 'g'), 4), '')) stored;

grant select (tem_whatsapp_phone_number_id, whatsapp_numero_final) on public.nina_settings to authenticated;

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
    whatsapp_number,
    agent_profile,
    agent_tested_at,
    whatsapp_connected_at,
    tem_whatsapp_phone_number_id,
    CASE WHEN has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]) THEN whatsapp_numero_final END AS whatsapp_numero_final
   FROM nina_settings
  WHERE is_tenant_member(tenant_id);
