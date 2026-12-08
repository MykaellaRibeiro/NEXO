-- CAT1.1 (Nexo Joias): atributos do produto. ADITIVA: 8 colunas em products, 2 índices e 1 função.
-- Nenhuma função, policy, gatilho ou grant existente muda.
--
-- Colunas (todas nulas, sem default): group_key agrupa as variações do mesmo modelo (um anel em
-- 3 aros = 3 linhas com o mesmo group_key; vazio = produto sem variação); ring_size, plating,
-- color, collection, length_cm, weight_g, piece_type. ADD COLUMN sem default não regrava a tabela;
-- toda empresa que existe hoje fica com tudo nulo.
--
-- Índices: (tenant_id, group_key) e (tenant_id, collection), PARCIAIS (WHERE <coluna> IS NOT NULL):
-- nascem vazios e servem a busca por igualdade. Sem CONCURRENTLY (a migration é uma transação);
-- products tinha 6.575 linhas em 19/11. lock_timeout de 5 s: se uma transação longa segurar a
-- tabela, a migration falha em vez de enfileirar as escritas dos clientes atrás dela.
--
-- QUEM MUDA AS COLUNAS: só set_product_attributes (DEFINER) e service_role. Sem gatilho de proteção:
-- authenticated só tem SELECT em products (20261104130000:19,24) e a única policy é de SELECT
-- (20261104120000:147); coluna nova não ganha grant de escrita. O UPDATE direto recebe 42501.
-- As syncs (apply_catalog_sync 20261114170000:61-73, apply_catalog_import 20261113210000:90-104)
-- fazem upsert com lista fixa de colunas: não tocam as novas, então o que a RPC grava sobrevive.
--
--   set_product_attributes(p_tenant_id, p_product_id, p_patch jsonb) → 1 linha (product_id + 8 campos).
--     Owner ou admin (has_tenant_role), empresa joias (tenant_is_joias), produto da mesma empresa.
--     DEFINER: o recorte entre empresas é has_tenant_role sobre auth.uid() + o WHERE tenant_id.
--     Patch: só as 8 chaves; chave ausente mantém; null limpa; texto é aparado e vazio limpa.
-- Erros: '<código>: <frase>' com errcode 42501/P0002/22023 e HINT fixo (o front escolhe o texto pelo
--   HINT): sem_permissao, empresa_nao_joias, patch_invalido, chave_invalida, texto_invalido,
--   piece_type_invalido, numero_invalido, produto_nao_encontrado.
--
-- Teste: supabase/tests/atributos_do_produto.sql

set lock_timeout = '5s';

alter table public.products
  add column group_key  text null,
  add column ring_size  text null,
  add column plating    text null,
  add column color      text null,
  add column collection text null,
  add column length_cm  numeric(6,2) null,
  add column weight_g   numeric(8,2) null,
  add column piece_type text null check (piece_type in ('anel', 'brinco', 'colar', 'pulseira', 'conjunto', 'outro'));

comment on column public.products.group_key is
  'Agrupa as variações do mesmo modelo (CAT1.1 Nexo Joias). Nulo = sem variação. Só set_product_attributes grava.';
comment on column public.products.piece_type is
  'Tipo de peça; liga ao guia de tamanhos. Só set_product_attributes grava.';

create index products_tenant_group_key_idx on public.products (tenant_id, group_key) where group_key is not null;
create index products_tenant_collection_idx on public.products (tenant_id, collection) where collection is not null;

reset lock_timeout;


create function public.set_product_attributes(p_tenant_id uuid, p_product_id uuid, p_patch jsonb)
 returns table (product_id uuid, group_key text, ring_size text, plating text, color text,
                collection text, length_cm numeric, weight_g numeric, piece_type text)
 language plpgsql
 security definer
 set search_path to ''
as $function$
#variable_conflict use_column
declare
  k text;
  v jsonb;
  p public.products;
begin
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[]) then
    raise exception 'forbidden: só owner ou admin da empresa' using errcode = '42501', hint = 'sem_permissao';
  end if;
  if not public.tenant_is_joias(p_tenant_id) then
    raise exception 'invalid_input: a empresa não é da edição joias' using errcode = '22023', hint = 'empresa_nao_joias';
  end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception 'invalid_input: envie um objeto com ao menos um campo' using errcode = '22023', hint = 'patch_invalido';
  end if;

  for k, v in select e.key, e.value from jsonb_each(p_patch) e loop
    if k in ('group_key', 'ring_size', 'plating', 'color', 'collection') then
      if jsonb_typeof(v) not in ('string', 'null') then
        raise exception 'invalid_input: % tem de ser texto', k using errcode = '22023', hint = 'texto_invalido';
      end if;
    elsif k = 'piece_type' then
      if jsonb_typeof(v) not in ('string', 'null')
         or coalesce(btrim(v #>> '{}'), '') not in ('', 'anel', 'brinco', 'colar', 'pulseira', 'conjunto', 'outro') then
        raise exception 'invalid_input: tipo de peça inválido' using errcode = '22023', hint = 'piece_type_invalido';
      end if;
    elsif k in ('length_cm', 'weight_g') then
      if jsonb_typeof(v) not in ('number', 'null')
         or (jsonb_typeof(v) = 'number'
             and (v::numeric < 0
                  or round(v::numeric, 2) > case k when 'length_cm' then 9999.99 else 999999.99 end)) then
        raise exception 'invalid_input: % tem de ser um número de 0 a %', k,
          case k when 'length_cm' then '9999.99' else '999999.99' end
          using errcode = '22023', hint = 'numero_invalido';
      end if;
    else
      raise exception 'invalid_input: campo % não pode ser salvo', k using errcode = '22023', hint = 'chave_invalida';
    end if;
  end loop;

  update public.products t
     set group_key  = case when p_patch ? 'group_key'  then nullif(btrim(p_patch ->> 'group_key'), '')  else t.group_key end,
         ring_size  = case when p_patch ? 'ring_size'  then nullif(btrim(p_patch ->> 'ring_size'), '')  else t.ring_size end,
         plating    = case when p_patch ? 'plating'    then nullif(btrim(p_patch ->> 'plating'), '')    else t.plating end,
         color      = case when p_patch ? 'color'      then nullif(btrim(p_patch ->> 'color'), '')      else t.color end,
         collection = case when p_patch ? 'collection' then nullif(btrim(p_patch ->> 'collection'), '') else t.collection end,
         piece_type = case when p_patch ? 'piece_type' then nullif(btrim(p_patch ->> 'piece_type'), '') else t.piece_type end,
         length_cm  = case when p_patch ? 'length_cm'  then (p_patch ->> 'length_cm')::numeric          else t.length_cm end,
         weight_g   = case when p_patch ? 'weight_g'   then (p_patch ->> 'weight_g')::numeric           else t.weight_g end
   where t.id = p_product_id
     and t.tenant_id = p_tenant_id
  returning t.* into p;
  if not found then
    raise exception 'not_found: produto não encontrado' using errcode = 'P0002', hint = 'produto_nao_encontrado';
  end if;

  return query select p.id, p.group_key, p.ring_size, p.plating, p.color,
                      p.collection, p.length_cm, p.weight_g, p.piece_type;
end;
$function$;


revoke all on function public.set_product_attributes(uuid, uuid, jsonb) from public, anon;
grant execute on function public.set_product_attributes(uuid, uuid, jsonb) to authenticated, service_role;
