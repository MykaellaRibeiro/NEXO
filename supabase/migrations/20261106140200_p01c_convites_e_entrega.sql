-- ============================================================================
-- P01 · C · convites pendentes, cancelar convite, entregar a empresa ao cliente
-- ============================================================================
-- list_tenant_invites / cancel_invite: docs/05-BACKEND.md §4.1, liberadas para
-- owner OU admin (o BACKEND diz owner; a Wolf entrega como admin — §8).
-- list_tenant_invites devolve tambem o `token`, para o "Copiar link" do
-- convite link_only (o BACKEND nao lista; o token ja era legivel por
-- owner/admin pela policy da tabela).
--
-- hand_over_tenant: a Wolf (owner que criou e configurou a empresa) passa a
-- ADMIN e sai do time (team_members.status='disabled'), para nao ser o nome
-- dito ao lead no handoff nem receber conversa. So depois que o dono do
-- cliente entrou por convite aceito e esta ativo e com nome. Fora do BACKEND
-- (RPC nova, §8).
-- ============================================================================

create or replace function public.list_tenant_invites(p_tenant_id uuid)
returns table (
  id uuid,
  email text,
  role text,
  created_at timestamptz,
  expires_at timestamptz,
  sent_via text,
  token text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null
     or not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[], auth.uid()) then
    raise exception 'forbidden' using errcode = 'P0001',
      detail = 'Só o dono ou um admin vê os convites da empresa.';
  end if;

  return query
    select i.id, i.email, i.role::text, i.created_at, i.expires_at, i.sent_via, i.token
      from public.tenant_invites i
     where i.tenant_id = p_tenant_id
       and i.accepted_at is null
       and i.canceled_at is null
       and i.expires_at > now()
     order by i.created_at desc;
end;
$$;

revoke all on function public.list_tenant_invites(uuid) from public, anon;
grant execute on function public.list_tenant_invites(uuid) to authenticated;

create or replace function public.cancel_invite(p_tenant_id uuid, p_invite_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null
     or not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[], auth.uid()) then
    raise exception 'forbidden' using errcode = 'P0001',
      detail = 'Só o dono ou um admin cancela convite.';
  end if;

  update public.tenant_invites
     set canceled_at = now()
   where id = p_invite_id
     and tenant_id = p_tenant_id
     and accepted_at is null
     and canceled_at is null;

  if not found then
    raise exception 'not_found' using errcode = 'P0001',
      detail = 'Convite não encontrado, já aceito ou já cancelado.';
  end if;
end;
$$;

revoke all on function public.cancel_invite(uuid, uuid) from public, anon;
grant execute on function public.cancel_invite(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Gatilho de escalada: corpo vivo (pg_get_functiondef em 06/11/2026) com DUAS
-- mudancas: (1) convite cancelado nao autoriza entrar; (2) a troca do proprio
-- papel owner -> admin passa SO quando `hand_over_tenant` marcou, na mesma
-- transacao, `nexo.entrega_tenant` = este tenant. O PostgREST nao expoe
-- set_config e cada chamada e uma transacao: o cliente nao liga essa marca.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_tenant_member_self_escalation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid uuid := auth.uid();
  uemail text;
  has_valid_invite boolean := false;
BEGIN
  -- Service role / trigger internos sem JWT: libera
  IF uid IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT lower(email) INTO uemail FROM auth.users WHERE id = uid;

  IF NEW.user_id = uid THEN
    IF TG_OP = 'INSERT' THEN
      SELECT EXISTS (
        SELECT 1 FROM public.tenant_invites i
        WHERE i.tenant_id = NEW.tenant_id
          AND lower(i.email) = uemail
          AND i.role = NEW.role
          AND i.accepted_at IS NULL
          AND i.canceled_at IS NULL
          AND i.expires_at > now()
      ) INTO has_valid_invite;

      IF has_valid_invite THEN
        RETURN NEW;
      END IF;

      IF NEW.role = 'owner'
         AND NOT EXISTS (
           SELECT 1 FROM public.tenant_members m WHERE m.tenant_id = NEW.tenant_id
         )
         AND EXISTS (
           SELECT 1 FROM public.tenants t
           WHERE t.id = NEW.tenant_id AND t.created_by = uid
         )
      THEN
        RETURN NEW;
      END IF;

      RAISE EXCEPTION 'cannot_self_assign_membership';
    END IF;

    IF TG_OP = 'UPDATE' AND OLD.role IS DISTINCT FROM NEW.role THEN
      -- P01: so a entrega (hand_over_tenant) rebaixa o proprio owner a admin.
      IF OLD.role = 'owner' AND NEW.role = 'admin'
         AND current_setting('nexo.entrega_tenant', true) = NEW.tenant_id::text
      THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'cannot_self_change_role';
    END IF;
  END IF;

  IF NEW.role IN ('owner', 'admin') THEN
    IF NOT public.has_tenant_role(NEW.tenant_id, ARRAY['owner','admin']::tenant_role[], uid) THEN
      RAISE EXCEPTION 'insufficient_privilege_for_role_assignment';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

-- ----------------------------------------------------------------------------
-- hand_over_tenant
-- ----------------------------------------------------------------------------
create or replace function public.hand_over_tenant(p_tenant_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_papel public.tenant_role;
  v_meu_time public.member_status;
  v_candidatos int;
  v_dono uuid;
  v_motivo text;
begin
  if v_uid is null then
    raise exception 'forbidden' using errcode = 'P0001', detail = 'Entre na sua conta para entregar a empresa.';
  end if;

  select m.role into v_papel
    from public.tenant_members m
   where m.tenant_id = p_tenant_id and m.user_id = v_uid;

  -- Dono do cliente: OUTRO owner, que entrou por convite aceito nesta empresa.
  select count(*) into v_candidatos
    from public.tenant_members m
   where m.tenant_id = p_tenant_id
     and m.role = 'owner'
     and m.user_id <> v_uid
     and exists (
       select 1 from public.tenant_invites i
        where i.tenant_id = p_tenant_id
          and i.accepted_by = m.user_id
          and i.accepted_at is not null
     );

  -- ...e que esta ATIVO no time e tem nome no perfil (senao a Renata
  -- continuaria dizendo o nome da Wolf no handoff, ou nenhum).
  select m.user_id into v_dono
    from public.tenant_members m
    join public.team_members tm
      on tm.tenant_id = p_tenant_id and tm.user_id = m.user_id and tm.status = 'active'
    join public.profiles p
      on p.user_id = m.user_id and nullif(btrim(coalesce(p.full_name, '')), '') is not null
   where m.tenant_id = p_tenant_id
     and m.role = 'owner'
     and m.user_id <> v_uid
     and exists (
       select 1 from public.tenant_invites i
        where i.tenant_id = p_tenant_id
          and i.accepted_by = m.user_id
          and i.accepted_at is not null
     )
   order by m.created_at
   limit 1;

  -- Idempotente: quem ja entregou (admin, fora do time) chama de novo e recebe ok.
  if v_papel = 'admin' then
    select tm.status into v_meu_time
      from public.team_members tm
     where tm.tenant_id = p_tenant_id and tm.user_id = v_uid
     order by tm.created_at
     limit 1;
    if v_dono is not null and v_meu_time is distinct from 'active' then
      return jsonb_build_object('ok', true, 'tenant_id', p_tenant_id, 'role', 'admin', 'ja_entregue', true);
    end if;
  end if;

  if v_papel is distinct from 'owner' then
    raise exception 'forbidden' using errcode = 'P0001', detail = 'Só o dono da empresa pode entregá-la ao cliente.';
  end if;

  if v_dono is null then
    if v_candidatos = 0 then
      v_motivo := 'Nenhum outro dono entrou por convite aceito. Convide o dono do cliente com o papel Dono e espere ele aceitar.';
    elsif not exists (
      select 1
        from public.tenant_members m
        join public.team_members tm
          on tm.tenant_id = p_tenant_id and tm.user_id = m.user_id and tm.status = 'active'
       where m.tenant_id = p_tenant_id and m.role = 'owner' and m.user_id <> v_uid
         and exists (select 1 from public.tenant_invites i
                      where i.tenant_id = p_tenant_id and i.accepted_by = m.user_id and i.accepted_at is not null)
    ) then
      v_motivo := 'O dono do cliente não está ativo na equipe. Reative-o na Equipe antes de entregar.';
    else
      v_motivo := 'O dono do cliente está sem nome no perfil. Peça para ele preencher o nome antes da entrega.';
    end if;
    raise exception 'invalid_input' using errcode = 'P0001', detail = v_motivo;
  end if;

  -- Rebaixa quem chamou: a marca vale so nesta transacao e so para este tenant.
  perform set_config('nexo.entrega_tenant', p_tenant_id::text, true);
  update public.tenant_members
     set role = 'admin'
   where tenant_id = p_tenant_id and user_id = v_uid;
  perform set_config('nexo.entrega_tenant', '', true);

  -- Fora do time: nao recebe deal, conversa nem e o nome dito ao lead.
  -- (A troca de papel acima nao mexe em status: propagar_tenant_member_para_team_member.)
  update public.team_members
     set status = 'disabled'
   where tenant_id = p_tenant_id and user_id = v_uid;

  return jsonb_build_object('ok', true, 'tenant_id', p_tenant_id, 'role', 'admin', 'ja_entregue', false);
end;
$$;

revoke all on function public.hand_over_tenant(uuid) from public, anon;
grant execute on function public.hand_over_tenant(uuid) to authenticated;

comment on function public.hand_over_tenant(uuid) is
  'P01: owner (a Wolf) entrega a empresa ao dono do cliente: vira admin e sai do time (team_members disabled). Exige outro owner que entrou por convite aceito, ativo no time e com full_name; senao invalid_input com o motivo no detail. Idempotente.';
