-- ============================================================================
-- Revisao final (27/09) — transfer_conversation recusa membro `disabled`.
--
-- Desde o B2.3a, remover alguem do tenant marca team_members.status =
-- 'disabled' (a linha fica, para o historico). O RPC checava so o tenant do
-- membro: a conversa e todos os deals do contato podiam ir para quem nao tem
-- mais acesso, e o lead sumia de toda pasta "Minhas". O orquestrador ja ignora
-- `disabled` para dizer o nome ao lead (c87554d); aqui a regra passa a valer
-- tambem para a troca manual. 'invited' continua aceito (fora deste item).
--
-- Unica mudanca no corpo: o select do membro de destino le `status` e recusa
-- 'disabled' com 42501 `membro_desativado`. Assinatura, retorno e grants iguais
-- (20260926190000). SECURITY DEFINER: bypassa RLS; tenant e papel checados antes.
-- ============================================================================
create or replace function public.transfer_conversation(p_tenant_id uuid, p_conversation_id uuid, p_to_member_id uuid, p_reason text DEFAULT NULL::text)
returns json
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid       uuid := auth.uid();
  v_contato   uuid;
  v_from      uuid;
  v_to_name   text;
  v_to_status text;
  v_deal_ids  uuid[];
  v_deal_id   uuid;
begin
  if v_uid is null then
    raise exception 'sem sessao' using errcode = '42501';
  end if;
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent']::tenant_role[]) then
    raise exception 'papel_negado: seu papel nesta empresa nao transfere conversa' using errcode = '42501';
  end if;

  select c.contact_id, c.assigned_user_id
    into v_contato, v_from
    from public.conversations c
   where c.id = p_conversation_id
     and c.tenant_id = p_tenant_id;

  if not found then
    raise exception 'linha_de_outro_tenant: a conversa nao pertence a empresa informada' using errcode = '42501';
  end if;

  -- Agent: so a conversa que a RLS dele ve ("Agents manage own conversations").
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[])
     and not public.agent_sees_contact(p_tenant_id, v_contato) then
    raise exception 'papel_negado: agente so transfere conversa que ve' using errcode = '42501';
  end if;

  -- NULL = desatribuir. Com valor, o membro tem que ser deste tenant e ativo.
  if p_to_member_id is not null then
    select m.name, m.status
      into v_to_name, v_to_status
      from public.team_members m
     where m.id = p_to_member_id
       and m.tenant_id = p_tenant_id;

    if not found then
      raise exception 'linha_de_outro_tenant: o membro nao pertence a empresa informada' using errcode = '42501';
    end if;

    if v_to_status = 'disabled' then
      raise exception 'membro_desativado: esse membro foi removido da empresa' using errcode = '42501';
    end if;
  end if;

  update public.conversations
     set assigned_user_id = p_to_member_id
   where id = p_conversation_id
     and tenant_id = p_tenant_id;

  if v_contato is not null then
    with upd as (
      update public.deals d
         set owner_id = p_to_member_id
       where d.contact_id = v_contato
         and d.tenant_id  = p_tenant_id
      returning d.id, d.created_at
    )
    select coalesce(array_agg(u.id order by u.created_at desc), '{}'::uuid[])
      into v_deal_ids
      from upd u;
  else
    v_deal_ids := '{}'::uuid[];
  end if;

  v_deal_id := case when coalesce(array_length(v_deal_ids, 1), 0) > 0
                    then v_deal_ids[1]
                    else null
               end;

  insert into public.conversation_transfers (
    tenant_id, conversation_id, deal_id, from_member_id, to_member_id, actor_user_id, reason
  ) values (
    p_tenant_id,
    p_conversation_id,
    v_deal_id,
    v_from,
    p_to_member_id,
    v_uid,
    nullif(btrim(coalesce(p_reason, '')), '')
  );

  return json_build_object(
    'tenant_id',       p_tenant_id,
    'conversation_id', p_conversation_id,
    'deal_id',         v_deal_id,
    'deal_ids',        to_json(v_deal_ids),
    'from_member_id',  v_from,
    'to_member_id',    p_to_member_id,
    'to_member_name',  v_to_name
  );
end;
$function$;

revoke all on function public.transfer_conversation(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.transfer_conversation(uuid, uuid, uuid, text) to authenticated, service_role;
