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
          AND i.expires_at > now()
      ) INTO has_valid_invite;

      IF has_valid_invite THEN
        RETURN NEW;
      END IF;

      RAISE EXCEPTION 'cannot_self_assign_membership';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.role IS DISTINCT FROM NEW.role THEN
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

DROP TRIGGER IF EXISTS prevent_tenant_member_self_escalation ON public.tenant_members;
CREATE TRIGGER prevent_tenant_member_self_escalation
BEFORE INSERT OR UPDATE ON public.tenant_members
FOR EACH ROW EXECUTE FUNCTION public.prevent_tenant_member_self_escalation();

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
  WHERE token = _token AND accepted_at IS NULL AND expires_at > now();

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

REVOKE ALL ON FUNCTION public.accept_tenant_invite(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_tenant_invite(text) TO authenticated;