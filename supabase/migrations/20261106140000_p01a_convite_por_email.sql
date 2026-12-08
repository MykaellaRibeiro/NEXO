-- ============================================================================
-- P01 · A · convite por email (docs/05-BACKEND.md §2.1 `tenant_invites`)
-- ============================================================================
-- A Wolf cria a empresa, configura e convida cada pessoa do cliente por email.
-- Quem recebe define a senha em /convite/<token> e SO ENTAO vira membro
-- (`accept_tenant_invite`). Por isso a conta criada pelo `invite-member`
-- (`raw_user_meta_data ? 'invite_token'`) nao ganha empresa no `handle_new_user`:
-- nem tenant proprio, nem o resgate por email. Sem isso o convite virava
-- "aceito" no instante do envio (antes da senha) e nao dava para listar,
-- reenviar nem cancelar. Divergencia com o BACKEND §2.1 (que manda o trigger
-- inserir o membro) registrada na §8 do PLANO; o "Pronto quando" da D15 ja
-- dizia "depois de accept_invite, a pessoa esta em tenant_members".
--
-- So aditiva em tabela: 2 colunas novas (nulas), default de validade 14 -> 7
-- dias (so linhas novas), indice unico pendente passa a ignorar cancelado.
-- O filtro de cancelado no gatilho de escalada fica na migration C, que
-- reescreve o mesmo gatilho.
-- ============================================================================

alter table public.tenant_invites
  add column if not exists canceled_at timestamptz null,
  add column if not exists sent_via text null;

alter table public.tenant_invites drop constraint if exists tenant_invites_sent_via_check;
alter table public.tenant_invites
  add constraint tenant_invites_sent_via_check check (sent_via in ('email', 'link_only'));

comment on column public.tenant_invites.canceled_at is
  'P01: convite cancelado (cancel_invite, ou reenvio que troca o token). Cancelado nao e aceito por ninguem.';
comment on column public.tenant_invites.sent_via is
  'P01: email = invite-member mandou o email do Auth (conta nova); link_only = conta ja existia, nada enviado, o link e copiado na Equipe. Nulo = convite anterior a P01.';

alter table public.tenant_invites alter column expires_at set default (now() + interval '7 days');

-- Um pendente por email por empresa; cancelado nao conta mais.
drop index if exists public.tenant_invites_pendente_por_email_uniq;
create unique index tenant_invites_pendente_por_email_uniq
  on public.tenant_invites (tenant_id, lower(email))
  where accepted_at is null and canceled_at is null;

-- ----------------------------------------------------------------------------
-- handle_new_user: corpo vivo (pg_get_functiondef em 06/11/2026, igual a
-- 20260909170000) com DUAS mudancas: (1) conta do invite-member sai antes do
-- resgate e da empresa propria; (2) o resgate ignora convite cancelado.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  new_tenant_id uuid;
  invite_row record;
  has_invite boolean := false;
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

  -- P01: conta criada pelo invite-member. Entra na empresa so no
  -- accept_tenant_invite, depois de definir a senha. Nenhuma empresa nova.
  IF NEW.raw_user_meta_data ? 'invite_token' THEN
    RETURN NEW;
  END IF;

  -- Resgatar convites pendentes pelo email
  FOR invite_row IN
    SELECT * FROM public.tenant_invites
    WHERE lower(email) = lower(NEW.email)
      AND accepted_at IS NULL
      AND canceled_at IS NULL
      AND expires_at > now()
  LOOP
    has_invite := true;
    INSERT INTO public.tenant_members (tenant_id, user_id, role)
    VALUES (invite_row.tenant_id, NEW.id, invite_row.role)
    ON CONFLICT (tenant_id, user_id) DO NOTHING;
    UPDATE public.tenant_invites
      SET accepted_at = now(), accepted_by = NEW.id, updated_at = now()
      WHERE id = invite_row.id;
  END LOOP;

  -- Se não havia convite, cria tenant próprio e vira owner
  IF NOT has_invite THEN
    INSERT INTO public.tenants (name, created_by)
    VALUES (COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.email, 'Minha Empresa'), NEW.id)
    RETURNING id INTO new_tenant_id;
    INSERT INTO public.tenant_members (tenant_id, user_id, role)
    VALUES (new_tenant_id, NEW.id, 'owner');
  END IF;

  RETURN NEW;
END;
$function$;

-- ----------------------------------------------------------------------------
-- accept_tenant_invite: corpo vivo com uma mudanca: convite cancelado nao vale.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.accept_tenant_invite(_token text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid uuid := auth.uid();
  uemail text;
  inv record;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  SELECT lower(email) INTO uemail FROM auth.users WHERE id = uid;

  SELECT * INTO inv FROM public.tenant_invites
  WHERE token = _token AND accepted_at IS NULL AND canceled_at IS NULL AND expires_at > now();

  IF inv IS NULL THEN
    RAISE EXCEPTION 'invalid_or_expired_invite';
  END IF;

  IF lower(inv.email) <> uemail THEN
    RAISE EXCEPTION 'invite_email_mismatch';
  END IF;

  INSERT INTO public.tenant_members (tenant_id, user_id, role)
  VALUES (inv.tenant_id, uid, inv.role)
  ON CONFLICT (tenant_id, user_id) DO NOTHING;

  UPDATE public.tenant_invites
  SET accepted_at = now(), accepted_by = uid, updated_at = now()
  WHERE id = inv.id;

  RETURN inv.tenant_id;
END;
$function$;
