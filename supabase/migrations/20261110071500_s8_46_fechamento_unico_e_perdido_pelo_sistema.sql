-- §8 46 · o follow-up fecha como Perdido pelo MESMO núcleo da `close_deal` (decisão do
-- tech lead em 10/11). Hoje o `followup-sweeper` faz UPDATE direto em `deals` (acha o
-- Perdido pelo título e não grava `stage = 'lost'`). Aqui:
--   1. o núcleo do fechamento sai da `close_deal` para `fechar_deal_nucleo` (sem execute
--      para ninguém além do dono; só é chamado de dentro das duas funções abaixo);
--   2. a `close_deal` chama o núcleo DEPOIS das checagens de papel — mesma assinatura,
--      mesmos grants (`create or replace` mantém o ACL), mesmos campos gravados;
--   3. `fechar_deal_perdido_sistema`, só para `service_role` (o cron do follow-up).
-- A troca no `followup-sweeper` é da sessão B, depois desta migration.

-- 1. NÚCLEO. SECURITY INVOKER: roda com o papel de quem chama, e quem chama são as duas
--    funções DEFINER abaixo. Sem execute para public/anon/authenticated/service_role.
--    Etapa pelo `kind` (há no máximo uma por empresa: `pipeline_stages_um_<kind>_por_tenant`),
--    nunca pelo título. `p_stage_id_lido` não nulo = trava otimista: só fecha se o
--    negócio ainda estiver na etapa lida (o WHERE é reavaliado depois do commit de quem
--    chegou antes). Devolve 'fechado' | 'sem_etapa' | 'corrida_perdida'.
create or replace function public.fechar_deal_nucleo(
  p_tenant_id uuid,
  p_deal_id uuid,
  p_outcome text,
  p_value numeric,
  p_lost_reason_id uuid,
  p_stage_id_lido uuid
)
 returns text
 language plpgsql
 security invoker
 set search_path to 'public'
as $function$
declare
  v_stage_id uuid;
begin
  select s.id
    into v_stage_id
    from public.pipeline_stages s
   where s.tenant_id = p_tenant_id
     and s.kind = p_outcome;
  if not found then
    return 'sem_etapa';
  end if;

  update public.deals d
     set stage_id       = v_stage_id,
         stage          = p_outcome,
         won_at         = case when p_outcome = 'won'  then now() end,
         lost_at        = case when p_outcome = 'lost' then now() end,
         lost_reason_id = p_lost_reason_id,
         lost_reason    = null,
         value          = coalesce(p_value, d.value)
   where d.id = p_deal_id
     and d.tenant_id = p_tenant_id
     and (p_stage_id_lido is null or d.stage_id = p_stage_id_lido);
  if not found then
    return 'corrida_perdida';
  end if;

  return 'fechado';
end;
$function$;

revoke all on function public.fechar_deal_nucleo(uuid, uuid, text, numeric, uuid, uuid)
  from public, anon, authenticated, service_role;

-- 2. `close_deal`: as checagens de antes, na mesma ordem e com as mesmas mensagens; o
--    UPDATE passou para o núcleo (sem trava de etapa, como antes).
create or replace function public.close_deal(p_tenant_id uuid, p_deal_id uuid, p_outcome text, p_value numeric DEFAULT NULL::numeric, p_lost_reason_id uuid DEFAULT NULL::uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner_id uuid;
  v_stage_id uuid;
  v_won_at   timestamptz;
  v_lost_at  timestamptz;
  v_entered  timestamptz;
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

  -- §8 46: o fechamento mora no núcleo (o mesmo do follow-up).
  if public.fechar_deal_nucleo(p_tenant_id, p_deal_id, p_outcome, p_value, p_lost_reason_id, null) = 'sem_etapa' then
    raise exception 'etapa_ausente: a empresa nao tem a etapa de %', p_outcome using errcode = '22023';
  end if;

  -- RELIDO, e nao `returning`: o `trg_deal_stage_history` e AFTER e atualiza
  -- `stage_entered_at` no fim do UPDATE; o `returning` traria o de antes.
  select d.stage_id, d.won_at, d.lost_at, d.stage_entered_at
    into v_stage_id, v_won_at, v_lost_at, v_entered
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
    'stage_entered_at', v_entered
  );
end;
$function$;

-- 3. O FOLLOW-UP. SECURITY DEFINER e SÓ para `service_role` (o cron, sem usuário: a
--    `close_deal` o recusaria no `has_tenant_role`). Só os 2 motivos de fábrica do
--    follow-up, achados pela `system_key` DENTRO da empresa. Empresa arquivada
--    (`deleted_at`) ou inexistente é recusada com erro. O histórico sai com fonte
--    'automacao' (o `trg_deal_stage_history` lê o papel do JWT do PostgREST).
--    Devolve 'fechado' | 'corrida_perdida' | 'sem_etapa' | 'sem_motivo'.
create or replace function public.fechar_deal_perdido_sistema(
  p_tenant_id uuid,
  p_deal_id uuid,
  p_stage_id_lido uuid,
  p_system_key text
)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_motivo uuid;
begin
  if p_tenant_id is null or p_deal_id is null or p_stage_id_lido is null then
    raise exception 'invalid_input: informe a empresa, o negocio e a etapa lida' using errcode = '22023';
  end if;

  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.deleted_at is null) then
    raise exception 'empresa_arquivada: a empresa esta arquivada ou nao existe' using errcode = '42501';
  end if;

  if p_system_key is null or p_system_key not in ('sem_resposta', 'sem_interesse') then
    return 'sem_motivo';
  end if;

  select r.id
    into v_motivo
    from public.deal_lost_reasons r
   where r.tenant_id = p_tenant_id
     and r.system_key = p_system_key;
  if not found then
    return 'sem_motivo';
  end if;

  return public.fechar_deal_nucleo(p_tenant_id, p_deal_id, 'lost', null, v_motivo, p_stage_id_lido);
end;
$function$;

revoke all on function public.fechar_deal_perdido_sistema(uuid, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.fechar_deal_perdido_sistema(uuid, uuid, uuid, text) to service_role;
