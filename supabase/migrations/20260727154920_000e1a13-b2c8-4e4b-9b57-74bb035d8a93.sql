
-- 1) Restringir SELECT em nina_settings a owner/admin do tenant
DROP POLICY IF EXISTS "Members read tenant nina_settings" ON public.nina_settings;

-- Owner/admin ALL policy já cobre leitura completa (inclui secrets).
-- Criar view segura sem colunas sensíveis para membros comuns.
DROP VIEW IF EXISTS public.nina_settings_public;
CREATE VIEW public.nina_settings_public AS
SELECT
  id, tenant_id, user_id,
  is_active, auto_response_enabled, adaptive_response_enabled,
  message_breaking_enabled, response_delay_min, response_delay_max,
  timezone, business_hours_start, business_hours_end, business_days,
  async_booking_enabled, route_all_to_receiver_enabled,
  company_name, sdr_name, ai_model_mode,
  audio_response_enabled, ai_scheduling_enabled,
  whatsapp_provider, whatsapp_phone_number_id, whatsapp_business_account_id,
  zapi_instance_id, zapi_webhook_url,
  elevenlabs_voice_id, elevenlabs_model, elevenlabs_stability,
  elevenlabs_similarity_boost, elevenlabs_style, elevenlabs_speaker_boost,
  elevenlabs_speed, elevenlabs_use_platform_account,
  created_at, updated_at
FROM public.nina_settings
WHERE public.is_tenant_member(tenant_id);

GRANT SELECT ON public.nina_settings_public TO authenticated;
ALTER VIEW public.nina_settings_public SET (security_invoker = true);

-- 2) Revogar EXECUTE em funções SECURITY DEFINER internas (gatilhos e fila)
REVOKE EXECUTE ON FUNCTION public.auto_create_deal_on_contact() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.create_deal_for_new_contact() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.prevent_role_self_assignment() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.set_tenant_id_from_user() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.update_conversation_last_message() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.update_updated_at_column() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_message_processing_batch(integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_nina_processing_batch(integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_send_queue_batch(integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cleanup_processed_message_queue() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cleanup_processed_queues() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.update_client_memory(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.update_conversation_state(uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_or_create_conversation_state(uuid) FROM PUBLIC, anon, authenticated;
