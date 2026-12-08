-- ============================================================================
-- D03 · webhook_events (docs/05-BACKEND.md §2) + limpeza diária
-- ============================================================================
-- 1 mensagem recebida = 1 linha, gravada pelos 3 webhooks (evolution, zapi,
-- cloud_api) ANTES de processar, por `_shared/webhook-events.ts`.
-- Único (provider, event_id): o reenvio do provedor bate no único. O webhook só
-- pula o reenvio se a linha já tem `processed_at`; vazio = processa de novo.
-- Substitui a `zapi_webhook_log` (que guardava o payload cru): a Z-API para de
-- gravar nela; o DROP dela fica para a D40 (regra 10).
--
-- `payload` é o RESUMO (tipo, instância, horário do provedor): nunca texto,
-- telefone, mídia/base64, header ou segredo — quem monta é `resumoEvento`.
--
-- Só service_role escreve e lê: RLS ligado SEM policy e sem grant para
-- anon/authenticated (BACKEND §3: ninguém).
-- ============================================================================

create table public.webhook_events (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid references public.tenants(id) on delete cascade,
  provider      text not null check (provider in ('evolution', 'zapi', 'cloud_api')),
  event_id      text not null,
  payload       jsonb not null default '{}'::jsonb,
  received_at   timestamptz not null default now(),
  processed_at  timestamptz,
  error         text,
  constraint webhook_events_provider_event_id_key unique (provider, event_id)
);

create index webhook_events_received_at_idx on public.webhook_events (received_at);
create index webhook_events_tenant_id_idx on public.webhook_events (tenant_id);

alter table public.webhook_events enable row level security;
revoke all on public.webhook_events from anon, authenticated;

comment on table public.webhook_events is
  'D03: 1 linha por mensagem recebida (evolution, zapi, cloud_api), gravada antes de processar; unico (provider, event_id). Payload = resumo sem texto/telefone/midia/segredo. Limpeza diaria: mais de 30 dias (cron cleanup_webhook_events). Sem policy: so service_role.';

-- ----------------------------------------------------------------------------
-- Limpeza diária às 06:00Z (03:00 em Brasília): SQL puro, sem HTTP e sem segredo.
-- ----------------------------------------------------------------------------
select cron.unschedule('cleanup_webhook_events')
where exists (select 1 from cron.job where jobname = 'cleanup_webhook_events');

select cron.schedule(
  'cleanup_webhook_events',
  '0 6 * * *',
  $cmd$delete from public.webhook_events where received_at < now() - interval '30 days'$cmd$
);
