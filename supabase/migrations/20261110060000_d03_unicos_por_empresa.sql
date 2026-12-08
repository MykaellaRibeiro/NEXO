-- ============================================================================
-- D03 (a) · passo b — únicos POR EMPRESA (só aditivo)
-- ============================================================================
-- Hoje a deduplicação é GLOBAL: `webhook_events` UNIQUE (provider, event_id)
-- (20261106234500, linha 26) e `messages_whatsapp_message_id_unique` (20251209220339).
-- O mesmo id de mensagem em duas empresas faria a 2ª ser tratada como duplicata e
-- não gravar. Esta migration só ACRESCENTA os únicos por empresa; os antigos saem
-- na migration 2 (não aditiva), depois do código publicado.
--
-- `messages`: o índice tem o mesmo filtro do antigo (`whatsapp_message_id is not
-- null`). Na produção ele foi criado ANTES desta migration com `CREATE UNIQUE INDEX
-- CONCURRENTLY` (fora de transação, mesmo nome); aqui fica `if not exists`, para um
-- banco novo montado das migrations ter o mesmo índice.
--
-- `webhook_events`: `nulls not distinct` porque `tenant_id` é anulável na tabela
-- (hoje 0 linhas nulas): linha sem empresa continua com um só registro por evento.
-- ============================================================================

create unique index if not exists messages_tenant_whatsapp_message_id_key
  on public.messages (tenant_id, whatsapp_message_id)
  where whatsapp_message_id is not null;

alter table public.webhook_events
  add constraint webhook_events_tenant_provider_event_key
  unique nulls not distinct (tenant_id, provider, event_id);
