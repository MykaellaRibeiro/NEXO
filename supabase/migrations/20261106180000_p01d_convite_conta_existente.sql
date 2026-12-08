-- ============================================================================
-- P01 · D · convite para conta existente, leitura do convite por RPC, fim do
-- resgate automatico no cadastro (Codex C1 e C2)
-- ============================================================================
-- 1. handle_new_user: cadastro direto NAO entra mais nas empresas com convite
--    pendente pelo email. Entrar numa empresa e so pelo accept_tenant_invite
--    (que exige sessao com o email do convite). Conta do invite-member
--    (`invite_token` no metadata) continua sem empresa propria.
-- 2. get_invite_by_token: a tela /convite le o convite por aqui (DEFINER, so
--    autenticado) e recebe so empresa, papel, email mascarado, estado, se o
--    email confere com a sessao e se a conta ainda precisa definir senha.
--    O token nunca volta, nem o email inteiro.
-- 3. Sai a policy "Invitee reads invite by email": era a leitura direta de
--    tenant_invites pelo token na /convite, que deixou de existir.
--    `current_user_email()` fica sem uso (§8; apagar na D40).
--
-- "Precisa definir senha" (decisao da P01): conta nascida de convite
-- (`invited_at` preenchido) que ainda nao marcou `senha_definida` no metadata.
-- A /convite grava `senha_definida: true` junto com a senha (updateUser).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- handle_new_user: corpo da 20261106140000 SEM o resgate por email.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  new_tenant_id uuid;
BEGIN
  -- `email` junto do `full_name`: mesma linha, mesmo escritor.
  INSERT INTO public.profiles (user_id, full_name, email)
  VALUES (NEW.id, NEW.raw_user_meta_data ->> 'full_name', NEW.email);

  -- Papel legado
  IF (SELECT COUNT(*) FROM public.user_roles) = 0 THEN
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'admin');
  ELSE
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'user');
  END IF;

  -- Conta criada pelo invite-member: entra na empresa so no
  -- accept_tenant_invite, depois de definir a senha. Nenhuma empresa nova.
  IF NEW.raw_user_meta_data ? 'invite_token' THEN
    RETURN NEW;
  END IF;

  -- Cadastro direto: empresa propria e owner. Convite pendente para o mesmo
  -- email NAO e aceito aqui (P01 · Codex C2): so pelo accept_tenant_invite.
  INSERT INTO public.tenants (name, created_by)
  VALUES (COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.email, 'Minha Empresa'), NEW.id)
  RETURNING id INTO new_tenant_id;
  INSERT INTO public.tenant_members (tenant_id, user_id, role)
  VALUES (new_tenant_id, NEW.id, 'owner');

  RETURN NEW;
END;
$function$;

-- ----------------------------------------------------------------------------
-- get_invite_by_token
-- ----------------------------------------------------------------------------
create or replace function public.get_invite_by_token(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_inv record;
  v_user record;
  v_estado text;
  v_local text;
begin
  if v_uid is null then
    raise exception 'forbidden' using errcode = 'P0001', detail = 'Entre na sua conta para ver o convite.';
  end if;

  select i.email, i.role, i.accepted_at, i.canceled_at, i.expires_at, t.name as empresa
    into v_inv
    from public.tenant_invites i
    join public.tenants t on t.id = i.tenant_id
   where i.token = p_token;

  if not found then
    return jsonb_build_object('estado', 'inexistente');
  end if;

  v_estado := case
    when v_inv.accepted_at is not null then 'aceito'
    when v_inv.canceled_at is not null then 'cancelado'
    when v_inv.expires_at <= now() then 'vencido'
    else 'pendente'
  end;

  select u.email, u.invited_at, u.raw_user_meta_data
    into v_user
    from auth.users u
   where u.id = v_uid;

  v_local := split_part(v_inv.email, '@', 1);

  return jsonb_build_object(
    'estado', v_estado,
    'empresa', v_inv.empresa,
    'papel', v_inv.role::text,
    'email_mascarado', left(v_local, 1) || '***@' || split_part(v_inv.email, '@', 2),
    'email_confere', lower(coalesce(v_user.email, '')) = lower(v_inv.email),
    'precisa_senha', v_user.invited_at is not null
                     and not coalesce((v_user.raw_user_meta_data ->> 'senha_definida')::boolean, false)
  );
end;
$$;

revoke all on function public.get_invite_by_token(text) from public, anon;
grant execute on function public.get_invite_by_token(text) to authenticated;

comment on function public.get_invite_by_token(text) is
  'P01: leitura do convite pela /convite (so autenticado). Devolve estado, empresa, papel, email mascarado, email_confere e precisa_senha (conta de convite sem senha_definida). Nunca o token nem o email inteiro.';

-- ----------------------------------------------------------------------------
-- A leitura direta pelo token saiu da /convite: a policy fica sem uso.
-- ----------------------------------------------------------------------------
drop policy if exists "Invitee reads invite by email" on public.tenant_invites;
