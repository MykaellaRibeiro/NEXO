-- Produto na venda (tech lead, 11/11), parte 1: tabela `deal_items` — os produtos de um
-- negócio ganho. ADITIVA (tabela nova; nada existente muda).
--
-- Quem grava: SÓ a `close_deal` (p_items, migration seguinte), SECURITY DEFINER, que confere
-- negócio e produto do mesmo tenant e produto ativo. Pela API: só leitura (nenhum
-- INSERT/UPDATE/DELETE de authenticated/anon) — escritor único.
--
-- Leitura = a visibilidade do NEGÓCIO (policies de `deals`): owner/admin/viewer veem os
-- itens da empresa; agent só os de negócio que ele vê (`agent_sees_deal`: o dele ou sem dono).
--
-- FKs: negócio apagado leva os itens (cascade); `product_id` NO ACTION — produto com venda não
-- se apaga (a sincronização do catálogo só desativa, nenhuma função apaga produto), e NO
-- ACTION (checado no fim do comando) deixa a cascata de apagar a empresa passar.
-- `criado_por` = auth.uid() de quem fechou (nulo quando service_role); sem FK para auth.users.
create table if not exists public.deal_items (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  deal_id         uuid not null references public.deals(id) on delete cascade,
  product_id      uuid not null references public.products(id),
  quantidade      integer not null check (quantidade > 0),
  preco_unitario  numeric(12, 2) check (preco_unitario is null or preco_unitario >= 0),
  criado_por      uuid,
  criado_em       timestamptz not null default now()
);

create index if not exists deal_items_tenant_deal_idx on public.deal_items (tenant_id, deal_id);
create index if not exists deal_items_tenant_product_idx on public.deal_items (tenant_id, product_id);

alter table public.deal_items enable row level security;

revoke all on public.deal_items from public, anon, authenticated;
grant select on public.deal_items to authenticated;
grant all on public.deal_items to service_role;

drop policy if exists "Itens: quem ve o negocio le" on public.deal_items;
create policy "Itens: quem ve o negocio le" on public.deal_items for select to authenticated
  using (
    public.has_tenant_role(tenant_id, array['owner', 'admin', 'viewer']::tenant_role[])
    or (
      public.has_tenant_role(tenant_id, array['agent']::tenant_role[])
      and exists (
        select 1 from public.deals d
         where d.id = deal_items.deal_id
           and d.tenant_id = deal_items.tenant_id
           and public.agent_sees_deal(d.tenant_id, d.owner_id)
      )
    )
  );
