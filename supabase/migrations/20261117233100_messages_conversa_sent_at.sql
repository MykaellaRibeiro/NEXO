-- Desempenho (auditoria de 17/11, item 5): índice de `messages` por conversa, `sent_at` e `id`.
--
-- Quem lê assim: a lista de conversas (`src/services/api.ts`, `ultima:messages(content)` ordenada
-- por `sent_at desc, id desc`, limit 1, uma vez por conversa da página) e a página de mensagens do
-- chat (mesma ordem). EXPLAIN de 17/11 na id-38: a lista levava 149 ms, 114 ms deles na `ultima`
-- (Index Scan em idx_messages_conversation_id + Sort, 2,3 ms × 50). Com este índice a `ultima`
-- vira uma leitura de índice com Limit 1.
--
-- Um comando só e CONCURRENTLY: não trava a escrita em `messages` enquanto cria.
create index concurrently if not exists messages_conversation_sent_at_id_idx
  on public.messages (conversation_id, sent_at desc, id desc);
