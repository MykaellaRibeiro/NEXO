-- e58: backup da junção das conversas ativas duplicadas do mesmo contato (18/11).
--
-- A junção (feita à parte, numa transação, depois da correção dos webhooks da sessão B)
-- reponta as linhas filhas (messages, notes, conversation_transfers, nina_processing_queue,
-- send_queue, nina_stage_decision_log, notifications) da conversa que fecha para a que fica,
-- fecha as outras (is_active=false, metadata.juntada_em) e ajusta a que fica. Esta tabela
-- guarda LINHA A LINHA o que mudou, para desfazer:
--   tabela/linha/de/para  linha filha que mudou de conversa (de -> para);
--   tabela='conversations' a conversa fechada (de = ela, para = a que ficou) e a que ficou
--                          (de = para = ela), com os valores de antes em `antes`.
--
-- Só o servidor lê: RLS ligada, sem policy, sem acesso para anon e authenticated.
-- Temporária: apagar depois que a junção estiver conferida (§8 191).

create table public.e58_juntada_mapa (
  tabela     text        not null,
  linha      uuid        not null,
  de         uuid        not null,
  para       uuid        not null,
  tenant_id  uuid        not null,
  antes      jsonb,
  juntado_em timestamptz not null default now(),
  primary key (tabela, linha)
);

alter table public.e58_juntada_mapa enable row level security;
revoke all on table public.e58_juntada_mapa from public, anon, authenticated;
