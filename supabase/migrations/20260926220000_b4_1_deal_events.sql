-- ============================================================================
-- B4.1 passo 1 — `deal_events`: o que mudou no negócio, quem mudou e quando.
--
-- Cinco campos são registrados: owner_id, title, value, priority, tags. Etapa
-- NÃO entra aqui — já tem `deal_stage_history` (registrar_entrada_em_estagio).
--
-- Quem escreve é SÓ o trigger. `authenticated` tem SELECT e nada mais: evento
-- digitado pelo cliente não é histórico.
-- ============================================================================

create table if not exists public.deal_events (
  id            uuid        primary key default gen_random_uuid(),
  tenant_id     uuid        not null,
  deal_id       uuid        not null,
  field         text        not null
                check (field in ('owner_id', 'title', 'value', 'priority', 'tags')),
  old_value     jsonb,
  new_value     jsonb,
  -- auth.uid() de quem fez o UPDATE. NULL = sistema (service_role, cron, SQL
  -- sem JWT).
  actor_user_id uuid,
  created_at    timestamptz not null default now(),
  -- FK composta: o evento não existe em tenant diferente do deal.
  constraint deal_events_deal_tenant_fkey
    foreign key (deal_id, tenant_id) references public.deals (id, tenant_id) on delete cascade
);

create index if not exists deal_events_tenant_deal_created_idx
  on public.deal_events (tenant_id, deal_id, created_at desc);

comment on table public.deal_events is
  'B4.1: uma linha por campo alterado em deals (owner_id, title, value, priority, tags). '
  'Escrita só pelo trigger trg_deal_events; authenticated só lê, filtrado por is_tenant_member.';
comment on column public.deal_events.actor_user_id is
  'auth.uid() de quem alterou; NULL = sistema.';

alter table public.deal_events enable row level security;

revoke all on table public.deal_events from public, anon, authenticated;
grant select on table public.deal_events to authenticated;

drop policy if exists deal_events_select_do_tenant on public.deal_events;
create policy deal_events_select_do_tenant
  on public.deal_events
  for select
  to authenticated
  using (public.is_tenant_member(tenant_id));

-- ----------------------------------------------------------------------------
-- Trigger. SECURITY DEFINER: BYPASSA A RLS de deal_events para poder gravar
-- (authenticated não tem INSERT). O tenant do evento é o `NEW.tenant_id` do
-- próprio deal, e a FK composta garante o par.
--
-- `UPDATE OF` só as cinco colunas: o UPDATE aninhado de
-- registrar_entrada_em_estagio (stage_entered_at) não dispara este trigger.
-- `UPDATE OF` também dispara quando a coluna está na statement com o mesmo
-- valor — o `is distinct from` por campo é que decide se vira linha.
-- ----------------------------------------------------------------------------
create or replace function public.registrar_deal_event()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.deal_events (tenant_id, deal_id, field, old_value, new_value, actor_user_id)
  select NEW.tenant_id, NEW.id, f.field, f.old_value, f.new_value, auth.uid()
    from (values
      ('owner_id', OLD.owner_id is distinct from NEW.owner_id, to_jsonb(OLD.owner_id), to_jsonb(NEW.owner_id)),
      ('title',    OLD.title    is distinct from NEW.title,    to_jsonb(OLD.title),    to_jsonb(NEW.title)),
      ('value',    OLD.value    is distinct from NEW.value,    to_jsonb(OLD.value),    to_jsonb(NEW.value)),
      ('priority', OLD.priority is distinct from NEW.priority, to_jsonb(OLD.priority), to_jsonb(NEW.priority)),
      ('tags',     OLD.tags     is distinct from NEW.tags,     to_jsonb(OLD.tags),     to_jsonb(NEW.tags))
    ) as f(field, changed, old_value, new_value)
   where f.changed;

  return null;  -- AFTER trigger: o retorno é ignorado.
end;
$$;

revoke all on function public.registrar_deal_event() from public, anon, authenticated;

drop trigger if exists trg_deal_events on public.deals;
create trigger trg_deal_events
  after update of owner_id, title, value, priority, tags on public.deals
  for each row
  execute function public.registrar_deal_event();
