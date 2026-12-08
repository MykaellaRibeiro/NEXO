-- Contratos 20 e 22 do front novo (tech lead, 11/11): 2 colunas ADITIVAS em nina_settings.
-- Só leitura; quem grava fica para as Edges depois do Codex (nenhum UPDATE de
-- authenticated nestas colunas).
--
--   playbook_raw          text         leitura owner/admin
--   whatsapp_connected_at timestamptz  leitura de todo membro
--
-- Como a leitura já funciona em nina_settings (conferido em 11/11):
--   - a RLS de SELECT da tabela libera a linha só para owner/admin
--     ("Owners admins read tenant nina_settings"), e authenticated lê por COLUNA (sem
--     SELECT de tabela desde a W06) → grant por coluna dá playbook_raw e
--     whatsapp_connected_at a owner/admin, e a ninguém mais pela tabela;
--   - agent/viewer leem pela view `nina_settings_public` (security_invoker=false, dono
--     postgres, filtro is_tenant_member) → whatsapp_connected_at entra no FIM da view;
--     playbook_raw NÃO entra.
-- Observação: authenticated tem INSERT de TABELA em nina_settings (de antes; owner/admin
-- pela RLS, uma linha por empresa pelo único em tenant_id), que cobre colunas novas. A
-- linha de cada empresa já existe (seed), então na prática ninguém grava por aí.
--
-- A view é recriada IGUAL à de antes (pg_get_viewdef de 11/11) + a coluna nova no fim;
-- grants da view ficam. Backup da definição de antes: fora do repo,
-- nexo-dumps\S8-133-135-NS-2026-11-11\policies-grants-view-cron-antes.json. Para voltar:
-- recriar a view sem a última coluna (drop + create, com o grant select a authenticated)
-- e `alter table public.nina_settings drop column playbook_raw, drop column whatsapp_connected_at`.
alter table public.nina_settings
  add column if not exists playbook_raw text,
  add column if not exists whatsapp_connected_at timestamptz;

grant select (playbook_raw, whatsapp_connected_at) on public.nina_settings to authenticated;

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
    whatsapp_connected_at
   FROM nina_settings
  WHERE is_tenant_member(tenant_id);
