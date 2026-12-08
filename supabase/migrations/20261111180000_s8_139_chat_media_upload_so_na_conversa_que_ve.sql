-- §8 139 (tech lead, 11/11): no `chat-media`, o agent só SOBE arquivo em conversa que ele vê
-- — o mesmo `agent_sees_conversation` da leitura (§8 134, 20261111161000) e da RLS de
-- `messages`. Owner/admin como hoje; viewer segue sem subir.
--
-- Antes: "chat-media: atendente sobe" conferia só o papel no tenant da 1ª pasta e o formato
-- <tenant>/<conversa>/<arquivo>: o agent deixava arquivo na pasta de conversa de outra
-- carteira. Definição de antes (literal de pg_policies em 11/11, também em
-- docs/provas/S8-139-140.md):
--   create policy "chat-media: atendente sobe" on storage.objects for insert to authenticated
--     with check ((bucket_id = 'chat-media'::text)
--       and (array_length(storage.foldername(name), 1) = 2)
--       and has_tenant_role(chat_media_tenant(name),
--             array['owner'::tenant_role, 'admin'::tenant_role, 'agent'::tenant_role]));
-- Para voltar: drop desta policy e o create acima.
drop policy if exists "chat-media: atendente sobe" on storage.objects;
create policy "chat-media: atendente sobe" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'chat-media'
    and array_length(storage.foldername(name), 1) = 2
    and (
      public.has_tenant_role(public.chat_media_tenant(name), array['owner', 'admin']::tenant_role[])
      or (
        public.has_tenant_role(public.chat_media_tenant(name), array['agent']::tenant_role[])
        and public.agent_sees_conversation(
              public.chat_media_tenant(name),
              case when (storage.foldername(name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   then ((storage.foldername(name))[2])::uuid end)
      )
    )
  );
