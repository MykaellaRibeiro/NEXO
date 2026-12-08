-- ============================================================================
-- D28 · catalog-sync manual e teste (docs/05-BACKEND.md §2.5, §4.4, §5)
-- ============================================================================
-- Só funções (nenhuma tabela, coluna ou policy muda):
--  1. save_catalog_source: corpo da 20261104130000 + trava por empresa
--     (advisory lock), §8 item 10.
--  2. release_stale_catalog_syncs: `running` com mais de 15 min vira `error`,
--     §8 item 9.
--  3. claim_due_catalog_sources: o claim da D27, depois de liberar as travadas.
--  4. apply_catalog_sync: grava a lista mapeada pela Edge numa transação, com
--     a trava de 50% antes de qualquer escrita.
--  5. finish_catalog_sync: fecha o run e atualiza a fonte.
-- 2 a 5 só para service_role (quem chama é a Edge catalog-sync).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. save_catalog_source
-- ----------------------------------------------------------------------------
create or replace function public.save_catalog_source(p_tenant_id uuid, p_patch jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old      public.catalog_sources;
  v_url      text;
  v_path     text;
  v_map      jsonb;
  v_hname    text;
  v_hvalue   text;
  v_every    int;
  v_enabled  boolean;
  v_extra    text;
  v_campo    text;
begin
  if not public.has_tenant_role(p_tenant_id, array['owner']::tenant_role[]) then
    raise exception using errcode = 'P0001', message = 'forbidden',
      detail = 'Só o dono da conta configura o catálogo.';
  end if;

  -- D28 (§8 item 10): uma gravação por empresa de cada vez. Sem isto, duas
  -- criações simultâneas leem "não existe" e a parcial falha na validação
  -- antes do ON CONFLICT. A trava vale até o fim da transação.
  perform pg_advisory_xact_lock(hashtextextended('save_catalog_source:' || p_tenant_id::text, 0));

  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception using errcode = 'P0001', message = 'invalid_input',
      detail = 'Configuração do catálogo vazia ou em formato inválido.';
  end if;

  select k into v_extra
    from jsonb_object_keys(p_patch) k
   where k not in ('source_url', 'auth_header_name', 'auth_header_value', 'items_path',
                   'field_map', 'sync_every_minutes', 'enabled')
   limit 1;
  if v_extra is not null then
    raise exception using errcode = 'P0001', message = 'invalid_input',
      detail = format('Campo desconhecido: %s.', v_extra);
  end if;

  -- Lido só para VALIDAR o resultado do patch. Quem grava é o upsert abaixo,
  -- que no conflito volta a olhar a linha atual.
  select * into v_old from public.catalog_sources where tenant_id = p_tenant_id;

  v_url    := case when p_patch ? 'source_url'        then nullif(btrim(p_patch->>'source_url'), '')        else v_old.source_url end;
  v_path   := case when p_patch ? 'items_path'        then coalesce(btrim(p_patch->>'items_path'), '')      else coalesce(v_old.items_path, '') end;
  v_map    := case when p_patch ? 'field_map'         then p_patch->'field_map'                             else v_old.field_map end;
  v_hname  := case when p_patch ? 'auth_header_name'  then nullif(btrim(p_patch->>'auth_header_name'), '')  else v_old.auth_header_name end;
  v_hvalue := case when p_patch ? 'auth_header_value' then nullif(p_patch->>'auth_header_value', '')        else v_old.auth_header_value end;

  if v_url is null or v_url !~* '^https://' then
    raise exception using errcode = 'P0001', message = 'invalid_input',
      detail = 'Informe o endereço do catálogo começando com https://.';
  end if;

  if v_map is null or jsonb_typeof(v_map) <> 'object' then
    raise exception using errcode = 'P0001', message = 'invalid_input',
      detail = 'Informe onde estão o código, o nome e o preço de cada produto.';
  end if;
  foreach v_campo in array array['external_id', 'name', 'price'] loop
    if coalesce(btrim(v_map->>v_campo), '') = '' then
      raise exception using errcode = 'P0001', message = 'invalid_input',
        detail = format('Falta dizer onde está o campo obrigatório %s.', v_campo);
    end if;
  end loop;

  if p_patch ? 'sync_every_minutes' then
    if jsonb_typeof(p_patch->'sync_every_minutes') <> 'number'
       or (p_patch->>'sync_every_minutes')::numeric not between 30 and 1440 then
      raise exception using errcode = 'P0001', message = 'invalid_input',
        detail = 'O intervalo de sincronização deve ficar entre 30 e 1440 minutos.';
    end if;
    v_every := (p_patch->>'sync_every_minutes')::numeric::int;
  else
    v_every := coalesce(v_old.sync_every_minutes, 360);
  end if;

  if p_patch ? 'enabled' then
    if jsonb_typeof(p_patch->'enabled') <> 'boolean' then
      raise exception using errcode = 'P0001', message = 'invalid_input',
        detail = 'O campo enabled deve ser verdadeiro ou falso.';
    end if;
    v_enabled := (p_patch->>'enabled')::boolean;
  else
    v_enabled := coalesce(v_old.enabled, true);
  end if;

  insert into public.catalog_sources as cs
    (tenant_id, source_url, auth_header_name, auth_header_value, items_path,
     field_map, sync_every_minutes, enabled, next_sync_at)
  values
    (p_tenant_id, v_url, v_hname, v_hvalue, v_path, v_map, v_every, v_enabled, now())
  on conflict (tenant_id) do update
     set source_url         = case when p_patch ? 'source_url'         then excluded.source_url         else cs.source_url end,
         auth_header_name   = case when p_patch ? 'auth_header_name'   then excluded.auth_header_name   else cs.auth_header_name end,
         auth_header_value  = case when p_patch ? 'auth_header_value'  then excluded.auth_header_value  else cs.auth_header_value end,
         items_path         = case when p_patch ? 'items_path'         then excluded.items_path         else cs.items_path end,
         field_map          = case when p_patch ? 'field_map'          then excluded.field_map          else cs.field_map end,
         sync_every_minutes = case when p_patch ? 'sync_every_minutes' then excluded.sync_every_minutes else cs.sync_every_minutes end,
         enabled            = case when p_patch ? 'enabled'            then excluded.enabled            else cs.enabled end,
         next_sync_at       = case
                                when (p_patch ? 'source_url' and excluded.source_url is distinct from cs.source_url)
                                  or (p_patch ? 'items_path' and excluded.items_path is distinct from cs.items_path)
                                  or (p_patch ? 'field_map'  and excluded.field_map  is distinct from cs.field_map)
                                then now()
                                else cs.next_sync_at
                              end;
end;
$$;

revoke all on function public.save_catalog_source(uuid, jsonb) from public, anon;
grant execute on function public.save_catalog_source(uuid, jsonb) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. Sincronização travada (§8 item 9): `running` há mais de 15 min fecha como
--    `error` e libera a empresa. Chamada pelo claim (cron) e pela Edge (manual).
-- ----------------------------------------------------------------------------
create or replace function public.release_stale_catalog_syncs(p_tenant_id uuid default null)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_msg constant text := 'Sincronização interrompida: passou de 15 min sem terminar.';
  v_runs int;
begin
  update public.catalog_sync_runs
     set status = 'error', finished_at = now(), error_message = v_msg
   where status = 'running'
     and started_at < now() - interval '15 minutes'
     and (p_tenant_id is null or tenant_id = p_tenant_id);
  get diagnostics v_runs = row_count;

  -- Fonte marcada `running` sem run `running` (o run morreu ou foi fechado acima).
  update public.catalog_sources s
     set last_sync_status = 'error', last_sync_error = v_msg, next_sync_at = now()
   where s.last_sync_status = 'running'
     and (p_tenant_id is null or s.tenant_id = p_tenant_id)
     and not exists (select 1 from public.catalog_sync_runs r
                      where r.tenant_id = s.tenant_id and r.status = 'running');
  return v_runs;
end;
$$;

revoke all on function public.release_stale_catalog_syncs(uuid) from public, anon, authenticated;
grant execute on function public.release_stale_catalog_syncs(uuid) to service_role;

-- ----------------------------------------------------------------------------
-- 3. claim_due_catalog_sources: o mesmo claim da D27, depois de liberar as
--    travadas (antes, um tenant travado ficava fora do cron para sempre).
-- ----------------------------------------------------------------------------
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
    select s.id
      from public.catalog_sources s
     where s.enabled
       and s.next_sync_at <= now()
       and s.last_sync_status <> 'running'
     order by s.next_sync_at
     limit p_limit
       for update skip locked
  ),
  claimed as (
    update public.catalog_sources s
       set last_sync_status = 'running'
      from due
     where s.id = due.id
    returning s.*
  ),
  runs as (
    insert into public.catalog_sync_runs (tenant_id, triggered_by)
    select c.tenant_id, 'cron' from claimed c
  )
  select * from claimed;
end;
$$;

revoke all on function public.claim_due_catalog_sources(int) from public, anon, authenticated;
grant execute on function public.claim_due_catalog_sources(int) to service_role;

-- ----------------------------------------------------------------------------
-- 4. apply_catalog_sync: grava a lista JÁ MAPEADA pela Edge, numa transação só.
--    Trava de segurança ANTES de qualquer escrita: se mais da metade dos
--    produtos ativos da empresa ficaria inativa, aborta e nada muda (decisão da
--    D28; a fonte do Cliente B, por exemplo, não traz os ids da migração).
--    Lista vazia nunca chega a desativar nada. Divergência do BACKEND §5
--    (lotes de 500): uma transação só, para a trava e a gravação valerem juntas.
-- ----------------------------------------------------------------------------
create or replace function public.apply_catalog_sync(p_tenant_id uuid, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ativos     int;
  v_desativar  int;
  v_gravados   int;
  v_desativados int;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception using errcode = 'P0001', message = 'invalid_input',
      detail = 'Lista de produtos vazia: nada é gravado nem desativado.';
  end if;

  select count(*) into v_ativos
    from public.products where tenant_id = p_tenant_id and active;

  with novos as materialized (
    select distinct x->>'external_id' as eid from jsonb_array_elements(p_items) x
  )
  select count(*) into v_desativar
    from public.products p
   where p.tenant_id = p_tenant_id and p.active
     and not exists (select 1 from novos n where n.eid = p.external_id);

  if v_ativos > 0 and v_desativar * 2 > v_ativos then
    raise exception using errcode = 'P0001', message = 'guarda_desativacao',
      detail = 'A fonte não bate com o catálogo atual: mais da metade dos produtos seria desativada. Nada foi alterado.',
      hint = format('ativos=%s desativaria=%s', v_ativos, v_desativar);
  end if;

  -- O mesmo external_id duas vezes na fonte: vale o último.
  with novos as (
    select distinct on (x->>'external_id') x
      from jsonb_array_elements(p_items) with ordinality as t(x, n)
     order by x->>'external_id', n desc
  ),
  gravados as (
    insert into public.products as p
      (tenant_id, external_id, name, description, price, price_promotional, category,
       sku, stock, image_url, product_url, active, raw, last_seen_at)
    select p_tenant_id,
           x->>'external_id', x->>'name', x->>'description',
           (x->>'price')::numeric, (x->>'price_promotional')::numeric, x->>'category',
           x->>'sku', (x->>'stock')::int, x->>'image_url', x->>'product_url',
           coalesce((x->>'active')::boolean, true), x->'raw', now()
      from novos
    on conflict (tenant_id, external_id) do update
       set name = excluded.name, description = excluded.description, price = excluded.price,
           price_promotional = excluded.price_promotional, category = excluded.category,
           sku = excluded.sku, stock = excluded.stock, image_url = excluded.image_url,
           product_url = excluded.product_url, active = excluded.active, raw = excluded.raw,
           last_seen_at = excluded.last_seen_at
    returning 1
  )
  select count(*) into v_gravados from gravados;

  -- Quem não veio nesta sincronização fica inativo (volta ao reaparecer: o upsert reativa).
  with novos as materialized (
    select distinct x->>'external_id' as eid from jsonb_array_elements(p_items) x
  )
  update public.products p
     set active = false
   where p.tenant_id = p_tenant_id and p.active
     and not exists (select 1 from novos n where n.eid = p.external_id);
  get diagnostics v_desativados = row_count;

  return jsonb_build_object('upserted', v_gravados, 'deactivated', v_desativados);
end;
$$;

revoke all on function public.apply_catalog_sync(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.apply_catalog_sync(uuid, jsonb) to service_role;

-- ----------------------------------------------------------------------------
-- 5. finish_catalog_sync: fecha o run e atualiza a fonte, juntos.
--    next_sync_at = agora + intervalo + offset por tenant (0..14 min), BACKEND §2.5.
-- ----------------------------------------------------------------------------
create or replace function public.finish_catalog_sync(
  p_tenant_id uuid, p_run_id uuid, p_status text, p_error text,
  p_http_status int, p_received int, p_upserted int, p_deactivated int
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_status not in ('ok', 'error') then
    raise exception using errcode = 'P0001', message = 'invalid_input', detail = 'status deve ser ok ou error';
  end if;

  update public.catalog_sync_runs
     set status = p_status, finished_at = now(), error_message = p_error, http_status = p_http_status,
         items_received = p_received, items_upserted = p_upserted, items_deactivated = p_deactivated
   where id = p_run_id and tenant_id = p_tenant_id and status = 'running';

  update public.catalog_sources s
     set last_sync_status = p_status,
         last_sync_at     = now(),
         last_sync_error  = case when p_status = 'ok' then null else p_error end,
         last_sync_count  = case when p_status = 'ok' then p_upserted else s.last_sync_count end,
         next_sync_at     = now() + make_interval(mins => s.sync_every_minutes + abs(hashtext(p_tenant_id::text)) % 15)
   where s.tenant_id = p_tenant_id;
end;
$$;

revoke all on function public.finish_catalog_sync(uuid, uuid, text, text, int, int, int, int) from public, anon, authenticated;
grant execute on function public.finish_catalog_sync(uuid, uuid, text, text, int, int, int, int) to service_role;
