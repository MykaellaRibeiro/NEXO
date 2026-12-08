-- ============================================================================
-- chat-media: a policy de INSERT perde a clausula de teto por tipo, que nao agia
-- ============================================================================
-- 20261022120000 pos na policy "chat-media: atendente sobe" um teto por tipo
-- lendo `metadata` (size, mimetype). Pela API do Storage o `metadata` NAO chega
-- na checagem de INSERT: o coalesce virava 0 e a clausula passava sempre — um
-- jpeg de 6 MB subiu com HTTP 200 (22/10/2026). Clausula de permissao que nao
-- barra nada e pior que nenhuma: parece tranca.
--
-- O teto por tipo passou para o whatsapp-sender (`whatsapp-sender/midia.ts`),
-- que le o `size` do objeto antes de assinar e falha 'midia_acima_do_limite'.
-- No bucket fica o que o Storage de fato aplica: 100 MB e a lista de mimes.
--
-- O resto da policy e identico: bucket, formato de 3 niveis, papel owner/admin/agent.
-- ============================================================================

DROP POLICY IF EXISTS "chat-media: atendente sobe" ON storage.objects;
CREATE POLICY "chat-media: atendente sobe" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'chat-media'
    AND array_length(storage.foldername(name), 1) = 2
    AND public.has_tenant_role(public.chat_media_tenant(name),
          ARRAY['owner','admin','agent']::tenant_role[])
  );
