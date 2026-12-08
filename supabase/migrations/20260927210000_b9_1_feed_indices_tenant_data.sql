-- ============================================================================
-- B9.1 — tenant_activity_feed: indice (tenant_id, data) nas cinco fontes.
--
-- O feed (20260927100000) filtra cada fonte por `tenant_id = p_tenant_id` e o
-- UNION por `occurred_at >= p_desde`; o Postgres empurra esse filtro para cada
-- ramo. Os indices que existiam poem deal_id / conversation_id / contact_id
-- ENTRE o tenant e a data (feitos para a timeline por contato), entao nao servem
-- para "tudo do tenant a partir de X" — conferido em pg_indexes antes desta
-- migration: nenhum (tenant_id, data) nas cinco.
--
-- A data e a MESMA expressao que o feed usa como occurred_at em cada fonte. Em
-- deal_activities ela e `coalesce(completed_at, scheduled_at, created_at)`, entao
-- o indice e de expressao; se o feed mudar a expressao, este indice para de
-- servir e tem que mudar junto.
--
-- Sem CONCURRENTLY: a migration roda em transacao, e as tabelas tem centenas de
-- linhas (medido: 239 em deal_stage_history, a maior).
-- ============================================================================

create index if not exists notes_tenant_created_idx
  on public.notes (tenant_id, created_at desc);

create index if not exists deal_activities_tenant_occurred_idx
  on public.deal_activities (tenant_id, (coalesce(completed_at, scheduled_at, created_at)) desc);

create index if not exists deal_stage_history_tenant_entered_idx
  on public.deal_stage_history (tenant_id, entered_at desc);

create index if not exists deal_events_tenant_created_idx
  on public.deal_events (tenant_id, created_at desc);

create index if not exists conversation_transfers_tenant_created_idx
  on public.conversation_transfers (tenant_id, created_at desc);
