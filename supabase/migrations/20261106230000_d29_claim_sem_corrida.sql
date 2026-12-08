-- ============================================================================
-- D29 · claim_due_catalog_sources sem corrida com o manual
-- ============================================================================
-- Antes (20261106210000): o claim filtrava só `last_sync_status <> 'running'`.
-- O manual grava o run ANTES de marcar a fonte como `running`; um claim no meio
-- disso inseria o run, batia no índice único (23505) e derrubava o claim de
-- TODAS as empresas da rodada.
-- Agora:
--  * pula empresa que já tem run `running`;
--  * insere o run com `on conflict do nothing` (o índice único parcial decide);
--  * marca `running` e devolve SÓ as fontes cujo run este claim criou.
-- Só a função. Grants iguais (só service_role).
-- ============================================================================

create or replace function public.claim_due_catalog_sources(p_limit int)
returns setof public.catalog_sources
language plpgsql
volatile
security definer
set search_path = public
as $$
begin
  perform public.release_stale_catalog_syncs(null);

  return query
  with due as (
    select s.id, s.tenant_id
      from public.catalog_sources s
     where s.enabled
       and s.next_sync_at <= now()
       and s.last_sync_status <> 'running'
       and not exists (select 1 from public.catalog_sync_runs r
                        where r.tenant_id = s.tenant_id and r.status = 'running')
     order by s.next_sync_at
     limit p_limit
       for update skip locked
  ),
  runs as (
    insert into public.catalog_sync_runs (tenant_id, triggered_by)
    select d.tenant_id, 'cron' from due d
    on conflict (tenant_id) where status = 'running' do nothing
    returning tenant_id
  ),
  claimed as (
    update public.catalog_sources s
       set last_sync_status = 'running'
      from runs r
     where s.tenant_id = r.tenant_id
    returning s.*
  )
  select * from claimed;
end;
$$;

revoke all on function public.claim_due_catalog_sources(int) from public, anon, authenticated;
grant execute on function public.claim_due_catalog_sources(int) to service_role;
