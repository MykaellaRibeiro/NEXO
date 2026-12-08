-- Lentidão (medição de 11/11, item 3): índice para a `atendimento_diario_ia`.
--
-- A RPC conta, por dia, os contatos atendidos pela IA (`messages` do tenant com
-- `from_type = 'nina'`). O plano cruzava `idx_messages_tenant_id` com `idx_messages_from_type`
-- e lia as linhas inteiras de `messages` (média 718 ms, máx 2,1 s no dia medido). Com
-- (tenant_id, from_type, sent_at) INCLUDE (conversation_id) o filtro, a data e a junção saem
-- do índice.
--
-- NA PRODUÇÃO foi criado ANTES desta migration com CREATE INDEX CONCURRENTLY, mesmo nome;
-- aqui fica `if not exists` para um banco novo montado das migrations.
create index if not exists messages_tenant_from_type_sent_at_idx
  on public.messages (tenant_id, from_type, sent_at) include (conversation_id);
