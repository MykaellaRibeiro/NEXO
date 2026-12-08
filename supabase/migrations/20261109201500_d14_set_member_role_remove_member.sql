-- D14 (resto), etapa A · `set_member_role` e `remove_member`. ADITIVA: só as duas
-- funções. A escrita direta em `tenant_members`/`tenant_invites` (policies ALL) sai
-- na etapa B, DEPOIS de a tela (Team.tsx) estar publicada chamando estas RPCs.
--
-- Regras (§8 item 31 + decisões da D14):
--   - quem chama: owner ou admin do tenant;
--   - ninguém muda o próprio papel nem se remove (o owner sai pela `hand_over_tenant`);
--   - admin não mexe em owner: não rebaixa, não remove e não promove ninguém a owner
--     (promover a owner: só owner);
--   - o último owner nunca deixa de ser owner nem sai;
--   - remover = DELETE da linha (como a tela faz hoje); o gatilho
--     `propagar_tenant_member_para_team_member` desativa o `team_members`.
-- SECURITY DEFINER: BYPASSAM RLS. Papel conferido na primeira linha e toda leitura
-- e escrita com `tenant_id = p_tenant_id`. O gatilho
-- `prevent_tenant_member_self_escalation` continua valendo por baixo (auth.uid()).

create or replace function public.set_member_role(p_tenant_id uuid, p_user_id uuid, p_role tenant_role)
 returns json
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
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

create or replace function public.remove_member(p_tenant_id uuid, p_user_id uuid)
 returns json
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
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

revoke all on function public.set_member_role(uuid, uuid, tenant_role) from public, anon;
revoke all on function public.remove_member(uuid, uuid) from public, anon;
grant execute on function public.set_member_role(uuid, uuid, tenant_role) to authenticated;
grant execute on function public.remove_member(uuid, uuid) to authenticated;
