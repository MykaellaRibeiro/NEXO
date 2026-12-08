-- REV2.1 (Nexo Joias): dados da revendedora e catálogo. ADITIVA: 3 funções novas.
-- Nenhuma tabela, função, policy, índice ou grant existente muda (products e size_guides inclusive).
--
-- A revendedora não é membro (02-TRD §6): não lê products nem size_guides direto (as policies são
-- de membro). Lê só por estas RPCs, que tiram a empresa do vínculo dela; nenhuma recebe tenant_id.
--   reseller_me() → os dados dela, a marca, as coleções e o que ainda não existe como nulo
--     (storefront_url: REV2.2/CAT2.1; current_period: REV4; uses_conecta: CAT4). Lê resellers pelo
--     auth.uid() (não por current_reseller, que só devolve ativa): pausada → 42501 acesso_pausado,
--     sem dado nenhum (03 §12); convidada, encerrada, sem vínculo ou empresa desligada → sem_permissao.
--   reseller_catalog(p_query, p_collection, p_page) → modelos ativos, 20 por página com total.
--     Modelo = coalesce(group_key, id): uma linha por modelo, variações num array jsonb. O
--     representante (nome, foto, descrição, coleção, tipo) é a variação com foto e menor preço.
--     Entra o modelo com alguma variação ativa que casa com a busca e a coleção; vem com todas as
--     variações ativas. Busca: search_text (já sem acento, gatilho da D27) ilike o texto sem acento,
--     curinga escapado; usa o índice trigram products_search_text_trgm (nenhum índice novo).
--     in_my_storefront = false até a REV2.2.
--   reseller_size_guides() → guias ativos da empresa dela; o front liga ao modelo por piece_type.
-- Nunca sai: custo (não há coluna; o que vier do fornecedor fica em raw), raw, sku, external_id,
--   stock (só available), search_text, category, product_url, datas.
-- As 3 são SECURITY DEFINER (BYPASSAM RLS): a empresa vem só do vínculo da revendedora
--   (current_reseller, ou resellers.user_id = auth.uid() no reseller_me).
-- Erros: '<código>: <frase>' com HINT fixo: sem_permissao, acesso_pausado (42501), pagina_invalida (22023).
--
-- Teste: supabase/tests/catalogo_da_revendedora.sql

create function public.reseller_me()
 returns table (reseller_id uuid, name text, brand_name text, is_leader boolean, status text,
                collections text[], storefront_url text, current_period jsonb, uses_conecta boolean)
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
#variable_conflict use_column
declare
  r record;
begin
  select x.id, x.tenant_id, x.name, x.is_leader, x.status, t.name as brand into r
    from public.resellers x
    join public.tenants t on t.id = x.tenant_id
   where x.user_id = auth.uid()
     and t.edition = 'joias' and t.has_resellers and t.deleted_at is null;
  if not found then
    raise exception 'forbidden: só revendedora ativa' using errcode = '42501', hint = 'sem_permissao';
  end if;
  if r.status = 'paused' then
    raise exception 'forbidden: seu acesso está pausado' using errcode = '42501', hint = 'acesso_pausado';
  end if;
  if r.status <> 'active' then
    raise exception 'forbidden: só revendedora ativa' using errcode = '42501', hint = 'sem_permissao';
  end if;

  return query
    select r.id, r.name, r.brand, r.is_leader, r.status,
           coalesce((select pg_catalog.array_agg(distinct p.collection order by p.collection)
                       from public.products p
                      where p.tenant_id = r.tenant_id and p.active and p.collection is not null), '{}'::text[]),
           null::text, null::jsonb, null::boolean;
end;
$function$;


create function public.reseller_catalog(p_query text default null, p_collection text default null, p_page int default 1)
 returns table (model_key text, name text, description text, image_url text, collection text, piece_type text,
                min_price numeric, variations jsonb, in_my_storefront boolean, total_count bigint)
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
#variable_conflict use_column
declare
  v_tenant uuid;
  v_q text := pg_catalog.btrim(coalesce(p_query, ''));
begin
  select cr.tenant_id into v_tenant from public.current_reseller() cr limit 1;
  if v_tenant is null then
    raise exception 'forbidden: só revendedora ativa' using errcode = '42501', hint = 'sem_permissao';
  end if;
  if p_page is null or p_page < 1 then
    raise exception 'invalid_input: página começa em 1' using errcode = '22023', hint = 'pagina_invalida';
  end if;
  -- sem acento (dicionário qualificado: o search_path é vazio) e curinga do usuário como texto
  if v_q = '' then
    v_q := null;
  else
    v_q := '%' || pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(
             extensions.unaccent('extensions.unaccent'::regdictionary, v_q),
             '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  return query
    with ativos as (
      select p.id, p.name, p.description, p.image_url, p.collection, p.piece_type, p.search_text,
             p.price, p.price_promotional, p.stock, p.ring_size, p.plating, p.color, p.length_cm, p.weight_g,
             coalesce(p.group_key, p.id::text) as chave,
             least(p.price, p.price_promotional) as preco
        from public.products p
       where p.tenant_id = v_tenant and p.active
    ), modelos as (
      select a.chave
        from ativos a
       where (v_q is null or a.search_text ilike v_q)
         and (p_collection is null or a.collection = p_collection)
       group by a.chave
    ), rep as (
      select distinct on (a.chave) a.chave, a.name, a.description, a.image_url, a.collection, a.piece_type
        from ativos a
        join modelos m on m.chave = a.chave
       order by a.chave, (a.image_url is null), a.preco nulls last, a.id
    ), vars as (
      select a.chave, pg_catalog.min(a.preco) as min_price,
             pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'id', a.id, 'ring_size', a.ring_size, 'plating', a.plating, 'color', a.color,
               'length_cm', a.length_cm, 'weight_g', a.weight_g,
               'price', a.price, 'price_promotional', a.price_promotional,
               'available', (a.stock is null or a.stock > 0))
               order by a.ring_size nulls last, a.preco nulls last, a.id) as variations
        from ativos a
        join modelos m on m.chave = a.chave
       group by a.chave
    )
    select r.chave, r.name, r.description, r.image_url, r.collection, r.piece_type,
           v.min_price, v.variations, false, pg_catalog.count(*) over ()
      from rep r
      join vars v on v.chave = r.chave
     order by pg_catalog.lower(r.name), r.chave
     limit 20 offset (p_page - 1) * 20;
end;
$function$;


create function public.reseller_size_guides()
 returns table (piece_type text, title text, content text, image_url text)
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
#variable_conflict use_column
declare
  v_tenant uuid;
begin
  select cr.tenant_id into v_tenant from public.current_reseller() cr limit 1;
  if v_tenant is null then
    raise exception 'forbidden: só revendedora ativa' using errcode = '42501', hint = 'sem_permissao';
  end if;

  return query
    select g.piece_type, g.title, g.content, g.image_url
      from public.size_guides g
     where g.tenant_id = v_tenant and g.active
     order by pg_catalog.array_position(array['anel', 'brinco', 'colar', 'pulseira', 'conjunto', 'outro'], g.piece_type);
end;
$function$;


revoke all on function public.reseller_me() from public, anon;
revoke all on function public.reseller_catalog(text, text, int) from public, anon;
revoke all on function public.reseller_size_guides() from public, anon;
grant execute on function public.reseller_me() to authenticated;
grant execute on function public.reseller_catalog(text, text, int) to authenticated;
grant execute on function public.reseller_size_guides() to authenticated;
