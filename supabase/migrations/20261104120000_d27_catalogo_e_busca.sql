-- ============================================================================
-- D27 · tabelas do catálogo e busca (docs/05-BACKEND.md §2.5, §3, §4.4, §4.7)
--
-- SÓ CRIA. Nenhuma tabela, coluna, policy ou função existente muda.
--
-- BUSCA SEM ACENTO, POR PALAVRA (decisão de 04/11, registrada no BACKEND):
-- a espec original fazia `search_text % p_query` + `similarity()`, que compara
-- o texto INTEIRO do produto (nome + categoria + sku + 500 chars de descrição)
-- com uma consulta de duas palavras: "tenis preto" contra um produto real dá
-- ~0,06, abaixo do limiar 0,3 — zero resultados. `p_query <% search_text` com
-- `word_similarity` mede o quanto a consulta aparece DENTRO do texto, e o
-- `unaccent` nos dois lados faz "tênis", "tenis" e "teniz" caírem perto.
--
-- service_role BYPASSA RLS:
--   · search_products é chamada pela Renata com service_role: o único recorte
--     entre clientes ali é o `tenant_id = p_tenant_id` do WHERE.
--   · claim_due_catalog_sources lê todos os tenants de propósito (é o cron) e
--     devolve `auth_header_value`; só service_role executa.
-- ============================================================================

create extension if not exists pg_trgm  with schema extensions;
create extension if not exists unaccent with schema extensions;


-- ---------------------------------------------------------------------------
-- catalog_sources · uma fonte por tenant. Tem segredo (auth_header_value):
-- RLS ligada SEM policy e grants revogados — authenticated não lê a tabela.
-- Front lê catalog_sources_public; escrita só por save_catalog_source.
-- ---------------------------------------------------------------------------
create table public.catalog_sources (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null unique references public.tenants(id) on delete cascade,
  source_url         text not null,
  auth_header_name   text,
  auth_header_value  text,
  items_path         text not null default '',
  field_map          jsonb not null
                     check (field_map ?& array['external_id', 'name', 'price']),
  sync_every_minutes int not null default 360
                     check (sync_every_minutes between 30 and 1440),
  enabled            boolean not null default true,
  next_sync_at       timestamptz,
  last_sync_at       timestamptz,
  last_sync_status   text not null default 'never'
                     check (last_sync_status in ('never', 'running', 'ok', 'error')),
  last_sync_error    text,
  last_sync_count    int,
  updated_at         timestamptz not null default now()
);

alter table public.catalog_sources enable row level security;
revoke all on public.catalog_sources from anon, authenticated;

create trigger set_updated_at before update on public.catalog_sources
  for each row execute function public.update_updated_at_column();


-- ---------------------------------------------------------------------------
-- catalog_sources_public · mesmo padrão de nina_settings_public
-- (20260927170000): lê com os direitos da dona e o filtro que manda é
-- `is_tenant_member(tenant_id)` (DEFINER, usa auth.uid() de quem consulta).
-- Sem auth_header_value. Escrita pela view revogada.
-- ---------------------------------------------------------------------------
create view public.catalog_sources_public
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
       (coalesce(auth_header_value, '') <> '') as has_auth
  from public.catalog_sources
 where is_tenant_member(tenant_id);

revoke all on public.catalog_sources_public from anon;
revoke insert, update, delete, truncate on public.catalog_sources_public from authenticated;


-- ---------------------------------------------------------------------------
-- products · só a catalog-sync (e a importação, service_role) escreve;
-- membro só lê.
-- ---------------------------------------------------------------------------
create table public.products (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  external_id       text not null,
  name              text not null,
  description       text,
  price             numeric(12,2),
  price_promotional numeric(12,2),
  category          text,
  sku               text,
  stock             int,
  image_url         text,
  product_url       text,
  active            boolean not null default true,
  raw               jsonb,
  search_text       text,
  first_seen_at     timestamptz not null default now(),
  last_seen_at      timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (tenant_id, external_id)
);

-- search_text: sempre recalculado (INSERT e todo UPDATE), então ninguém grava
-- valor próprio nele. unaccent de um argumento acha o dicionário pelo
-- search_path — por isso `extensions` está nele.
create function public.products_search_text()
returns trigger
language plpgsql
set search_path = public, extensions
as $$
begin
  new.search_text := extensions.unaccent(
    new.name || ' ' || coalesce(new.category, '') || ' ' || coalesce(new.sku, '')
    || ' ' || left(coalesce(new.description, ''), 500)
  );
  return new;
end;
$$;

revoke all on function public.products_search_text() from public, anon, authenticated;

create trigger trg_products_search_text before insert or update on public.products
  for each row execute function public.products_search_text();

create trigger set_updated_at before update on public.products
  for each row execute function public.update_updated_at_column();

create index products_search_text_trgm on public.products
  using gin (search_text extensions.gin_trgm_ops);

alter table public.products enable row level security;
revoke all on public.products from anon;
revoke insert, update, delete, truncate on public.products from authenticated;

create policy "Members read tenant products" on public.products
  for select to authenticated
  using (public.is_tenant_member(tenant_id));


-- ---------------------------------------------------------------------------
-- catalog_sync_runs · uma linha por sync. Unique parcial: duas syncs do mesmo
-- tenant não coexistem.
-- ---------------------------------------------------------------------------
create table public.catalog_sync_runs (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  started_at        timestamptz not null default now(),
  finished_at       timestamptz,
  status            text not null default 'running'
                    check (status in ('running', 'ok', 'error')),
  triggered_by      text not null
                    check (triggered_by in ('cron', 'manual', 'onboarding', 'test')),
  items_received    int,
  items_upserted    int,
  items_deactivated int,
  error_message     text,
  http_status       int
);

create unique index catalog_sync_runs_um_running_por_tenant
  on public.catalog_sync_runs (tenant_id) where status = 'running';

alter table public.catalog_sync_runs enable row level security;
revoke all on public.catalog_sync_runs from anon;
revoke insert, update, delete, truncate on public.catalog_sync_runs from authenticated;

create policy "Members read tenant catalog_sync_runs" on public.catalog_sync_runs
  for select to authenticated
  using (public.is_tenant_member(tenant_id));


-- ---------------------------------------------------------------------------
-- save_catalog_source(p_tenant_id, p_patch) · DEFINER · owner.
-- Patch: chave ausente = mantém; chave desconhecida = invalid_input.
-- next_sync_at = now() na criação e quando URL, items_path ou field_map mudam.
-- Erro conforme BACKEND §4: P0001 + código; o motivo vai em `detail`.
-- ---------------------------------------------------------------------------
create function public.save_catalog_source(p_tenant_id uuid, p_patch jsonb)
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

  select * into v_old from public.catalog_sources where tenant_id = p_tenant_id for update;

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

  if v_old.id is null then
    insert into public.catalog_sources
      (tenant_id, source_url, auth_header_name, auth_header_value, items_path,
       field_map, sync_every_minutes, enabled, next_sync_at)
    values
      (p_tenant_id, v_url, v_hname, v_hvalue, v_path, v_map, v_every, v_enabled, now());
  else
    update public.catalog_sources
       set source_url         = v_url,
           auth_header_name   = v_hname,
           auth_header_value  = v_hvalue,
           items_path         = v_path,
           field_map          = v_map,
           sync_every_minutes = v_every,
           enabled            = v_enabled,
           next_sync_at       = case
                                  when v_url  is distinct from v_old.source_url
                                    or v_path is distinct from v_old.items_path
                                    or v_map  is distinct from v_old.field_map
                                  then now()
                                  else next_sync_at
                                end
     where id = v_old.id;
  end if;
end;
$$;

revoke all on function public.save_catalog_source(uuid, jsonb) from public, anon;
grant execute on function public.save_catalog_source(uuid, jsonb) to authenticated, service_role;


-- ---------------------------------------------------------------------------
-- search_products · INVOKER: na tela vale a RLS de products; com service_role
-- (Renata) vale só o `tenant_id = p_tenant_id`. Limiar = padrão do pg_trgm
-- para `<%` (pg_trgm.word_similarity_threshold = 0,6).
-- ---------------------------------------------------------------------------
create function public.search_products(p_tenant_id uuid, p_query text, p_limit int default 8)
returns table (
  id uuid, external_id text, name text, description text, price numeric,
  price_promotional numeric, category text, sku text, stock int,
  image_url text, product_url text, similarity real
)
language sql
stable
security invoker
set search_path = public, extensions
as $$
  select p.id, p.external_id, p.name, p.description, p.price, p.price_promotional,
         p.category, p.sku, p.stock, p.image_url, p.product_url,
         word_similarity(q.txt, p.search_text) as similarity
    from public.products p
   cross join (select extensions.unaccent(btrim(coalesce(p_query, ''))) as txt) q
   where p.active
     and p.tenant_id = p_tenant_id
     and q.txt <> ''
     and q.txt <% p.search_text
   order by 12 desc, p.name
   limit p_limit;
$$;

revoke all on function public.search_products(uuid, text, int) from public, anon;
grant execute on function public.search_products(uuid, text, int) to authenticated, service_role;


-- ---------------------------------------------------------------------------
-- catalog_overview · INVOKER. O status do sync vem de catalog_sources_public
-- (a tabela base é fechada para authenticated). Sem fonte cadastrada:
-- last_sync_status = 'never'. Chamada com service_role não enxerga a view
-- (is_tenant_member sem auth.uid()) e devolve 'never' — é RPC de tela.
-- ---------------------------------------------------------------------------
create function public.catalog_overview(p_tenant_id uuid)
returns table (
  total_active int, total_inactive int, categories text[],
  last_sync_at timestamptz, last_sync_status text, last_sync_error text, last_sync_count int
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    (select count(*) from public.products p where p.tenant_id = p_tenant_id and p.active)::int,
    (select count(*) from public.products p where p.tenant_id = p_tenant_id and not p.active)::int,
    coalesce((select array_agg(distinct p.category order by p.category)
                from public.products p
               where p.tenant_id = p_tenant_id and p.active
                 and coalesce(btrim(p.category), '') <> ''), '{}'::text[]),
    s.last_sync_at,
    coalesce(s.last_sync_status, 'never'),
    s.last_sync_error,
    s.last_sync_count
  from (select 1) um
  left join public.catalog_sources_public s on s.tenant_id = p_tenant_id;
$$;

revoke all on function public.catalog_overview(uuid) from public, anon;
grant execute on function public.catalog_overview(uuid) to authenticated, service_role;


-- ---------------------------------------------------------------------------
-- claim_due_catalog_sources · interna, só service_role (BACKEND §4.7).
-- `last_sync_status <> 'running'` (aprovado 04/11): sem ele, um tenant preso
-- em running faria o INSERT bater no unique parcial de catalog_sync_runs e
-- derrubar o claim de TODOS. Recuperar run travado: PLANO §8.
-- ---------------------------------------------------------------------------
create function public.claim_due_catalog_sources(p_limit int)
returns setof public.catalog_sources
language sql
volatile
security definer
set search_path = public
as $$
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
$$;

revoke all on function public.claim_due_catalog_sources(int) from public, anon, authenticated;
grant execute on function public.claim_due_catalog_sources(int) to service_role;
