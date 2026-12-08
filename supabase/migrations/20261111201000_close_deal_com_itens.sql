-- Produto na venda (tech lead, 11/11), parte 2: `close_deal` ganha `p_items jsonb` OPCIONAL.
--
-- A chamada antiga continua igual: a assinatura de 5 argumentos sai e entra a de 6 com
-- `p_items default null` (manter as duas deixaria a chamada por nome ambígua no PostgREST).
-- Quem chama hoje: api.ts (por nome, sem p_items) e delete_contact (posicional, 5 args) —
-- os dois resolvem para esta. Sem p_items, o corpo é o de antes e o retorno ganha só 2
-- chaves (`value`, `itens`).
--
-- p_items: array de {product_id uuid, quantidade inteiro > 0, preco_unitario número >= 0
-- com até 2 casas ou null}; 1 a 100 itens; produto repetido recusa. Só com p_outcome 'won'.
-- Produto tem de ser do mesmo tenant (senão 42501 linha_de_outro_tenant) e ativo (senão
-- 22023 produto_inativo). Com p_value nulo, o value do negócio = soma(quantidade ×
-- preco_unitario) dos itens com preço (sem nenhum preço: fica o value que o negócio tinha,
-- como antes). Os itens SUBSTITUEM os do mesmo negócio (ganho de novo depois de reaberto:
-- vale a venda nova). `criado_por` = auth.uid().
--
-- SECURITY DEFINER (bypassa RLS), como antes: tenant e papel conferidos na 1ª parte; toda
-- leitura e escrita filtra `tenant_id = p_tenant_id`.
--
-- Definição de antes: docs/provas/DEAL-ITEMS.md (literal, md5 645cdc0cc8e74371a9c9c73b431f63d1;
-- cópia fora do repo em nexo-dumps\DEAL-ITEMS-2026-11-11\close_deal-antes.sql). Para voltar:
-- drop desta e o create de lá, com o grant execute a authenticated e service_role.
drop function if exists public.close_deal(uuid, uuid, text, numeric, uuid);

create or replace function public.close_deal(
  p_tenant_id uuid,
  p_deal_id uuid,
  p_outcome text,
  p_value numeric default null,
  p_lost_reason_id uuid default null,
  p_items jsonb default null
)
 returns json
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_owner_id uuid;
  v_stage_id uuid;
  v_won_at   timestamptz;
  v_lost_at  timestamptz;
  v_entered  timestamptz;
  v_value    numeric;
  v_item     jsonb;
  v_pid      uuid;
  v_qtd      numeric;
  v_preco    numeric;
  v_itens    jsonb := '[]'::jsonb;
  v_soma     numeric;
  v_n        integer;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if p_deal_id is null or p_outcome is null or p_outcome not in ('won', 'lost') then
    raise exception 'invalid_input: informe o negocio e o resultado (won ou lost)' using errcode = '22023';
  end if;
  if p_outcome = 'won' and p_lost_reason_id is not null then
    raise exception 'invalid_input: motivo de perda so vale para negocio perdido' using errcode = '22023';
  end if;
  if p_outcome = 'lost' and p_lost_reason_id is null then
    raise exception 'invalid_input: escolha o motivo da perda' using errcode = '22023';
  end if;

  -- Itens: forma e valores, antes de tocar o banco.
  if p_items is not null then
    if p_outcome <> 'won' then
      raise exception 'invalid_input: produtos so valem para negocio ganho' using errcode = '22023';
    end if;
    if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 100 then
      raise exception 'invalid_input: informe de 1 a 100 produtos' using errcode = '22023';
    end if;
    for v_item in select * from jsonb_array_elements(p_items) loop
      if jsonb_typeof(v_item) <> 'object'
         or jsonb_typeof(v_item -> 'product_id') is distinct from 'string'
         or (v_item ->> 'product_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'invalid_input: produto sem product_id valido' using errcode = '22023';
      end if;
      v_pid := (v_item ->> 'product_id')::uuid;
      if jsonb_typeof(v_item -> 'quantidade') is distinct from 'number' then
        raise exception 'invalid_input: quantidade tem de ser numero' using errcode = '22023';
      end if;
      v_qtd := (v_item ->> 'quantidade')::numeric;
      if v_qtd <> trunc(v_qtd) or v_qtd < 1 or v_qtd > 2147483647 then
        raise exception 'invalid_input: quantidade tem de ser inteiro maior que zero' using errcode = '22023';
      end if;
      if v_item -> 'preco_unitario' is null or jsonb_typeof(v_item -> 'preco_unitario') = 'null' then
        v_preco := null;
      elsif jsonb_typeof(v_item -> 'preco_unitario') <> 'number' then
        raise exception 'invalid_input: preco_unitario tem de ser numero ou null' using errcode = '22023';
      else
        v_preco := (v_item ->> 'preco_unitario')::numeric;
        if v_preco < 0 or v_preco <> round(v_preco, 2) or v_preco >= 10000000000 then
          raise exception 'invalid_input: preco_unitario tem de ser >= 0 com ate 2 casas' using errcode = '22023';
        end if;
      end if;
      if v_itens @> jsonb_build_array(jsonb_build_object('product_id', v_pid)) then
        raise exception 'invalid_input: produto repetido na lista' using errcode = '22023';
      end if;
      v_itens := v_itens || jsonb_build_array(jsonb_build_object('product_id', v_pid, 'quantidade', v_qtd::int, 'preco_unitario', v_preco));
    end loop;
  end if;

  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent']::tenant_role[]) then
    raise exception 'papel_negado: seu papel nesta empresa nao fecha negocio' using errcode = '42501';
  end if;

  select d.owner_id
    into v_owner_id
    from public.deals d
   where d.id = p_deal_id
     and d.tenant_id = p_tenant_id;
  if not found then
    raise exception 'linha_de_outro_tenant: o negocio nao pertence a empresa informada' using errcode = '42501';
  end if;

  -- Agent: so o deal que a RLS dele ve ("Agents manage own deals").
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[])
     and not public.agent_sees_deal(p_tenant_id, v_owner_id) then
    raise exception 'papel_negado: agente so fecha negocio que e dele ou sem dono' using errcode = '42501';
  end if;

  if p_lost_reason_id is not null then
    perform 1
       from public.deal_lost_reasons r
      where r.id = p_lost_reason_id
        and r.tenant_id = p_tenant_id;
    if not found then
      raise exception 'linha_de_outro_tenant: o motivo nao pertence a empresa informada' using errcode = '42501';
    end if;
  end if;

  -- Produtos: do mesmo tenant e ativos.
  v_value := p_value;
  if p_items is not null then
    select count(*) into v_n
      from jsonb_array_elements(v_itens) i
      join public.products p on p.id = (i ->> 'product_id')::uuid and p.tenant_id = p_tenant_id;
    if v_n <> jsonb_array_length(v_itens) then
      raise exception 'linha_de_outro_tenant: produto nao pertence a empresa informada' using errcode = '42501';
    end if;
    perform 1
       from jsonb_array_elements(v_itens) i
       join public.products p on p.id = (i ->> 'product_id')::uuid and p.tenant_id = p_tenant_id
      where not coalesce(p.active, false);
    if found then
      raise exception 'produto_inativo: so produto ativo entra na venda' using errcode = '22023';
    end if;
    select sum((i ->> 'quantidade')::int * (i ->> 'preco_unitario')::numeric)
      into v_soma
      from jsonb_array_elements(v_itens) i
     where jsonb_typeof(i -> 'preco_unitario') = 'number';
    v_value := coalesce(p_value, v_soma);
  end if;

  -- §8 46: o fechamento mora no núcleo (o mesmo do follow-up).
  if public.fechar_deal_nucleo(p_tenant_id, p_deal_id, p_outcome, v_value, p_lost_reason_id, null) = 'sem_etapa' then
    raise exception 'etapa_ausente: a empresa nao tem a etapa de %', p_outcome using errcode = '22023';
  end if;

  if p_items is not null then
    delete from public.deal_items where tenant_id = p_tenant_id and deal_id = p_deal_id;
    insert into public.deal_items (tenant_id, deal_id, product_id, quantidade, preco_unitario, criado_por)
    select p_tenant_id, p_deal_id, (i ->> 'product_id')::uuid, (i ->> 'quantidade')::int,
           case when jsonb_typeof(i -> 'preco_unitario') = 'number' then (i ->> 'preco_unitario')::numeric end,
           auth.uid()
      from jsonb_array_elements(v_itens) i;
  end if;

  -- RELIDO, e nao `returning`: o `trg_deal_stage_history` e AFTER e atualiza
  -- `stage_entered_at` no fim do UPDATE; o `returning` traria o de antes.
  select d.stage_id, d.won_at, d.lost_at, d.stage_entered_at, d.value
    into v_stage_id, v_won_at, v_lost_at, v_entered, v_value
    from public.deals d
   where d.id = p_deal_id
     and d.tenant_id = p_tenant_id;

  return json_build_object(
    'tenant_id',        p_tenant_id,
    'deal_id',          p_deal_id,
    'stage_id',         v_stage_id,
    'outcome',          p_outcome,
    'won_at',           v_won_at,
    'lost_at',          v_lost_at,
    'lost_reason_id',   p_lost_reason_id,
    'stage_entered_at', v_entered,
    'value',            v_value,
    'itens',            case when p_items is null then null else jsonb_array_length(v_itens) end
  );
end;
$function$;

revoke all on function public.close_deal(uuid, uuid, text, numeric, uuid, jsonb) from public, anon;
grant execute on function public.close_deal(uuid, uuid, text, numeric, uuid, jsonb) to authenticated, service_role;
