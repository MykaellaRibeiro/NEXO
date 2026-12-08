-- D14 · correção do Codex (10/11), BLOQUEIA: em `set_member_role` e `remove_member`, duas
-- chamadas concorrentes (cada uma rebaixando/removendo um dono diferente) contavam os
-- donos antes de a outra gravar e deixavam a empresa SEM dono. Agora a linha de
-- `tenants` é travada (`for update`) antes de travar o membro e contar os donos.
-- Corpos iguais aos de 20261109201500, só com a trava. Mesma assinatura; `create or
-- replace` mantém os grants (authenticated, service_role).

CREATE OR REPLACE FUNCTION public.set_member_role(p_tenant_id uuid, p_user_id uuid, p_role tenant_role)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid    uuid := auth.uid();
  v_atual  tenant_role;
  v_owners int;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if p_user_id is null or p_role is null then
    raise exception 'invalid_input: informe o membro e o papel' using errcode = '22023';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception 'papel_negado: so o dono ou um administrador muda papel' using errcode = '42501';
  end if;
  if p_user_id = v_uid then
    raise exception 'invalid_input: voce nao muda o proprio papel' using errcode = '22023';
  end if;

  -- Codex (10/11): uma alteração de dono por empresa de cada vez. Sem esta trava, duas
  -- chamadas concorrentes contavam 2 donos cada uma e rebaixavam/removiam os dois.
  -- Ordem fixa (empresa, depois membro) em set_member_role e remove_member.
  perform 1 from public.tenants t where t.id = p_tenant_id for update;

  select tm.role into v_atual
    from public.tenant_members tm
   where tm.tenant_id = p_tenant_id and tm.user_id = p_user_id
   for update;
  if not found then
    raise exception 'linha_de_outro_tenant: o membro nao pertence a empresa informada' using errcode = '42501';
  end if;

  -- Owner (atual ou novo) é assunto só do owner.
  if (v_atual = 'owner' or p_role = 'owner')
     and not public.has_tenant_role(p_tenant_id, array['owner']::tenant_role[]) then
    raise exception 'papel_negado: so o dono mexe em dono' using errcode = '42501';
  end if;

  if v_atual = 'owner' and p_role <> 'owner' then
    select count(*) into v_owners
      from public.tenant_members tm where tm.tenant_id = p_tenant_id and tm.role = 'owner';
    if v_owners <= 1 then
      raise exception 'ultimo_dono: a empresa precisa de pelo menos um dono' using errcode = '22023';
    end if;
  end if;

  if v_atual is distinct from p_role then
    update public.tenant_members tm
       set role = p_role
     where tm.tenant_id = p_tenant_id and tm.user_id = p_user_id;
  end if;

  return json_build_object('tenant_id', p_tenant_id, 'user_id', p_user_id, 'role', p_role);
end;
$function$;

CREATE OR REPLACE FUNCTION public.remove_member(p_tenant_id uuid, p_user_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid    uuid := auth.uid();
  v_atual  tenant_role;
  v_owners int;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if p_user_id is null then
    raise exception 'invalid_input: informe o membro' using errcode = '22023';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception 'papel_negado: so o dono ou um administrador remove membro' using errcode = '42501';
  end if;
  if p_user_id = v_uid then
    raise exception 'invalid_input: voce nao remove a si mesmo' using errcode = '22023';
  end if;

  -- Codex (10/11): uma alteração de dono por empresa de cada vez. Sem esta trava, duas
  -- chamadas concorrentes contavam 2 donos cada uma e rebaixavam/removiam os dois.
  -- Ordem fixa (empresa, depois membro) em set_member_role e remove_member.
  perform 1 from public.tenants t where t.id = p_tenant_id for update;

  select tm.role into v_atual
    from public.tenant_members tm
   where tm.tenant_id = p_tenant_id and tm.user_id = p_user_id
   for update;
  if not found then
    raise exception 'linha_de_outro_tenant: o membro nao pertence a empresa informada' using errcode = '42501';
  end if;

  if v_atual = 'owner' then
    if not public.has_tenant_role(p_tenant_id, array['owner']::tenant_role[]) then
      raise exception 'papel_negado: so o dono remove dono' using errcode = '42501';
    end if;
    select count(*) into v_owners
      from public.tenant_members tm where tm.tenant_id = p_tenant_id and tm.role = 'owner';
    if v_owners <= 1 then
      raise exception 'ultimo_dono: a empresa precisa de pelo menos um dono' using errcode = '22023';
    end if;
  end if;

  delete from public.tenant_members tm
   where tm.tenant_id = p_tenant_id and tm.user_id = p_user_id;

  return json_build_object('tenant_id', p_tenant_id, 'user_id', p_user_id, 'removido', true);
end;
$function$;
