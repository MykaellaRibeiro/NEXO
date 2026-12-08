-- ============================================================================
-- Remove os triggers HTTP auto_start_* e suas funções
-- ============================================================================
-- POR QUE ELAS MORRERAM
--
-- Eram caminho paralelo que nunca funcionou. O caminho real de drenagem das
-- filas é a cadeia de fetch direto entre Edge Functions, que já está em uso e
-- se autentica com a service role key:
--
--   whatsapp-webhook / zapi-webhook  → insere em message_grouping_queue
--                                     → chama message-grouper
--   message-grouper                  → insere em nina_processing_queue
--                                     → chama nina-orchestrator
--   nina-orchestrator                → insere em send_queue
--                                     → chama whatsapp-sender
--
-- Os triggers faziam a mesma coisa por fora, chamando as Edge Functions
-- trigger-nina-orchestrator e trigger-whatsapp-sender — que não tinham nenhum
-- outro chamador no repo. Nunca dispararam de verdade: a URL vinha com o
-- literal 'SEU_PROJECT_REF' desde que o script foi escrito, e as funções alvo
-- exigem `Authorization: Bearer <service_role_key>` (_shared/auth.ts:34), header
-- que um trigger do Postgres não envia.
--
-- Consertar a URL (o que a migration 20260819120000 fez) teria ressuscitado o
-- caminho morto: cada mensagem passaria a gerar DUAS chamadas concorrentes à
-- mesma Edge Function. Por isso a remoção vem aqui, em migration própria, e a
-- 20260819120000 não é editada — ela já rodou no banco de construção.
--
-- A falta de retry (se a Edge Function morre no meio, a linha fica na fila e
-- ninguém a reclama) NÃO é argumento a favor do trigger: ele dispara uma vez no
-- insert e também não tem retry. É requisito do Passo 7 — varredor com claim
-- atômico sobre as três filas.
--
-- As extensões `http` e `pg_net`, criadas pela 20260819120000, ficam. O cron do
-- Passo 7 provavelmente vai usar pg_net. Registrado na lista "fora do escopo".
-- ============================================================================

DROP TRIGGER IF EXISTS trigger_auto_start_nina_orchestrator ON public.nina_processing_queue;
DROP TRIGGER IF EXISTS trigger_auto_start_whatsapp_sender ON public.send_queue;

DROP FUNCTION IF EXISTS public.auto_start_nina_orchestrator();
DROP FUNCTION IF EXISTS public.auto_start_whatsapp_sender();
