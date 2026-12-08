-- ============================================================================
-- B3.3 — migracao de DADO: o texto livre de `contacts.notes` vira uma linha em
-- `notes`, que e onde a timeline (get_lead_timeline) e o feed leem. O front
-- parou de gravar em `contacts.notes` em 01b2f86.
--
-- `contacts.notes` NAO e apagado nem zerado: a coluna fica como estava.
--
-- AUTOR = `contacts.user_id` (decisao da usuaria, 27/09). `notes.author_id` e
-- NOT NULL e nao ha registro de quem digitou o texto; o `user_id` do contato e o
-- dono do registro no modelo antigo. So entra quando esse usuario e MEMBRO do
-- tenant do contato — autor de fora do tenant seria nota de estranho.
--
-- IDEMPOTENTE: pula o contato que ja tem nota com o mesmo texto (trim). Rodar de
-- novo insere 0.
--
-- `created_at` = `contacts.updated_at`: e o mais perto de "quando o texto foi
-- escrito" que o banco sabe; `now()` so se a coluna estiver nula.
--
-- EFEITO COLATERAL ACEITO: `trg_note_notify` grava uma notificacao "Nova nota"
-- por linha inserida. Em 27/09 eram 2 notas, as duas no tenant id-40.
-- ============================================================================
insert into public.notes (tenant_id, contact_id, author_id, body, created_at)
select c.tenant_id, c.id, c.user_id, c.notes, coalesce(c.updated_at, now())
  from public.contacts c
 where nullif(btrim(c.notes), '') is not null
   and exists (
     select 1 from public.tenant_members m
      where m.tenant_id = c.tenant_id
        and m.user_id   = c.user_id
   )
   and not exists (
     select 1 from public.notes n
      where n.contact_id = c.id
        and n.tenant_id  = c.tenant_id
        and btrim(n.body) = btrim(c.notes)
   );
