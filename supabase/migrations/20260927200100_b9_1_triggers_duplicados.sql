-- ============================================================================
-- B9.1 — triggers duplicados: 9 pares com a MESMA função, o mesmo momento e os
-- mesmos eventos na mesma tabela (pg_get_triggerdef idêntico tirando o nome,
-- conferido em 27/09). Cada UPDATE rodava a função duas vezes.
--
--   updated_at (BEFORE UPDATE, update_updated_at_column): contacts,
--     conversation_states, conversations, message_processing_queue,
--     nina_processing_queue, nina_settings, send_queue, tag_definitions.
--     Fica `set_updated_at` (20260304184800); sai `update_<tabela>_updated_at`
--     (20251126124558:522-550, recriado em 20260126171556).
--   tenant_members (BEFORE INSERT OR UPDATE, prevent_tenant_member_self_escalation):
--     fica `prevent_tenant_member_self_escalation`; sai o `_trg` (20260727155000:41).
--
-- Comportamento igual: `updated_at := now()` duas vezes dá o mesmo valor, e a
-- trava de escalada é idempotente. Nenhum código referencia estes nomes (grep
-- em src/, supabase/, tests/, scripts/: só migrations antigas e comentários).
-- ============================================================================
drop trigger if exists update_contacts_updated_at                 on public.contacts;
drop trigger if exists update_conversation_states_updated_at      on public.conversation_states;
drop trigger if exists update_conversations_updated_at            on public.conversations;
drop trigger if exists update_message_processing_queue_updated_at on public.message_processing_queue;
drop trigger if exists update_nina_processing_queue_updated_at    on public.nina_processing_queue;
drop trigger if exists update_nina_settings_updated_at            on public.nina_settings;
drop trigger if exists update_send_queue_updated_at               on public.send_queue;
drop trigger if exists update_tag_definitions_updated_at          on public.tag_definitions;
drop trigger if exists prevent_tenant_member_self_escalation_trg  on public.tenant_members;
