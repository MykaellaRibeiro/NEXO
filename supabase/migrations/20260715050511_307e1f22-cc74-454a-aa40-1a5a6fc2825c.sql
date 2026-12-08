
DROP POLICY IF EXISTS "Authenticated access message_grouping_queue" ON public.message_grouping_queue;
CREATE POLICY "Tenant members access message_grouping_queue" ON public.message_grouping_queue
  FOR ALL TO authenticated
  USING (tenant_id IS NOT NULL AND public.is_tenant_member(tenant_id))
  WITH CHECK (tenant_id IS NOT NULL AND public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS "Authenticated access message_processing_queue" ON public.message_processing_queue;
CREATE POLICY "Tenant members access message_processing_queue" ON public.message_processing_queue
  FOR ALL TO authenticated
  USING (tenant_id IS NOT NULL AND public.is_tenant_member(tenant_id))
  WITH CHECK (tenant_id IS NOT NULL AND public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS "Authenticated access nina_processing_queue" ON public.nina_processing_queue;
CREATE POLICY "Tenant members access nina_processing_queue" ON public.nina_processing_queue
  FOR ALL TO authenticated
  USING (tenant_id IS NOT NULL AND public.is_tenant_member(tenant_id))
  WITH CHECK (tenant_id IS NOT NULL AND public.is_tenant_member(tenant_id));

CREATE OR REPLACE FUNCTION public.prevent_role_self_assignment()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin'::app_role) THEN
    RAISE EXCEPTION 'Only administrators can modify user roles';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS enforce_admin_role_changes ON public.user_roles;
CREATE TRIGGER enforce_admin_role_changes
  BEFORE INSERT OR UPDATE OR DELETE ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.prevent_role_self_assignment();

REVOKE EXECUTE ON FUNCTION public.claim_send_queue_batch(integer) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.claim_message_processing_batch(integer) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.claim_nina_processing_batch(integer) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.cleanup_processed_message_queue() FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.cleanup_processed_queues() FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.update_client_memory(uuid, jsonb) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_or_create_conversation_state(uuid) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.update_conversation_state(uuid, text, text, jsonb) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.auto_create_deal_on_contact() FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.create_deal_for_new_contact() FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.set_tenant_id_from_user() FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.update_conversation_last_message() FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.update_updated_at_column() FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.prevent_role_self_assignment() FROM anon, authenticated, PUBLIC;

DROP POLICY IF EXISTS "Tenant members can read audio-messages" ON storage.objects;
CREATE POLICY "Tenant members can read audio-messages" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'audio-messages'
    AND (storage.foldername(name))[1]::uuid IN (SELECT public.user_tenant_ids(auth.uid()))
  );

DROP POLICY IF EXISTS "Tenant members can upload audio-messages" ON storage.objects;
CREATE POLICY "Tenant members can upload audio-messages" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'audio-messages'
    AND (storage.foldername(name))[1]::uuid IN (SELECT public.user_tenant_ids(auth.uid()))
  );

DROP POLICY IF EXISTS "Tenant members can delete audio-messages" ON storage.objects;
CREATE POLICY "Tenant members can delete audio-messages" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'audio-messages'
    AND (storage.foldername(name))[1]::uuid IN (SELECT public.user_tenant_ids(auth.uid()))
  );
