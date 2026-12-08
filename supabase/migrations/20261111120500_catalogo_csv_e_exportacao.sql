-- ============================================================================
-- Catálogo por planilha (decisão do tech lead, 11/11) · aditiva
-- ============================================================================
-- 1. catalog_sources.format ('json' | 'csv', padrão 'json'): CSV = planilha
--    modelo da Wolf (Google Sheets "publicar na web" em CSV), colunas fixas
--    codigo, nome, preco, categoria, descricao, ativo. Quem lê é a Edge
--    catalog-sync (mapearCsv); items_path e field_map não se aplicam ao CSV.
-- 2. catalog_sources_public ganha `format` (no fim; o resto igual à D27).
-- 3. save_catalog_source aceita `format`. Corpo da 20261106220000 com: chave
--    `format`; no CSV o field_map não é exigido (grava o mapa do modelo só para
--    cumprir o CHECK da coluna); trocar o formato reagenda a sincronização.
-- 4. export_catalog_csv(p_tenant_id): o catálogo atual no formato do modelo,
--    com o MESMO código (external_id) de hoje — a planilha dos migrados parte
--    daqui e a trava de metade (apply_catalog_sync) não dispara por código novo.
--    Owner ou admin (has_tenant_role, como save_catalog_source). SECURITY
--    DEFINER: lê products só do p_tenant_id, depois da checagem de papel.
-- apply_catalog_sync, finish e claim não mudam (claim devolve catalog_sources.*,
-- já com a coluna nova).
-- ============================================================================

alter table public.catalog_sources
  add column format text not null default 'json'
  check (format in ('json', 'csv'));

create or replace view public.catalog_sources_public
with (security_invoker = false)
as
select id,
       tenant_id,
       source_url,
       auth_header_name,
       items_path,
       field_map,
       sync_every_minutes,
       enabled,
       next_sync_at,
       last_sync_at,
       last_sync_status,
       last_sync_error,
       last_sync_count,
       updated_at,
       (coalesce(auth_header_value, '') <> '') as has_auth,
       format
  from public.catalog_sources
 where is_tenant_member(tenant_id);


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
  v_format   text;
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
                   'field_map', 'sync_every_minutes', 'enabled', 'format')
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

  if p_patch ? 'format' then
    if jsonb_typeof(p_patch->'format') <> 'string' or p_patch->>'format' not in ('json', 'csv') then
      raise exception using errcode = 'P0001', message = 'invalid_input',
        detail = 'O formato do catálogo deve ser json ou csv.';
    end if;
    v_format := p_patch->>'format';
  else
    v_format := coalesce(v_old.format, 'json');
  end if;

  if v_url is null or v_url !~* '^https://' then
    raise exception using errcode = 'P0001', message = 'invalid_input',
      detail = 'Informe o endereço do catálogo começando com https://.';
  end if;

  if v_format = 'csv' then
    -- CSV: colunas fixas do modelo; o mapa só cumpre o CHECK de catalog_sources.field_map.
    if v_map is null or jsonb_typeof(v_map) <> 'object' or not v_map ?& array['external_id', 'name', 'price'] then
      v_map := '{"external_id": "codigo", "name": "nome", "price": "preco", "category": "categoria", "description": "descricao", "active": "ativo"}'::jsonb;
    end if;
  else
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
  end if;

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
     field_map, sync_every_minutes, enabled, format, next_sync_at)
  values
    (p_tenant_id, v_url, v_hname, v_hvalue, v_path, v_map, v_every, v_enabled, v_format, now())
  on conflict (tenant_id) do update
     set source_url         = case when p_patch ? 'source_url'         then excluded.source_url         else cs.source_url end,
         auth_header_name   = case when p_patch ? 'auth_header_name'   then excluded.auth_header_name   else cs.auth_header_name end,
         auth_header_value  = case when p_patch ? 'auth_header_value'  then excluded.auth_header_value  else cs.auth_header_value end,
         items_path         = case when p_patch ? 'items_path'         then excluded.items_path         else cs.items_path end,
         field_map          = case when p_patch ? 'field_map'          then excluded.field_map          else cs.field_map end,
         sync_every_minutes = case when p_patch ? 'sync_every_minutes' then excluded.sync_every_minutes else cs.sync_every_minutes end,
         enabled            = case when p_patch ? 'enabled'            then excluded.enabled            else cs.enabled end,
         format             = case when p_patch ? 'format'             then excluded.format             else cs.format end,
         next_sync_at       = case
                                when (p_patch ? 'source_url' and excluded.source_url is distinct from cs.source_url)
                                  or (p_patch ? 'items_path' and excluded.items_path is distinct from cs.items_path)
                                  or (p_patch ? 'field_map'  and excluded.field_map  is distinct from cs.field_map)
                                  or (p_patch ? 'format'     and excluded.format     is distinct from cs.format)
                                then now()
                                else cs.next_sync_at
                              end;
end;
$$;

revoke all on function public.save_catalog_source(uuid, jsonb) from public, anon;
grant execute on function public.save_catalog_source(uuid, jsonb) to authenticated, service_role;


-- ----------------------------------------------------------------------------
-- export_catalog_csv: CSV (RFC 4180, separador vírgula, todo campo entre aspas,
-- quebra de linha \n, sem BOM) com cabeçalho codigo,nome,preco,categoria,
-- descricao,ativo. preco com vírgula decimal ("59,90"; vazio = sem preço),
-- ativo "sim"/"nao". Todos os produtos da empresa (ativos e inativos), por
-- nome e código. Sem produtos = só o cabeçalho.
-- ----------------------------------------------------------------------------
create or replace function public.export_catalog_csv(p_tenant_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_csv text;
begin
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception using errcode = 'P0001', message = 'forbidden',
      detail = 'Só o dono ou um admin da conta exporta o catálogo.';
  end if;

  select '"codigo","nome","preco","categoria","descricao","ativo"'
         || coalesce(E'\n' || string_agg(
              '"' || replace(p.external_id, '"', '""') || '",'
              || '"' || replace(p.name, '"', '""') || '",'
              || '"' || coalesce(replace(p.price::text, '.', ','), '') || '",'
              || '"' || replace(coalesce(p.category, ''), '"', '""') || '",'
              || '"' || replace(coalesce(p.description, ''), '"', '""') || '",'
              || case when p.active then '"sim"' else '"nao"' end,
              E'\n' order by p.name, p.external_id), '')
    into v_csv
    from public.products p
   where p.tenant_id = p_tenant_id;

  return v_csv;
end;
$$;

revoke all on function public.export_catalog_csv(uuid) from public, anon;
grant execute on function public.export_catalog_csv(uuid) to authenticated, service_role;
