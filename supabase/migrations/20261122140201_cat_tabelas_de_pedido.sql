-- CAT2.2 (Nexo Joias): tabelas de pedido. ADITIVA: tabelas orders e order_items e 1 função nova.
-- Nenhuma tabela, função, policy, gatilho ou grant existente muda. Nenhuma FK para tabela do Nexo
-- protegida (contacts, deals): ver contact_id/deal_id abaixo.
--
-- orders: um pedido da vitrine (source 'storefront', gravado pela storefront-order na CAT3.2) ou do
--   Conecta Venda (source 'conecta_venda', gravado pela conecta-orders-sync na CAT5.1).
--   code: único GLOBAL (o [PD-XXXXXX] chega no WhatsApp sem a empresa), 6 caracteres sem 0 O 1 I;
--     quem gera é a CAT3.2, que tenta de novo em 23505.
--   Por origem (check): storefront exige code e storefront_id e não tem external_id; conecta_venda
--     exige external_id e não tem storefront_id. Sync sem duplicar: único parcial
--     (tenant_id, source, external_id) where external_id is not null.
--   storefront_id e reseller_id: FK composta (tenant_id, …) para a mesma empresa, sem cascade
--     (histórico do pedido não some).
--   contact_id e deal_id: SEM FK (decisão de 22/11: nada de gatilho em contacts ou deals, tabelas do
--     Nexo). A CAT3.2 e a CAT5.1 conferem que são da mesma empresa ao gravar; a FK só entra com OK
--     do tech lead do Nexo.
--   cycle_id: SEM FK (commission_cycles nasce na REV4, que acrescenta a FK); a REV3.1 grava ao vender.
--   decided_by: sem FK (quem decidiu; REV3.1). customer_phone normalizado (55 + DDD + número).
--   raw: só Conecta; authenticated NÃO lê (pode trazer endereço e outros dados da cliente).
-- order_items: cópia na hora do pedido (nome, variação, preço, foto). Produto apagado: product_id
--   vira nulo (ON DELETE SET NULL (product_id)) e o item continua com o que foi copiado. position
--   dá a ordem estável dos itens (todos nascem no mesmo instante).
--
-- Acesso: RLS ligada; nenhuma escrita direta (revoke total de public/anon/authenticated; o ALTER
--   DEFAULT PRIVILEGES de 20260819170000:74-75 daria tudo). Quem grava: service_role (CAT3.2, CAT5.1;
--   BYPASSA RLS, filtra empresa em toda consulta) e as RPCs DEFINER da REV.
--   orders: owner/admin leem tudo; agent/viewer só os pedidos da empresa (reseller_id nulo), como o
--   05; Wolf por plataforma_age_em. A revendedora NÃO é membro: lê só pelas reseller_* (REV3).
--   order_items: segue o pedido (exists em orders, que aplica a RLS de orders).
--
-- list_orders(p_tenant_id, p_filters, p_page): SECURITY INVOKER. A RLS é a única regra de
--   visibilidade; a função só confere papel e empresa para devolver o HINT certo. 20 por página,
--   created_at desc; itens numa consulta só (jsonb_agg em lateral, só para a página).
--   Filtros from/to (datas) no fuso da empresa, lido de nina_settings_public (que todo membro lê;
--   20261117140000). Sem linha (ou fuso inválido): America/Sao_Paulo.
-- Erros: '<código>: <frase>' com errcode 42501/22023 e HINT fixo: sem_permissao, empresa_nao_joias,
--   filtro_invalido, chave_invalida, status_invalido, revendedora_invalida, periodo_invalido,
--   pagina_invalida. Nenhuma mensagem leva nome ou telefone de cliente (H07).
--
-- lock_timeout de 5 s: as FKs travam products, resellers e storefronts por um instante.
--
-- Teste: supabase/tests/tabelas_de_pedido.sql

set lock_timeout = '5s';

create table public.orders (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  source          text not null check (source in ('storefront', 'conecta_venda')),
  code            text null check (code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  external_id     text null,
  storefront_id   uuid null,
  reseller_id     uuid null,
  customer_name   text null,
  customer_phone  text null check (customer_phone ~ '^55[0-9]{10,11}$'),
  contact_id      uuid null,
  deal_id         uuid null,
  status          text not null default 'awaiting' check (status in ('awaiting', 'sold', 'not_closed', 'canceled')),
  external_status text null,
  total           numeric(12,2) not null check (total >= 0),
  decided_at      timestamptz null,
  decided_by      uuid null,
  cycle_id        uuid null,
  raw             jsonb null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint orders_code_key unique (code),
  constraint orders_tenant_id_id_key unique (tenant_id, id),
  constraint orders_campos_por_origem_check check (
       (source = 'storefront' and code is not null and storefront_id is not null and external_id is null)
    or (source = 'conecta_venda' and external_id is not null and storefront_id is null)),
  constraint orders_storefront_mesma_empresa_fkey foreign key (tenant_id, storefront_id)
    references public.storefronts (tenant_id, id),
  constraint orders_reseller_mesma_empresa_fkey foreign key (tenant_id, reseller_id)
    references public.resellers (tenant_id, id)
);

create unique index orders_sync_key on public.orders (tenant_id, source, external_id) where external_id is not null;
create index orders_tenant_created_idx on public.orders (tenant_id, created_at desc, id desc);
create index orders_tenant_reseller_status_idx on public.orders (tenant_id, reseller_id, status, created_at desc);
create index orders_tenant_customer_phone_idx on public.orders (tenant_id, customer_phone);

comment on table public.orders is
  'Pedidos da vitrine e do Conecta Venda (CAT2.2). Escrita só por service_role (CAT3.2, CAT5.1) e RPCs da REV.';
comment on column public.orders.contact_id is
  'Sem FK (decisão 22/11): quem grava confere a empresa. A FK para contacts só com OK do tech lead do Nexo.';
comment on column public.orders.deal_id is
  'Sem FK (decisão 22/11): quem grava confere a empresa. A FK para deals só com OK do tech lead do Nexo.';
comment on column public.orders.cycle_id is
  'Período da revendedora. FK para commission_cycles entra na REV4.';
comment on column public.orders.raw is
  'Pedido do Conecta Venda como veio (sem a chave). authenticated não lê.';


create table public.order_items (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  order_id   uuid not null,
  product_id uuid null,
  name       text not null check (btrim(name) <> ''),
  variation  text null,
  quantity   int not null check (quantity > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  image_url  text null,
  position   int not null default 0,
  created_at timestamptz not null default now(),
  constraint order_items_order_mesma_empresa_fkey foreign key (tenant_id, order_id)
    references public.orders (tenant_id, id) on delete cascade,
  constraint order_items_product_mesma_empresa_fkey foreign key (tenant_id, product_id)
    references public.products (tenant_id, id) on delete set null (product_id)
);

create index order_items_tenant_order_position_idx on public.order_items (tenant_id, order_id, position);

comment on table public.order_items is
  'Itens do pedido (CAT2.2): nome, variação, preço e foto copiados na hora do pedido.';


alter table public.orders enable row level security;
alter table public.order_items enable row level security;

revoke all on public.orders from public, anon, authenticated;
revoke all on public.order_items from public, anon, authenticated;
grant select (id, tenant_id, source, code, external_id, storefront_id, reseller_id, customer_name, customer_phone,
              contact_id, deal_id, status, external_status, total, decided_at, decided_by, cycle_id,
              created_at, updated_at)
  on public.orders to authenticated;
grant select (id, tenant_id, order_id, product_id, name, variation, quantity, unit_price, image_url, position, created_at)
  on public.order_items to authenticated;
grant all on public.orders to service_role;
grant all on public.order_items to service_role;

create policy "Membros e Wolf leem orders" on public.orders for select to authenticated
  using (
       (select public.has_tenant_role(tenant_id, array['owner', 'admin']::public.tenant_role[]))
    or ((select public.is_tenant_member(tenant_id)) and reseller_id is null)
    or (select public.plataforma_age_em(tenant_id))
  );

create policy "Itens seguem o pedido" on public.order_items for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_items.order_id and o.tenant_id = order_items.tenant_id));


create function public.list_orders(p_tenant_id uuid, p_filters jsonb default '{}'::jsonb, p_page int default 1)
 returns table (id uuid, code text, source text, status text, external_status text,
                customer_name text, customer_phone text, reseller_id uuid, reseller_name text,
                storefront_id uuid, total numeric, created_at timestamptz, decided_at timestamptz,
                items jsonb, total_count bigint)
 language plpgsql
 stable
 security invoker
 set search_path to ''
as $function$
#variable_conflict use_column
declare
  k text;
  v jsonb;
  v_status   text;
  v_reseller uuid;
  v_from     date;
  v_to       date;
  v_tz       text;
begin
  if not (public.is_tenant_member(p_tenant_id) or public.plataforma_age_em(p_tenant_id)) then
    raise exception 'forbidden: só membro da empresa' using errcode = '42501', hint = 'sem_permissao';
  end if;
  if not public.tenant_is_joias(p_tenant_id) then
    raise exception 'invalid_input: a empresa não é da edição joias' using errcode = '22023', hint = 'empresa_nao_joias';
  end if;
  if p_filters is not null and pg_catalog.jsonb_typeof(p_filters) <> 'object' then
    raise exception 'invalid_input: os filtros vêm num objeto' using errcode = '22023', hint = 'filtro_invalido';
  end if;

  for k, v in select e.key, e.value from pg_catalog.jsonb_each(coalesce(p_filters, '{}'::jsonb)) e loop
    continue when pg_catalog.jsonb_typeof(v) = 'null';
    if k = 'status' then
      if pg_catalog.jsonb_typeof(v) <> 'string' or (v #>> '{}') not in ('awaiting', 'sold', 'not_closed', 'canceled') then
        raise exception 'invalid_input: situação inválida' using errcode = '22023', hint = 'status_invalido';
      end if;
      v_status := v #>> '{}';
    elsif k = 'reseller_id' then
      if pg_catalog.jsonb_typeof(v) <> 'string'
         or (v #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'invalid_input: revendedora inválida' using errcode = '22023', hint = 'revendedora_invalida';
      end if;
      v_reseller := (v #>> '{}')::uuid;
    elsif k in ('from', 'to') then
      if pg_catalog.jsonb_typeof(v) <> 'string' or (v #>> '{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'invalid_input: data no formato AAAA-MM-DD' using errcode = '22023', hint = 'periodo_invalido';
      end if;
      begin
        if k = 'from' then v_from := (v #>> '{}')::date; else v_to := (v #>> '{}')::date; end if;
      exception when others then
        raise exception 'invalid_input: data inexistente' using errcode = '22023', hint = 'periodo_invalido';
      end;
    else
      raise exception 'invalid_input: filtro % não existe', k using errcode = '22023', hint = 'chave_invalida';
    end if;
  end loop;

  if v_from is not null and v_to is not null and v_from > v_to then
    raise exception 'invalid_input: a data inicial vem antes da final' using errcode = '22023', hint = 'periodo_invalido';
  end if;
  if p_page is null or p_page < 1 then
    raise exception 'invalid_input: página começa em 1' using errcode = '22023', hint = 'pagina_invalida';
  end if;

  -- fuso da empresa: de onde todo membro pode ler (nina_settings_public); sem linha ou inválido, São Paulo
  v_tz := coalesce((select ns.timezone from public.nina_settings_public ns where ns.tenant_id = p_tenant_id limit 1),
                   'America/Sao_Paulo');
  begin
    perform pg_catalog.now() at time zone v_tz;
  exception when others then
    v_tz := 'America/Sao_Paulo';
  end;

  return query
    with pagina as (
      select o.id, o.tenant_id, o.code, o.source, o.status, o.external_status, o.customer_name,
             o.customer_phone, o.reseller_id, o.storefront_id, o.total, o.created_at, o.decided_at,
             count(*) over () as total_count
        from public.orders o
       where o.tenant_id = p_tenant_id
         and (v_status is null or o.status = v_status)
         and (v_reseller is null or o.reseller_id = v_reseller)
         and (v_from is null or o.created_at >= (v_from::timestamp at time zone v_tz))
         and (v_to is null or o.created_at < ((v_to + 1)::timestamp at time zone v_tz))
       order by o.created_at desc, o.id desc
       limit 20 offset (p_page - 1) * 20
    )
    select pag.id, pag.code, pag.source, pag.status, pag.external_status, pag.customer_name, pag.customer_phone,
           pag.reseller_id, r.name, pag.storefront_id, pag.total, pag.created_at, pag.decided_at,
           coalesce(it.items, '[]'::jsonb), pag.total_count
      from pagina pag
      left join public.resellers r on r.id = pag.reseller_id and r.tenant_id = pag.tenant_id
      left join lateral (
        select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'product_id', i.product_id, 'name', i.name, 'variation', i.variation,
                 'quantity', i.quantity, 'unit_price', i.unit_price, 'image_url', i.image_url)
                 order by i.position, i.id) as items
          from public.order_items i
         where i.tenant_id = pag.tenant_id and i.order_id = pag.id
      ) it on true
     order by pag.created_at desc, pag.id desc;
end;
$function$;

revoke all on function public.list_orders(uuid, jsonb, int) from public, anon;
grant execute on function public.list_orders(uuid, jsonb, int) to authenticated, service_role;

reset lock_timeout;
