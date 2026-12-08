-- Lentidão (medição de 11/11, item 5): remove índices de `messages` que nunca foram usados.
--
-- Cada índice pesa em TODO insert/update de `messages` (tabela de 154 MB, 9 índices).
-- Leituras desde o reset das estatísticas (10/11 18:51Z), conferidas em 11/11 antes de remover:
--   idx_messages_status               0 leituras  (792 kB)
--   idx_messages_whatsapp_message_id  0 leituras  (4072 kB) — repetido pelo único por empresa
--                                      messages_tenant_whatsapp_message_id_key (D03)
--   idx_messages_sent_at              20 leituras — NÃO removido: passou a ser usado entre a
--                                      medição e esta migration.
--
-- BACKUP das definições (para voltar):
--   CREATE INDEX idx_messages_status ON public.messages USING btree (status);
--   CREATE INDEX idx_messages_whatsapp_message_id ON public.messages USING btree (whatsapp_message_id);
-- (criados em 20251126124558:143-146)
--
-- NA PRODUÇÃO foram removidos ANTES desta migration com DROP INDEX CONCURRENTLY (fora de
-- transação, sem travar escrita); aqui fica `if exists`.
drop index if exists public.idx_messages_status;
drop index if exists public.idx_messages_whatsapp_message_id;
