-- ============================================================================
-- D28 · ajuste: save_catalog_source aceita owner OU admin
-- ============================================================================
-- Mesmo critério da Edge catalog-sync (manual/test). Depois da entrega (P01)
-- a Wolf fica admin e precisa editar a fonte. Agent segue recusado.
-- Só a função: corpo da 20261106210000 com a checagem de papel trocada.
-- ============================================================================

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
  -- D28 (ajuste): owner OU admin, o mesmo has_tenant_role da Edge catalog-sync.
  -- Agent continua recusado, com ou sem can_setup (has_tenant_role não olha can_setup).
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception using errcode = 'P0001', message = 'forbidden',
      detail = 'Só o dono ou um admin da conta configura o catálogo.';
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
