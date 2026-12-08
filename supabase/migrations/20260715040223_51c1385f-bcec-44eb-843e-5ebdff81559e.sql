-- RPC para criar nova empresa (tenant) e virar owner atomicamente
CREATE OR REPLACE FUNCTION public.create_tenant(_name text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  new_tenant_id uuid;
  uid uuid := auth.uid();
BEGIN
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
$$;

GRANT EXECUTE ON FUNCTION public.create_tenant(text) TO authenticated;