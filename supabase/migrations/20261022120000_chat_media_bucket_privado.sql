-- ============================================================================
-- chat-media: bucket PRIVADO para a midia que o atendente envia ao lead
-- ============================================================================
-- Caminho: <tenant_id>/<conversation_id>/<uuid>.<ext>. A 1a pasta e a empresa;
-- e por ela que o RLS abaixo decide, e e por ela que o whatsapp-sender confere
-- o item antes de assinar a URL (whatsapp-sender/midia.ts).
--
-- PRIVADO, ao contrario do `audio-messages` (20251203171251, publico — fica
-- como esta, registrado no ROADMAP): o provedor recebe URL ASSINADA de 10 min
-- gerada pelo sender, e ninguem de fora le o arquivo pela URL.
--
-- LIMITES, pelos da Meta ate medirmos Z-API e Evolution:
--   imagem jpeg/png 5 MB · audio ogg/mpeg/mp4/webm 16 MB · video mp4 16 MB ·
--   pdf/docx/xlsx 100 MB.
-- `file_size_limit` do bucket e UM numero so: fica no maior (100 MB), e o
-- `allowed_mime_types` fecha a lista. O teto POR TIPO vai na policy de INSERT,
-- lendo `metadata` (size, mimetype) — se o Storage nao entregar `metadata` no
-- momento da checagem, o teto por tipo nao barra (coalesce 0) e vale so o do
-- bucket. A prova pela API do Storage diz qual dos dois acontece.
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'chat-media', 'chat-media', false, 104857600,
  ARRAY[
    'image/jpeg', 'image/png',
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/webm',
    'video/mp4'
  ]
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Tenant da 1a pasta, ou NULL se ela nao for uuid. Sem isto o cast direto
-- (`::uuid`, como em audio-messages) LANCA para nome fora do formato, em vez de
-- negar. has_tenant_role(NULL, ...) devolve false.
CREATE OR REPLACE FUNCTION public.chat_media_tenant(_name text)
RETURNS uuid LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT CASE
    WHEN (storage.foldername(_name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN ((storage.foldername(_name))[1])::uuid
  END;
$$;
REVOKE ALL ON FUNCTION public.chat_media_tenant(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_media_tenant(text) TO authenticated;

-- LER: qualquer membro do tenant, viewer inclusive.
DROP POLICY IF EXISTS "chat-media: membro le" ON storage.objects;
CREATE POLICY "chat-media: membro le" ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'chat-media'
    AND public.has_tenant_role(public.chat_media_tenant(name),
          ARRAY['owner','admin','agent','viewer']::tenant_role[])
  );

-- SUBIR: owner/admin/agent (viewer nao), no formato <tenant>/<conversa>/<arquivo>
-- e dentro do teto do tipo.
DROP POLICY IF EXISTS "chat-media: atendente sobe" ON storage.objects;
CREATE POLICY "chat-media: atendente sobe" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'chat-media'
    AND array_length(storage.foldername(name), 1) = 2
    AND public.has_tenant_role(public.chat_media_tenant(name),
          ARRAY['owner','admin','agent']::tenant_role[])
    AND coalesce((metadata->>'size')::bigint, 0) <=
        CASE
          WHEN metadata->>'mimetype' LIKE 'image/%' THEN 5242880
          WHEN metadata->>'mimetype' LIKE 'audio/%' OR metadata->>'mimetype' LIKE 'video/%' THEN 16777216
          ELSE 104857600
        END
  );

-- APAGAR: so owner/admin. Sem policy de UPDATE: arquivo nao e sobrescrito
-- (nome e uuid novo a cada envio).
DROP POLICY IF EXISTS "chat-media: gestor apaga" ON storage.objects;
CREATE POLICY "chat-media: gestor apaga" ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'chat-media'
    AND public.has_tenant_role(public.chat_media_tenant(name),
          ARRAY['owner','admin']::tenant_role[])
  );
