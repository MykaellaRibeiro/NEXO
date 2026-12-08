-- ============================================================================
-- Drop de contacts.notes.
--
-- O texto livre da coluna ja mora na tabela `notes` (20260927130000, B3.3):
-- em 27/09 eram 2 contatos com a coluna preenchida, os dois com nota de mesmo
-- texto (md5 conferido) em `notes`. Leitores, conferidos antes desta migration:
--   * src/: a frente B tirou todas as leituras (ead44db); sobra types.ts (gerado)
--     e comentario. `notes` em api.ts e de `deals`, outra tabela;
--   * supabase/functions: nenhuma ocorrencia;
--   * banco: get_lead_timeline e tenant_activity_feed leem a TABELA public.notes,
--     nao a coluna; nenhuma policy cita; o unico dependente e a view
--     contacts_with_stats, que enumera c.notes.
--
-- A VIEW: `create or replace view` nao tira coluna, entao drop + create. Mesma
-- lista de colunas menos `notes`, mesma ordem, mesmo security_invoker, mesmo
-- comentario. Nenhum objeto depende da view (pg_depend vazio), e ela nao esta
-- em publicacao de realtime.
--
-- GRANTS explicitos: o create herdaria as default privileges de quem roda, e
-- producao sai so desta cadeia. Reproduz o ACL medido em 27/09:
--   anon          = xtm      (sem SELECT)
--   authenticated = arwdxtm  (sem TRUNCATE, 20260925190000)
--   service_role  = arwdDxtm
--
-- Sem CASCADE no drop da coluna: se algo novo passar a depender dela, o drop
-- falha em vez de levar esse algo junto em silencio.
-- ============================================================================

drop view public.contacts_with_stats;

create view public.contacts_with_stats
with (security_invoker = true) as
select
    c.id,
    c.phone_number,
    c.whatsapp_id,
    c.name,
    c.call_name,
    c.email,
    c.profile_picture_url,
    c.is_business,
    c.is_blocked,
    c.blocked_at,
    c.blocked_reason,
    c.tags,
    c.client_memory,
    c.first_contact_date,
    c.last_activity,
    c.created_at,
    c.updated_at,
    c.user_id,
    coalesce(msg_stats.total_messages, 0::bigint) as total_messages,
    coalesce(msg_stats.nina_messages, 0::bigint) as nina_messages,
    coalesce(msg_stats.user_messages, 0::bigint) as user_messages,
    coalesce(msg_stats.human_messages, 0::bigint) as human_messages
  from public.contacts c
  left join (
    select conv.contact_id,
           count(m.id) as total_messages,
           count(case when m.from_type = 'nina'::message_from then 1 else null::integer end) as nina_messages,
           count(case when m.from_type = 'user'::message_from then 1 else null::integer end) as user_messages,
           count(case when m.from_type = 'human'::message_from then 1 else null::integer end) as human_messages
      from public.conversations conv
      join public.messages m on m.conversation_id = conv.id
     group by conv.contact_id
  ) msg_stats on msg_stats.contact_id = c.id;

comment on view public.contacts_with_stats is 'View that aggregates contact information with message statistics. Uses security_invoker=true to respect RLS policies.';

revoke all on public.contacts_with_stats from public, anon, authenticated, service_role;
grant references, trigger, maintain on public.contacts_with_stats to anon;
grant select, insert, update, delete, references, trigger, maintain on public.contacts_with_stats to authenticated;
grant all on public.contacts_with_stats to service_role;

alter table public.contacts drop column notes;
