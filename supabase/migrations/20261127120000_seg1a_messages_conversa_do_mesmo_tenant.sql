-- SEG-1a · owner/admin não grava mensagem na conversa de outra empresa.
-- Antes: "Owners admins manage tenant messages" (20260911150000:208-211) só conferia o
-- papel em `messages.tenant_id`. O owner da empresa A gravava `tenant_id = A` com o
-- `conversation_id` de uma conversa da B (ou movia uma mensagem dele para lá num
-- UPDATE), e os gatilhos DEFINER de `messages` mexiam na conversa e no contato da B.
-- Agora a conversa precisa ser do MESMO tenant da linha, no `using` e no `with check`,
-- como o `agent_sees_conversation` já faz para o agent. Recusa = 42501 (RLS).
-- NÃO é aditiva (drop + create). Volta: recriar com a expressão antiga:
--   using (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]))
--   with check (a mesma)
-- Fica de fora (pendência da prova SEG-1): FK composta (conversation_id, tenant_id) →
-- conversations(id, tenant_id), que fecharia também quem grava com service_role.

drop policy if exists "Owners admins manage tenant messages" on public.messages;

create policy "Owners admins manage tenant messages"
  on public.messages for all to authenticated
  using      (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role])
              and exists (select 1 from public.conversations c
                           where c.id = messages.conversation_id
                             and c.tenant_id = messages.tenant_id))
  with check (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role])
              and exists (select 1 from public.conversations c
                           where c.id = messages.conversation_id
                             and c.tenant_id = messages.tenant_id));
