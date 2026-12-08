-- §8 134 (tech lead, 11/11): no bucket privado `chat-media`, o agent só lê arquivo de
-- conversa que ele vê — o mesmo filtro da RLS de `messages` ("Agents manage own messages":
-- `agent_sees_conversation(tenant_id, conversation_id)`). Owner/admin/viewer seguem lendo a
-- empresa toda, como em `messages` (owner/admin: tudo; viewer: "Viewers read tenant messages").
--
-- Antes: "chat-media: membro le" liberava os 4 papéis pela 1ª pasta (tenant) só — o agent
-- abria anexo de conversa de outra carteira (o caminho é visível em messages.media_url
-- para quem lê a mensagem, e uma URL assinada sai de qualquer caminho que a policy deixe).
--
-- Caminho do bucket: <tenant_id>/<conversation_id>/<arquivo> (api.uploadChatMedia,
-- _shared/midia-recebida.ts, whatsapp-sender/midia.ts). A 2ª pasta só vira uuid quando
-- tem formato de uuid (CASE antes do cast); fora disso o agent não lê.
--
-- Escrita e remoção NÃO mudam ("chat-media: atendente sobe", "chat-media: gestor apaga").
--
-- Backup da policy de antes: fora do repo,
-- nexo-dumps\S8-133-135-NS-2026-11-11\policies-grants-view-cron-antes.json. Para voltar:
--   drop policy if exists "chat-media: le quem ve a conversa" on storage.objects;
--   create policy "chat-media: membro le" on storage.objects for select to authenticated
--     using (bucket_id = 'chat-media'
--       and public.has_tenant_role(public.chat_media_tenant(name),
--             array['owner','admin','agent','viewer']::tenant_role[]));
drop policy if exists "chat-media: membro le" on storage.objects;
drop policy if exists "chat-media: le quem ve a conversa" on storage.objects;
create policy "chat-media: le quem ve a conversa" on storage.objects for select to authenticated
  using (
    bucket_id = 'chat-media'
    and (
      public.has_tenant_role(public.chat_media_tenant(name), array['owner', 'admin', 'viewer']::tenant_role[])
      or (
        public.has_tenant_role(public.chat_media_tenant(name), array['agent']::tenant_role[])
        and public.agent_sees_conversation(
              public.chat_media_tenant(name),
              case when (storage.foldername(name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   then ((storage.foldername(name))[2])::uuid end)
      )
    )
  );
