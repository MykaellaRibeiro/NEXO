-- W02 · so a equipe Wolf (platform_admins) cria empresa; selo "Equipe Wolf".
-- Backup por SQL antes (fora do repo): C:\Users\wolfa\nexo-dumps\W02-2026-11-06.
-- Empresas que ja existem: nada muda. RLS de tabela de cliente: nada muda,
-- exceto a policy de INSERT em `tenants` (decisao W02, opcao 1).
-- Quem e da Wolf no front: `is_platform_admin()` (ja existe, DEFINER, so le a
-- linha do proprio `auth.uid()`, grant `authenticated`) — nao ha RPC nova para
-- isso (regra: nao criar caminho paralelo).

-- ============================================================================
-- 1. create_tenant: so a Wolf. Corpo vigente + a primeira linha.
-- ============================================================================
create or replace function public.create_tenant(_name text)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
DECLARE
  new_tenant_id uuid;
  uid uuid := auth.uid();
BEGIN
  -- W02: so a equipe Wolf cria empresa.
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'forbidden: Só a equipe Wolf cria empresas.' USING ERRCODE = '42501';
  END IF;
  IF uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;
  IF _name IS NULL OR length(trim(_name)) = 0 THEN
    RAISE EXCEPTION 'name_required';
  END IF;
  INSERT INTO public.tenants (name, created_by)
  VALUES (trim(_name), uid)
  RETURNING id INTO new_tenant_id;
  INSERT INTO public.tenant_members (tenant_id, user_id, role)
  VALUES (new_tenant_id, uid, 'owner');
  RETURN new_tenant_id;
END;
$function$;

-- §8 item 30: tirava EXECUTE de PUBLIC.
revoke all on function public.create_tenant(text) from public, anon;
grant execute on function public.create_tenant(text) to authenticated;

-- ============================================================================
-- 2. handle_new_user: cadastro direto NAO cria empresa (a conta e criada; quem
--    entra sem empresa ve "Peca o convite"). Corpo vigente sem o bloco que
--    criava `tenants` + `tenant_members`.
-- ============================================================================
create or replace function public.handle_new_user()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
BEGIN
  INSERT INTO public.profiles (user_id, full_name, email)
  VALUES (NEW.id, NEW.raw_user_meta_data ->> 'full_name', NEW.email);
  IF (SELECT COUNT(*) FROM public.user_roles) = 0 THEN
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'admin');
  ELSE
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'user');
  END IF;
  -- W02: nenhuma empresa nasce aqui (com ou sem `invite_token`). Empresa nova
  -- so pela `create_tenant` (equipe Wolf); cliente entra por convite.
  RETURN NEW;
END;
$function$;

-- ============================================================================
-- 3. Sem INSERT direto em `tenants` pela API (qualquer logado criava empresa
--    por `POST /rest/v1/tenants`). As outras 3 policies de `tenants` ficam.
-- ============================================================================
drop policy "Authenticated create tenants" on public.tenants;

-- ============================================================================
-- 4. Quais membros de UMA empresa sao da equipe Wolf — para quem e membro dela
--    (ou da plataforma). Nunca expoe `platform_admins` inteiro: so os user_ids
--    que JA sao membros daquela empresa.
-- ============================================================================
create or replace function public.membros_equipe_wolf(p_tenant_id uuid)
 returns table(user_id uuid)
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
begin
  if p_tenant_id is null then
    raise exception 'invalid_input: informe p_tenant_id' using errcode = '22023';
  end if;
  if not (public.is_tenant_member(p_tenant_id) or public.is_platform_admin()) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  return query
  select tm.user_id
    from public.tenant_members tm
    join public.platform_admins pa on pa.user_id = tm.user_id
   where tm.tenant_id = p_tenant_id;
end;
$function$;

revoke all on function public.membros_equipe_wolf(uuid) from public, anon;
grant execute on function public.membros_equipe_wolf(uuid) to authenticated;
