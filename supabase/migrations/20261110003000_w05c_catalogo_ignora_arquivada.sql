-- ============================================================================
-- W05 (parte B) · claim_due_catalog_sources ignora empresa arquivada
-- ============================================================================
-- O cron do catálogo (`catalog-sync`, porta do cron) pega a fila por esta função.
-- Filtrar DEPOIS, na Edge, seria tarde: o claim já teria gravado o run `cron` e
-- marcado a fonte `running`. O filtro entra no `due`: fonte de empresa com
-- `tenants.deleted_at` não nulo não é reivindicada.
--
-- Única mudança em relação a 20261106230000 (D29, igual ao que está no ar: md5 do
-- corpo conferido em 09/11): o `and exists (... t.deleted_at is null)`. EXISTS e
-- não JOIN, para o `for update skip locked` continuar travando só `catalog_sources`.
-- Grants iguais (só service_role).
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
       and exists (select 1 from public.tenants t
                    where t.id = s.tenant_id and t.deleted_at is null)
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
