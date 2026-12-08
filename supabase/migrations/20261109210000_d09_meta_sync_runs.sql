-- D09 · meta_sync_runs: uma linha por rodada da `meta-ads-sync` que passou da guarda
-- de intervalo (`nina_settings.meta_sync_last_attempt_at`). Responde "rodou? deu
-- certo? por quê?" sem abrir log (BACKEND §123).
--
-- Quem escreve: só a `meta-ads-sync` (service_role), com falha aberta (se gravar
-- aqui falhar, a sync segue). Ninguém escreve pela API. Membro do tenant lê.
--
-- `warnings`: só campos que identificam a falha (etapa, tipo, http, código, degrau
-- do limit, motivo). Nunca o corpo nem a `error.message` da Meta, que ecoam o que
-- receberam (inclusive token). `error_message` é código NOSSO, não texto da Meta.
--
-- `running` com mais de 15 min (a function caiu ou o gateway cortou) a própria
-- `meta-ads-sync` fecha como `error`/`interrompida` antes de abrir a próxima, para
-- o único parcial de `running` não travar o tenant.

create table public.meta_sync_runs (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants (id) on delete cascade,
  ad_account_id text not null,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz null,
  status        text not null default 'running'
                check (status in ('running', 'ok', 'partial', 'error')),
  triggered_by  text not null check (triggered_by in ('cron', 'manual')),
  campaigns     int null,
  ads           int null,
  warnings      jsonb not null default '[]'::jsonb,
  error_message text null check (error_message is null or length(error_message) <= 120)
);

create unique index meta_sync_runs_um_running_por_tenant
  on public.meta_sync_runs (tenant_id) where status = 'running';

create index meta_sync_runs_tenant_started
  on public.meta_sync_runs (tenant_id, started_at desc);

alter table public.meta_sync_runs enable row level security;
revoke all on public.meta_sync_runs from anon;
revoke insert, update, delete, truncate on public.meta_sync_runs from authenticated;

create policy "Members read tenant meta_sync_runs" on public.meta_sync_runs
  for select to authenticated
  using (public.is_tenant_member(tenant_id));
