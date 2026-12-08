-- REV2.2 (Nexo Joias): mini catálogo da revendedora. ADITIVA no banco do Nexo: 4 funções novas e 2
-- funções da REV2.1 recriadas (reseller_me e reseller_catalog, que só a REV usa: grep no nexo-connect
-- acha só o types.ts e os testes). storefronts e storefront_items (CAT2.1) NÃO mudam: só são escritas
-- pelas RPCs daqui.
--
-- Helpers privados (sem EXECUTE para ninguém de fora; as RPCs DEFINER, donas postgres, chamam):
--   reseller_ativa() → a revendedora do auth.uid() em empresa joias com revendedoras e não arquivada.
--     paused → 42501 acesso_pausado; invited/ended/sem vínculo/empresa desligada → sem_permissao.
--   reseller_storefront_garantir(reseller, tenant, nome, marca) → id do mini site dela; cria se não
--     houver: slug = nome sem acento em minúsculas (até 30) + '-' + 4 sorteados, até 3 tentativas
--     (depois 23505 endereco_em_uso); título "{marca} por {nome}"; ativo; show_all false.
--
-- RPCs da revendedora (sem tenant_id; a empresa vem do vínculo dela):
--   reseller_storefront_toggle(p_product_id, p_on) → quantos modelos tem o mini site. Por MODELO
--     (coalesce(group_key, id)): ligar grava a variação recebida se o modelo ainda não está; desligar
--     tira todas as variações do modelo. A vitrine pública mostra as variações do mesmo group_key.
--   reseller_storefront_set(p_product_ids, p_title) → (slug, title, items_count). Troca a lista na
--     ordem recebida, no máximo 1 variação por modelo (fica a primeira); p_title nulo mantém.
--   Conecta (tenant_uses_conecta, CAT2.1) → 23505 empresa_usa_conecta, como a save_tenant_storefront.
--   reseller_me() recriada: + storefront_title e storefront_items_count; storefront_url = caminho
--     '/c/{slug}' (a base do site é da F2.3); uses_conecta = tenant_uses_conecta.
--   reseller_catalog(...) recriada com p_only_mine (último, default false); in_my_storefront de verdade.
--     Com p_only_mine = false o resultado é o da REV2.1.
-- Revendedora pausada ou encerrada: o mini site fica gravado; quem o publica (storefront-public, CAT3.1)
--   só mostra mini site de revendedora 'active' em empresa joias com revendedoras e sem Conecta.
-- Tudo SECURITY DEFINER (BYPASSA RLS): a empresa vem só de reseller_ativa()/current_reseller().
-- Erros: '<código>: <frase>' com HINT fixo (05 › Regras gerais).
--
-- Teste: supabase/tests/mini_catalogo_da_revendedora.sql

create function public.reseller_ativa()
 returns table (reseller_id uuid, tenant_id uuid, name text, is_leader boolean, status text, brand_name text)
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
  return query select r.id, r.tenant_id, r.name, r.is_leader, r.status, r.brand;
end;
$function$;


create function public.reseller_storefront_garantir(p_reseller_id uuid, p_tenant_id uuid, p_name text, p_brand text)
 returns uuid
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_id uuid;
  v_base text;
  v_slug text;
  v_restricao text;
  v_alfabeto text := 'abcdefghjkmnpqrstuvwxyz23456789';
  t int; i int;
begin
  select f.id into v_id from public.storefronts f
   where f.tenant_id = p_tenant_id and f.reseller_id = p_reseller_id;
  if found then
    return v_id;
  end if;

  v_base := pg_catalog.lower(extensions.unaccent('extensions.unaccent'::regdictionary, coalesce(p_name, '')));
  v_base := pg_catalog.btrim(pg_catalog.regexp_replace(v_base, '[^a-z0-9]+', '-', 'g'), '-');
  v_base := pg_catalog.btrim(pg_catalog.left(v_base, 30), '-');
  if v_base = '' then
    v_base := 'loja';
  end if;

  for t in 1 .. 3 loop
    v_slug := v_base || '-';
    for i in 1 .. 4 loop
      v_slug := v_slug || pg_catalog.substr(v_alfabeto, 1 + pg_catalog.floor(pg_catalog.random() * pg_catalog.length(v_alfabeto))::int, 1);
    end loop;
    begin
      insert into public.storefronts (tenant_id, reseller_id, slug, title, show_all, active)
      values (p_tenant_id, p_reseller_id, v_slug, p_brand || ' por ' || p_name, false, true)
      returning id into v_id;
      return v_id;
    exception when unique_violation then
      get stacked diagnostics v_restricao = constraint_name;
      if v_restricao = 'storefronts_um_por_revendedora' then
        -- corrida: outra chamada dela criou o mini site agora
        select f.id into v_id from public.storefronts f
         where f.tenant_id = p_tenant_id and f.reseller_id = p_reseller_id;
        return v_id;
      end if;
      if v_restricao <> 'storefronts_slug_key' then
        raise;
      end if;
    end;
  end loop;
  raise exception 'conflict: não deu para criar o endereço do mini catálogo; tente de novo' using errcode = '23505', hint = 'endereco_em_uso';
end;
$function$;


create function public.reseller_storefront_toggle(p_product_id uuid, p_on boolean)
 returns int
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  r record;
  v_chave text; v_ativo boolean;
  v_sf uuid;
begin
  select * into r from public.reseller_ativa();
  if public.tenant_uses_conecta(r.tenant_id) then
    raise exception 'conflict: com Conecta Venda o catálogo dela é o do Conecta' using errcode = '23505', hint = 'empresa_usa_conecta';
  end if;
  if p_on is null then
    raise exception 'invalid_input: informe ligar ou desligar' using errcode = '22023', hint = 'valor_invalido';
  end if;

  select coalesce(p.group_key, p.id::text), p.active into v_chave, v_ativo
    from public.products p
   where p.tenant_id = r.tenant_id and p.id = p_product_id;
  if not found or (p_on and not v_ativo) then
    raise exception 'invalid_input: peça inválida' using errcode = '22023', hint = 'produto_invalido';
  end if;

  if p_on then
    v_sf := public.reseller_storefront_garantir(r.reseller_id, r.tenant_id, r.name, r.brand_name);
  else
    select f.id into v_sf from public.storefronts f
     where f.tenant_id = r.tenant_id and f.reseller_id = r.reseller_id;
    if not found then
      return 0;
    end if;
  end if;
  perform 1 from public.storefronts f where f.tenant_id = r.tenant_id and f.id = v_sf for update;

  if p_on then
    insert into public.storefront_items (tenant_id, storefront_id, product_id, position)
    select r.tenant_id, v_sf, p_product_id,
           coalesce((select pg_catalog.max(i.position) + 1 from public.storefront_items i
                      where i.tenant_id = r.tenant_id and i.storefront_id = v_sf), 0)
     where not exists (select 1 from public.storefront_items i
                         join public.products p on p.tenant_id = i.tenant_id and p.id = i.product_id
                        where i.tenant_id = r.tenant_id and i.storefront_id = v_sf
                          and coalesce(p.group_key, p.id::text) = v_chave);
  else
    delete from public.storefront_items i
     using public.products p
     where i.tenant_id = r.tenant_id and i.storefront_id = v_sf
       and p.tenant_id = i.tenant_id and p.id = i.product_id
       and coalesce(p.group_key, p.id::text) = v_chave;
  end if;

  update public.storefronts f set updated_at = pg_catalog.now() where f.tenant_id = r.tenant_id and f.id = v_sf;
  return (select pg_catalog.count(*)::int from public.storefront_items i where i.tenant_id = r.tenant_id and i.storefront_id = v_sf);
end;
$function$;


create function public.reseller_storefront_set(p_product_ids uuid[], p_title text default null)
 returns table (slug text, title text, items_count int)
 language plpgsql
 security definer
 set search_path to ''
as $function$
#variable_conflict use_column
declare
  r record;
  v_title text := pg_catalog.btrim(p_title);
  v_sf uuid;
begin
  select * into r from public.reseller_ativa();
  if public.tenant_uses_conecta(r.tenant_id) then
    raise exception 'conflict: com Conecta Venda o catálogo dela é o do Conecta' using errcode = '23505', hint = 'empresa_usa_conecta';
  end if;
  if p_product_ids is null or pg_catalog.array_position(p_product_ids, null) is not null then
    raise exception 'invalid_input: envie a lista de peças' using errcode = '22023', hint = 'lista_invalida';
  end if;
  if p_title is not null and v_title = '' then
    raise exception 'invalid_input: informe o título' using errcode = '22023', hint = 'titulo_invalido';
  end if;
  if exists (select 1 from pg_catalog.unnest(p_product_ids) u(id)
              where not exists (select 1 from public.products p
                                 where p.tenant_id = r.tenant_id and p.id = u.id and p.active)) then
    raise exception 'invalid_input: peça inválida' using errcode = '22023', hint = 'produto_invalido';
  end if;

  v_sf := public.reseller_storefront_garantir(r.reseller_id, r.tenant_id, r.name, r.brand_name);
  perform 1 from public.storefronts f where f.tenant_id = r.tenant_id and f.id = v_sf for update;

  delete from public.storefront_items i where i.tenant_id = r.tenant_id and i.storefront_id = v_sf;
  -- 1 variação por modelo: fica a primeira da lista
  insert into public.storefront_items (tenant_id, storefront_id, product_id, position)
  select r.tenant_id, v_sf, x.id, (pg_catalog.row_number() over (order by x.ordem))::int
    from (select distinct on (coalesce(p.group_key, p.id::text)) u.id, u.ordem
            from pg_catalog.unnest(p_product_ids) with ordinality u(id, ordem)
            join public.products p on p.tenant_id = r.tenant_id and p.id = u.id
           order by coalesce(p.group_key, p.id::text), u.ordem) x;

  update public.storefronts f
     set title = coalesce(v_title, f.title),
         updated_at = pg_catalog.now()
   where f.tenant_id = r.tenant_id and f.id = v_sf;

  return query
    select f.slug, f.title,
           (select pg_catalog.count(*)::int from public.storefront_items i where i.tenant_id = f.tenant_id and i.storefront_id = f.id)
      from public.storefronts f
     where f.tenant_id = r.tenant_id and f.id = v_sf;
end;
$function$;


-- REV2.1 recriadas (só a REV usa; os grants voltam iguais)
drop function public.reseller_me();
drop function public.reseller_catalog(text, text, int);

create function public.reseller_me()
 returns table (reseller_id uuid, name text, brand_name text, is_leader boolean, status text,
                collections text[], storefront_url text, current_period jsonb, uses_conecta boolean,
                storefront_title text, storefront_items_count int)
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
#variable_conflict use_column
declare
  r record;
begin
  select * into r from public.reseller_ativa();
  return query
    select r.reseller_id, r.name, r.brand_name, r.is_leader, r.status,
           coalesce((select pg_catalog.array_agg(distinct p.collection order by p.collection)
                       from public.products p
                      where p.tenant_id = r.tenant_id and p.active and p.collection is not null), '{}'::text[]),
           '/c/' || f.slug,
           null::jsonb,
           public.tenant_uses_conecta(r.tenant_id),
           f.title,
           coalesce((select pg_catalog.count(*)::int from public.storefront_items i
                      where i.tenant_id = f.tenant_id and i.storefront_id = f.id), 0)
      from (select 1) um
      left join public.storefronts f on f.tenant_id = r.tenant_id and f.reseller_id = r.reseller_id;
end;
$function$;


create function public.reseller_catalog(p_query text default null, p_collection text default null, p_page int default 1,
                                        p_only_mine boolean default false)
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
  v_reseller uuid;
  v_q text := pg_catalog.btrim(coalesce(p_query, ''));
  v_so_meus boolean := coalesce(p_only_mine, false);
begin
  select cr.tenant_id, cr.reseller_id into v_tenant, v_reseller from public.current_reseller() cr limit 1;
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
    ), meus as (
      select distinct coalesce(p.group_key, p.id::text) as chave
        from public.storefronts f
        join public.storefront_items i on i.tenant_id = f.tenant_id and i.storefront_id = f.id
        join public.products p on p.tenant_id = i.tenant_id and p.id = i.product_id
       where f.tenant_id = v_tenant and f.reseller_id = v_reseller
    ), modelos as (
      select a.chave
        from ativos a
       where (v_q is null or a.search_text ilike v_q)
         and (p_collection is null or a.collection = p_collection)
         and (not v_so_meus or a.chave in (select m.chave from meus m))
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
           v.min_price, v.variations, r.chave in (select m.chave from meus m), pg_catalog.count(*) over ()
      from rep r
      join vars v on v.chave = r.chave
     order by pg_catalog.lower(r.name), r.chave
     limit 20 offset (p_page - 1) * 20;
end;
$function$;


revoke all on function public.reseller_ativa() from public, anon, authenticated, service_role;
revoke all on function public.reseller_storefront_garantir(uuid, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.reseller_storefront_toggle(uuid, boolean) from public, anon;
revoke all on function public.reseller_storefront_set(uuid[], text) from public, anon;
revoke all on function public.reseller_me() from public, anon;
revoke all on function public.reseller_catalog(text, text, int, boolean) from public, anon;
grant execute on function public.reseller_storefront_toggle(uuid, boolean) to authenticated;
grant execute on function public.reseller_storefront_set(uuid[], text) to authenticated;
grant execute on function public.reseller_me() to authenticated;
grant execute on function public.reseller_catalog(text, text, int, boolean) to authenticated;
