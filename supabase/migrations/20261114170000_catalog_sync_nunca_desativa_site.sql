-- ============================================================================
-- Auditoria C 14/11 (2.2) · apply_catalog_sync nunca desativa produto do site
-- ============================================================================
-- A trava `tem_planilha` da apply_catalog_import (20261113210000) só vale num
-- sentido: se a empresa importou pelo site e liga a planilha DEPOIS, a 1ª
-- sincronização desativava todos os `site:` que não estão na planilha (a guarda de
-- 50% só segurava quando eles eram mais da metade). Quebrava "não desativa o que
-- veio do site".
-- AGORA: produto com external_id `site:%` não conta na guarda de 50% e nunca é
-- desativado pela sincronização da planilha. Se a planilha trouxer o mesmo código,
-- o upsert atualiza como sempre. Resto igual à 20261106210000:221-291.
--
-- BACKUP (para voltar): reaplicar a função de 20261106210000:221-291 (md5 do
-- prosrc no banco antes desta migration: 01a5a01014cb31d6b2dd11d298f949f3).
-- ============================================================================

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

  -- produto do site (código `site:`) não é da planilha: não conta na trava e nunca é desativado
  select count(*) into v_ativos
    from public.products where tenant_id = p_tenant_id and active
     and coalesce(external_id, '') not like 'site:%';

  with novos as materialized (
    select distinct x->>'external_id' as eid from jsonb_array_elements(p_items) x
  )
  select count(*) into v_desativar
    from public.products p
   where p.tenant_id = p_tenant_id and p.active
     and coalesce(p.external_id, '') not like 'site:%'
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
  -- Nunca o produto do site (código `site:`): ele não vem da planilha (auditoria C 2.2).
  with novos as materialized (
    select distinct x->>'external_id' as eid from jsonb_array_elements(p_items) x
  )
  update public.products p
     set active = false
   where p.tenant_id = p_tenant_id and p.active
     and coalesce(p.external_id, '') not like 'site:%'
     and not exists (select 1 from novos n where n.eid = p.external_id);
  get diagnostics v_desativados = row_count;

  return jsonb_build_object('upserted', v_gravados, 'deactivated', v_desativados);
end;
$$;

revoke all on function public.apply_catalog_sync(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.apply_catalog_sync(uuid, jsonb) to service_role;
