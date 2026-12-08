-- ============================================================================
-- D03 (a) · passo e — migration 2 (NÃO aditiva): saem os únicos GLOBAIS
-- ============================================================================
-- Os únicos POR EMPRESA entraram na migration 1 (20261110060000):
--   messages_tenant_whatsapp_message_id_key  (tenant_id, whatsapp_message_id) where not null
--   webhook_events_tenant_provider_event_key (tenant_id, provider, event_id) nulls not distinct
-- e o código que usa o único novo (webhook-events.ts: onConflict 'tenant_id,provider,event_id')
-- foi publicado ANTES desta migration (republicação conjunta de 10/11). Com os globais no lugar,
-- o mesmo id de mensagem em duas empresas faria a 2ª ser recusada como duplicata.
--
-- BACKUP das definições (lidas no banco em 10/11, antes desta migration), para voltar se preciso:
--   CREATE UNIQUE INDEX messages_whatsapp_message_id_unique ON public.messages
--     USING btree (whatsapp_message_id) WHERE (whatsapp_message_id IS NOT NULL);
--     (índice solto, sem constraint; criado em 20251209220339)
--   ALTER TABLE public.webhook_events ADD CONSTRAINT webhook_events_provider_event_id_key
--     UNIQUE (provider, event_id);
--     (constraint; criada em 20261106234500)
--
-- Nenhum código usa os globais em onConflict (grep em functions, scripts e src, 10/11).
-- A deduplicação de `messages` continua por INSERT + 23505, agora pelo único por empresa.
-- ============================================================================

drop index if exists public.messages_whatsapp_message_id_unique;

alter table public.webhook_events
  drop constraint if exists webhook_events_provider_event_id_key;
