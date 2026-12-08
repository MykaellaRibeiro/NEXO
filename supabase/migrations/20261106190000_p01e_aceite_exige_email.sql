-- ============================================================================
-- P01 · E · accept_tenant_invite recusa conta sem email (Codex)
-- ============================================================================
-- `lower(inv.email) <> uemail` com `uemail` NULL (conta sem email, por exemplo
-- só telefone) da NULL, o IF nao dispara e o aceite passava para qualquer
-- token. Agora: conta sem email -> `forbidden`; comparacao com IS DISTINCT FROM.
-- Corpo da 20261106140000 com so essas duas mudancas.
-- ============================================================================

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

  -- Sem email na conta nao ha como provar que o convite e dela.
  IF uemail IS NULL OR btrim(uemail) = '' THEN
    RAISE EXCEPTION 'forbidden' USING DETAIL = 'Conta sem email não aceita convite.';
  END IF;

  SELECT * INTO inv FROM public.tenant_invites
  WHERE token = _token AND accepted_at IS NULL AND canceled_at IS NULL AND expires_at > now();

  IF inv IS NULL THEN
    RAISE EXCEPTION 'invalid_or_expired_invite';
  END IF;

  IF lower(inv.email) IS DISTINCT FROM uemail THEN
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
