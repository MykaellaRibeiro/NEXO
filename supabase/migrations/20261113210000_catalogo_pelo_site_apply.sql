-- Catálogo pelo site (tech lead, 13/11; contrato em docs/provas/CATALOGO-SITE.md):
-- `apply_catalog_import(p_tenant_id, p_itens)` grava os produtos que a tela leu pela Edge
-- `catalog-site-import` e revisou.
--
-- Diferente do `apply_catalog_sync` (sincronização COMPLETA da planilha):
--   * NÃO desativa nada do que não veio;
--   * `image_url = coalesce(foto, atual)`: foto vazia nunca apaga a existente;
--   * sem estoque = inativo (`active = em_estoque`);
--   * só grava código `site:` (não toca produto de planilha nem migrado);
--   * recusa (`tem_planilha`) se a empresa sincroniza por planilha (`catalog_sources.enabled`):
--     a próxima sincronização desativaria o que veio do site.
-- DEFINER: owner ou admin da empresa (`has_tenant_role`, que já recusa empresa arquivada para
-- quem não é da plataforma); a tranca é o `p_tenant_id` em toda leitura e escrita.
-- Erros P0001 com `message` = código: forbidden, empresa_arquivada, tem_planilha,
-- invalid_input (detail: índice e campo).

create or replace function public.apply_catalog_import(p_tenant_id uuid, p_itens jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n          int;
  v_i          int;
  v_x          jsonb;
  v_inseridos  int;
  v_atualizados int;
begin
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[], auth.uid()) then
    raise exception using errcode = 'P0001', message = 'forbidden', detail = 'Só o dono ou um admin da conta salva o catálogo.';
  end if;
  if exists (select 1 from public.tenants t where t.id = p_tenant_id and t.deleted_at is not null) then
    raise exception using errcode = 'P0001', message = 'empresa_arquivada';
  end if;
  if exists (select 1 from public.catalog_sources s where s.tenant_id = p_tenant_id and s.enabled) then
    raise exception using errcode = 'P0001', message = 'tem_planilha',
      detail = 'Esta empresa sincroniza o catálogo por planilha: desligue a sincronização antes de importar pelo site.';
  end if;

  if p_itens is null or jsonb_typeof(p_itens) <> 'array' then
    raise exception using errcode = 'P0001', message = 'invalid_input', detail = 'p_itens tem de ser uma lista.';
  end if;
  v_n := jsonb_array_length(p_itens);
  if v_n = 0 or v_n > 500 then
    raise exception using errcode = 'P0001', message = 'invalid_input', detail = format('lista com %s itens (de 1 a 500)', v_n);
  end if;

  -- Validação item a item, antes de gravar qualquer coisa.
  for v_i in 0 .. v_n - 1 loop
    v_x := p_itens -> v_i;
    if jsonb_typeof(v_x) <> 'object' then
      raise exception using errcode = 'P0001', message = 'invalid_input', detail = format('item %s: não é objeto', v_i);
    end if;
    if coalesce(v_x->>'codigo', '') !~ '^site:[^:\s]+:\S{1,120}$' then
      raise exception using errcode = 'P0001', message = 'invalid_input', detail = format('item %s: codigo (tem de começar com site:)', v_i);
    end if;
    if btrim(coalesce(v_x->>'nome', '')) = '' or length(v_x->>'nome') > 300 then
      raise exception using errcode = 'P0001', message = 'invalid_input', detail = format('item %s: nome', v_i);
    end if;
    if (v_x ? 'preco') and jsonb_typeof(v_x->'preco') not in ('number', 'null') then
      raise exception using errcode = 'P0001', message = 'invalid_input', detail = format('item %s: preco', v_i);
    end if;
    if jsonb_typeof(v_x->'preco') = 'number' and ((v_x->>'preco')::numeric < 0 or (v_x->>'preco')::numeric > 9999999999) then
      raise exception using errcode = 'P0001', message = 'invalid_input', detail = format('item %s: preco', v_i);
    end if;
    if (v_x ? 'preco_promocional') and jsonb_typeof(v_x->'preco_promocional') not in ('number', 'null') then
      raise exception using errcode = 'P0001', message = 'invalid_input', detail = format('item %s: preco_promocional', v_i);
    end if;
    if jsonb_typeof(v_x->'preco_promocional') = 'number' and ((v_x->>'preco_promocional')::numeric < 0 or (v_x->>'preco_promocional')::numeric > 9999999999) then
      raise exception using errcode = 'P0001', message = 'invalid_input', detail = format('item %s: preco_promocional', v_i);
    end if;
    if jsonb_typeof(v_x->'foto') = 'string' and ((v_x->>'foto') !~ '^https://\S+$' or length(v_x->>'foto') > 2048) then
      raise exception using errcode = 'P0001', message = 'invalid_input', detail = format('item %s: foto (só https)', v_i);
    end if;
    if coalesce(v_x->>'url', '') !~ '^https://\S+$' or length(v_x->>'url') > 2048 then
      raise exception using errcode = 'P0001', message = 'invalid_input', detail = format('item %s: url (só https)', v_i);
    end if;
    if jsonb_typeof(v_x->'em_estoque') <> 'boolean' then
      raise exception using errcode = 'P0001', message = 'invalid_input', detail = format('item %s: em_estoque', v_i);
    end if;
  end loop;

  with novos as (
    select distinct on (x->>'codigo') x
      from jsonb_array_elements(p_itens) with ordinality as t(x, n)
     order by x->>'codigo', n desc
  ),
  gravados as (
    insert into public.products as p
      (tenant_id, external_id, name, description, price, price_promotional, category, sku, image_url, product_url, active, raw, last_seen_at)
    select p_tenant_id, x->>'codigo', btrim(x->>'nome'),
           nullif(left(x->>'descricao', 5000), ''),
           (case when jsonb_typeof(x->'preco') = 'number' then (x->>'preco')::numeric end),
           (case when jsonb_typeof(x->'preco_promocional') = 'number' then (x->>'preco_promocional')::numeric end),
           nullif(left(x->>'categoria', 200), ''), nullif(left(x->>'sku', 100), ''),
           nullif(x->>'foto', ''), x->>'url', (x->>'em_estoque')::boolean,
           jsonb_build_object('origem', 'site', 'url', x->>'url'), now()
      from novos
    on conflict (tenant_id, external_id) do update
       set name = excluded.name, description = excluded.description, price = excluded.price,
           price_promotional = excluded.price_promotional, category = excluded.category, sku = excluded.sku,
           -- foto vazia nunca apaga a existente
           image_url = coalesce(excluded.image_url, p.image_url),
           product_url = excluded.product_url, active = excluded.active, raw = excluded.raw,
           last_seen_at = excluded.last_seen_at
     where p.tenant_id = p_tenant_id
    returning (xmax = 0) as inserido
  )
  select count(*) filter (where inserido), count(*) filter (where not inserido)
    into v_inseridos, v_atualizados
    from gravados;

  return jsonb_build_object('inseridos', v_inseridos, 'atualizados', v_atualizados);
end;
$$;

revoke all on function public.apply_catalog_import(uuid, jsonb) from public, anon;
grant execute on function public.apply_catalog_import(uuid, jsonb) to authenticated;
