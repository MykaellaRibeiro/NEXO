-- Produto na venda (tech lead, 11/11), parte 3: `report_mais_vendidos` — os produtos mais
-- vendidos no período. RPC de LEITURA nova (aditiva).
--
-- Venda = negócio GANHO hoje (`won_at` preenchido) com `won_at` dentro da janela; os itens
-- vêm de `deal_items`. Negócio reaberto sai (perde o `won_at`); ganho de novo volta com os
-- itens que tiver.
-- Janela no FUSO DA EMPRESA (`janela_do_tenant`, a mesma do `report_funnel`): p_from e p_to
-- são datas locais inclusivas; nulos = sem limite naquele lado; p_from > p_to → 22023.
-- Visibilidade como o funil: owner, admin, agent e viewer veem os números da EMPRESA
-- (o agent também, não só a carteira dele) — por isso SECURITY DEFINER (bypassa RLS); o
-- recorte é `tenant_id = p_tenant_id` em toda tabela lida.
--
-- Por produto: nome e image_url atuais de `products` (inclusive produto hoje inativo),
-- quantidade (soma), receita (soma de quantidade × preco_unitario dos itens COM preço; item
-- sem preço conta na quantidade e nas vendas, não na receita), vendas (negócios distintos).
-- Ordem: quantidade desc, receita desc, nome, id. p_limit 1..100 (padrão 10).
create or replace function public.report_mais_vendidos(
  p_tenant_id uuid,
  p_from date default null,
  p_to date default null,
  p_limit integer default 10
)
 returns table(product_id uuid, nome text, image_url text, quantidade bigint, receita numeric, vendas integer)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_ini timestamptz;
  v_fim timestamptz;
  v_limite integer := least(greatest(coalesce(p_limit, 10), 1), 100);
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;

  return query
  select p.id, p.name, p.image_url,
         sum(i.quantidade)::bigint,
         coalesce(sum(i.quantidade * i.preco_unitario), 0)::numeric(14, 2),
         count(distinct i.deal_id)::int
    from public.deal_items i
    join public.deals d on d.id = i.deal_id and d.tenant_id = i.tenant_id
    join public.products p on p.id = i.product_id and p.tenant_id = i.tenant_id
   where i.tenant_id = p_tenant_id
     and d.won_at is not null
     and (v_ini is null or d.won_at >= v_ini)
     and (v_fim is null or d.won_at < v_fim)
   group by p.id, p.name, p.image_url
   order by 4 desc, 5 desc, p.name, p.id
   limit v_limite;
end;
$function$;

revoke all on function public.report_mais_vendidos(uuid, date, date, integer) from public, anon;
grant execute on function public.report_mais_vendidos(uuid, date, date, integer) to authenticated, service_role;
