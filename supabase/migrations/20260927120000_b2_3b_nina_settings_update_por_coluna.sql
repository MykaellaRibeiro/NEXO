-- ============================================================================
-- B2.3b (1/3) — nina_settings: UPDATE só nas colunas que o front grava.
--
-- A BRECHA: `GRANT ... UPDATE ON nina_settings TO authenticated` na tabela
-- inteira (20260714152224:92). A policy "Owners admins manage tenant
-- nina_settings" escolhe a LINHA, não a coluna: um admin grava
-- `meta_sync_last_attempt_at` (e trava ou destrava a guarda de 15min da sync),
-- `meta_ad_account_id` (passando por cima do `claim_meta_ad_account`, que é a
-- escolha definitiva da conta — invariante 14), `meta_access_token`, `tenant_id`.
--
-- REVOKE DE TABELA + GRANT POR COLUNA, nessa ordem: REVOKE por coluna é no-op
-- enquanto existe o GRANT de tabela (medido em 08/09, 20260908170000:6-8).
--
-- A LISTA é a união do que o front manda em UPDATE direto, conferida no código:
--   OnboardingWizard.tsx:655-706  company_name, sdr_name, whatsapp_provider,
--     whatsapp_phone_number_id, whatsapp_business_account_id, zapi_instance_id,
--     zapi_token, zapi_client_token, evolution_base_url, evolution_instance_name,
--     evolution_api_key, system_prompt_override, timezone, business_hours_start,
--     business_hours_end, business_days, is_active, auto_response_enabled
--   AgentSettings.tsx:207,251     + message_breaking_enabled, ai_scheduling_enabled,
--     updated_at
--   ApiSettings.tsx:391-417       + zapi_webhook_url
-- `is_active` fica porque o wizard (zona vermelha) grava `true` no fim; fora
-- dele quem escreve é `set_ai_paused`. O resto (ai_model_mode, followup_*,
-- mensagens padrão, conta Meta) é escrito por RPC SECURITY DEFINER, que roda
-- como dona da tabela e não depende deste grant.
--
-- FICAM FORA (só backend): id, tenant_id, user_id, created_at,
-- meta_sync_last_attempt_at, meta_ad_account_id, meta_access_token,
-- whatsapp_access_token, whatsapp_verify_token, evolution_webhook_secret,
-- elevenlabs_*, e as colunas de comportamento que só as RPCs gravam.
--
-- COLUNA NOVA que o front grave em UPDATE direto precisa entrar aqui por
-- migration (AGENTS.md). Sem isso o PostgREST responde 42501 e o save quebra.
--
-- SELECT e INSERT não mudam neste passo. `service_role` tem grant próprio.
-- ============================================================================
revoke update on public.nina_settings from authenticated;

grant update (
  company_name,
  sdr_name,
  whatsapp_provider,
  whatsapp_phone_number_id,
  whatsapp_business_account_id,
  zapi_instance_id,
  zapi_token,
  zapi_client_token,
  zapi_webhook_url,
  evolution_base_url,
  evolution_instance_name,
  evolution_api_key,
  system_prompt_override,
  timezone,
  business_hours_start,
  business_hours_end,
  business_days,
  is_active,
  auto_response_enabled,
  message_breaking_enabled,
  ai_scheduling_enabled,
  updated_at
) on public.nina_settings to authenticated;
