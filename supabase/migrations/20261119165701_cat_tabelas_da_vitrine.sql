-- CAT2.1 (Nexo Joias): tabelas da vitrine. ADITIVA: tabelas storefronts e storefront_items, 2 funções
-- novas e 1 índice novo em products. Nenhuma tabela, função, policy, gatilho ou grant existente muda.
--
-- products_tenant_id_id_key: índice ÚNICO em products (tenant_id, id). Aditivo: id já é a chave
--   primária, então o par nunca repete e nenhum produto é recusado; só existe para a FK composta
--   storefront_items (tenant_id, product_id) → products (tenant_id, id) garantir produto da mesma
--   empresa (o mesmo padrão de resellers_tenant_id_id_key). Sem CONCURRENTLY (a migration é uma
--   transação; products tinha 6.575 linhas em 19/11). lock_timeout de 5 s: se uma transação longa
--   segurar products, a migration falha em vez de enfileirar as escritas dos clientes.
--
-- storefronts: o mini site. reseller_id nulo = mini site da empresa (sem revendedoras).
--   1 da empresa por empresa: único parcial (tenant_id) where reseller_id is null.
--   1 por revendedora: único parcial (reseller_id) where reseller_id is not null.
--   Revendedora da mesma empresa: FK composta (tenant_id, reseller_id) → resellers (tenant_id, id)
--   (reseller_id nulo não confere). slug: único, 6 a 40 caracteres, a-z 0-9 e hífen, sem hífen na
--   ponta. O índice por empresa é o único (tenant_id, id).
-- storefront_items: as peças escolhidas. FK composta (tenant_id, storefront_id) → storefronts
--   (tenant_id, id) com cascade; (tenant_id, product_id) → products (tenant_id, id) com cascade.
--   Único (storefront_id, product_id). Índices (tenant_id) e (storefront_id, position).
-- Acesso às duas: RLS ligada; SELECT para membro (qualquer papel) ou plataforma_age_em, o mesmo
--   predicado de size_guides (20261119145201); revoke total de public/anon/authenticated (o ALTER
--   DEFAULT PRIVILEGES de 20260819170000:74-75 daria tudo) e SELECT por coluna a authenticated.
--   Escrita: save_tenant_storefront (mini site da empresa); os itens e o mini site da revendedora
--   ganham RPC própria depois (REV). O público lê pela storefront-public (CAT3.1).
--
-- tenant_uses_conecta(p_tenant_id) → boolean: se a empresa usa Conecta Venda. HOJE devolve false (o
--   tipo de fonte conecta_venda não existe); a CAT4 troca o corpo. Interna: EXECUTE só service_role;
--   as funções DEFINER (dona postgres) chamam por dentro.
--
-- save_tenant_storefront(p_tenant_id, p_title, p_slug, p_show_all, p_active) → a linha de storefronts.
--   SECURITY DEFINER, search_path vazio: BYPASSA RLS; todo acesso filtra por p_tenant_id.
--   Owner/admin; empresa joias; has_resellers = false; não usa Conecta. Cria ou atualiza o mini
--   site da empresa (reseller_id nulo). Título aparado; endereço aparado e em minúsculas.
--   WhatsApp: só quando o mini site PASSA a ficar ativo (cria ativo, ou false → true) exige
--   nina_settings.whatsapp_connection_status = 'connected', a mesma regra da ativação da IA
--   (onboarding_pendencias, 20261113180000:78,89). nina_settings só é lida.
-- Erros: '<código>: <frase>' com errcode 42501/22023/23505 e HINT fixo em snake_case (o front
--   escolhe o texto do 03 pelo HINT): sem_permissao, empresa_nao_joias, empresa_com_revendedoras,
--   empresa_usa_conecta, titulo_invalido, endereco_invalido, valor_invalido, whatsapp_desconectado,
--   endereco_em_uso.
--
-- Teste: supabase/tests/tabelas_da_vitrine.sql

set lock_timeout = '5s';
create unique index products_tenant_id_id_key on public.products (tenant_id, id);
reset lock_timeout;


create table public.storefronts (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  reseller_id uuid null,
  slug        text not null check (slug ~ '^[a-z0-9][a-z0-9-]{4,38}[a-z0-9]$'),
  title       text not null check (btrim(title) <> ''),
  show_all    boolean not null default false,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint storefronts_slug_key unique (slug),
  constraint storefronts_tenant_id_id_key unique (tenant_id, id),
  constraint storefronts_reseller_mesma_empresa_fkey foreign key (tenant_id, reseller_id)
    references public.resellers (tenant_id, id)
);

create unique index storefronts_um_da_empresa on public.storefronts (tenant_id) where reseller_id is null;
create unique index storefronts_um_por_revendedora on public.storefronts (reseller_id) where reseller_id is not null;

comment on table public.storefronts is
  'Mini site (CAT2.1). reseller_id nulo = da empresa. Escrita só por RPC (save_tenant_storefront; da revendedora, na REV).';


create table public.storefront_items (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  storefront_id uuid not null,
  product_id    uuid not null,
  position      int not null default 0,
  created_at    timestamptz not null default now(),
  constraint storefront_items_storefront_product_key unique (storefront_id, product_id),
  constraint storefront_items_storefront_mesma_empresa_fkey foreign key (tenant_id, storefront_id)
    references public.storefronts (tenant_id, id) on delete cascade,
  constraint storefront_items_product_mesma_empresa_fkey foreign key (tenant_id, product_id)
    references public.products (tenant_id, id) on delete cascade
);

create index storefront_items_tenant_id_idx on public.storefront_items (tenant_id);
create index storefront_items_storefront_position_idx on public.storefront_items (storefront_id, position);

comment on table public.storefront_items is
  'Peças escolhidas de um mini site (CAT2.1). Produto e mini site da mesma empresa por FK composta.';


alter table public.storefronts enable row level security;
alter table public.storefront_items enable row level security;

revoke all on public.storefronts from public, anon, authenticated;
revoke all on public.storefront_items from public, anon, authenticated;
grant select (id, tenant_id, reseller_id, slug, title, show_all, active, created_at, updated_at)
  on public.storefronts to authenticated;
grant select (id, tenant_id, storefront_id, product_id, position, created_at)
  on public.storefront_items to authenticated;
grant all on public.storefronts to service_role;
grant all on public.storefront_items to service_role;

create policy "Membros e Wolf leem storefronts" on public.storefronts for select to authenticated
  using (public.is_tenant_member(tenant_id) or public.plataforma_age_em(tenant_id));
create policy "Membros e Wolf leem storefront_items" on public.storefront_items for select to authenticated
  using (public.is_tenant_member(tenant_id) or public.plataforma_age_em(tenant_id));


create function public.tenant_uses_conecta(p_tenant_id uuid)
 returns boolean
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  -- CAT4 troca por: a empresa tem fonte de catálogo do tipo conecta_venda.
  select false;
$function$;


create function public.save_tenant_storefront(p_tenant_id uuid, p_title text, p_slug text, p_show_all boolean, p_active boolean)
 returns public.storefronts
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_title text := pg_catalog.btrim(coalesce(p_title, ''));
  v_slug  text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_slug, '')));
  v_old   public.storefronts;
  v_restricao text;
  r public.storefronts;
begin
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[]) then
    raise exception 'forbidden: só owner ou admin da empresa' using errcode = '42501', hint = 'sem_permissao';
  end if;
  if not public.tenant_is_joias(p_tenant_id) then
    raise exception 'invalid_input: a empresa não é da edição joias' using errcode = '22023', hint = 'empresa_nao_joias';
  end if;
  if (select t.has_resellers from public.tenants t where t.id = p_tenant_id) then
    raise exception 'invalid_input: empresa com revendedoras não tem mini site próprio' using errcode = '22023', hint = 'empresa_com_revendedoras';
  end if;
  if public.tenant_uses_conecta(p_tenant_id) then
    raise exception 'conflict: empresa com Conecta Venda não tem mini site próprio' using errcode = '23505', hint = 'empresa_usa_conecta';
  end if;
  if v_title = '' then
    raise exception 'invalid_input: informe o título' using errcode = '22023', hint = 'titulo_invalido';
  end if;
  if v_slug !~ '^[a-z0-9][a-z0-9-]{4,38}[a-z0-9]$' then
    raise exception 'invalid_input: o endereço tem de 6 a 40 letras, números ou hífen' using errcode = '22023', hint = 'endereco_invalido';
  end if;
  if p_show_all is null or p_active is null then
    raise exception 'invalid_input: informe mostrar todas e ativo' using errcode = '22023', hint = 'valor_invalido';
  end if;

  select * into v_old from public.storefronts f
   where f.tenant_id = p_tenant_id and f.reseller_id is null
   for update;

  if p_active and not coalesce(v_old.active, false)
     and not exists (select 1 from public.nina_settings ns
                      where ns.tenant_id = p_tenant_id and ns.whatsapp_connection_status = 'connected') then
    raise exception 'invalid_input: conecte o WhatsApp da empresa antes de ativar o mini site' using errcode = '22023', hint = 'whatsapp_desconectado';
  end if;

  if exists (select 1 from public.storefronts f where f.slug = v_slug and f.id is distinct from v_old.id) then
    raise exception 'conflict: esse endereço já está em uso' using errcode = '23505', hint = 'endereco_em_uso';
  end if;

  begin
    insert into public.storefronts as f (tenant_id, reseller_id, slug, title, show_all, active)
    values (p_tenant_id, null, v_slug, v_title, p_show_all, p_active)
    on conflict (tenant_id) where reseller_id is null do update
       set slug = excluded.slug,
           title = excluded.title,
           show_all = excluded.show_all,
           active = excluded.active,
           updated_at = pg_catalog.now()
    returning f.* into r;
  exception when unique_violation then
    -- corrida: outro mini site pegou o endereço entre a conferência e a gravação
    get stacked diagnostics v_restricao = constraint_name;
    if v_restricao = 'storefronts_slug_key' then
      raise exception 'conflict: esse endereço já está em uso' using errcode = '23505', hint = 'endereco_em_uso';
    end if;
    raise;
  end;
  return r;
end;
$function$;


revoke all on function public.tenant_uses_conecta(uuid) from public, anon, authenticated;
revoke all on function public.save_tenant_storefront(uuid, text, text, boolean, boolean) from public, anon;
grant execute on function public.tenant_uses_conecta(uuid) to service_role;
grant execute on function public.save_tenant_storefront(uuid, text, text, boolean, boolean) to authenticated, service_role;
