-- Desempenho (auditoria de 17/11, item 5): índice de `messages` por conversa e `created_at`.
--
-- Quem lê assim: o histórico da IA (`nina-orchestrator/index.ts:660-663`, 40 mensagens por
-- `created_at desc`) e a `inicio_da_primeira_resposta` (última mensagem até o handoff, 1ª do
-- lead depois dele). Hoje o plano usa `idx_messages_conversation_id` e ordena depois (0,3 ms na
-- maior conversa, 204 mensagens, em 17/11); o índice tira a ordenação quando as conversas crescerem.
--
-- Um comando só e CONCURRENTLY: não trava a escrita em `messages` enquanto cria.
create index concurrently if not exists messages_conversation_created_at_idx
  on public.messages (conversation_id, created_at desc);
