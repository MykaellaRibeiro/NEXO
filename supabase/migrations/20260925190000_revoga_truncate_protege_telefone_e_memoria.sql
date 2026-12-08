-- B1.5 — sem TRUNCATE para anon/authenticated, telefone imutável para usuário
-- logado, update_client_memory inacessível para usuários.

-- ============================================================================
-- 1. TRUNCATE
-- ============================================================================
-- TRUNCATE não passa por RLS: com a permissão, um papel de cliente esvazia a
-- tabela de TODOS os tenants. Medido em 25/09/2026: authenticated tinha TRUNCATE
-- em 28 tabelas de public, anon em 33.
revoke truncate on all tables in schema public from anon, authenticated;

-- As default privileges do schema devolviam TRUNCATE em toda tabela nova criada
-- pelo `postgres` — que é quem roda as migrations. Sem isto o revoke acima só
-- valeria até a próxima `create table`.
--
-- As default privileges do `supabase_admin` também concedem TRUNCATE, mas o
-- `postgres` não pode alterá-las (42501, medido). Tabela nova criada por ele
-- fica coberta pelo teste `supabase/tests/b1_5_privilegios.sql`, que falha se
-- QUALQUER tabela de public tiver TRUNCATE para anon ou authenticated.
alter default privileges for role postgres in schema public
  revoke truncate on tables from anon, authenticated;

-- ============================================================================
-- 2. contacts.phone_number IMUTÁVEL para usuário logado
-- ============================================================================
-- O telefone é a chave que amarra o contato à conversa do WhatsApp: o inbound
-- casa por `phone_number` + tenant e o outbound envia para ele. Trocar o número
-- pela API do cliente desvia a conversa de um lead para outro número. Nenhuma
-- tela o edita (EditContactModal não manda o campo); o trigger fecha a API.
--
-- `auth.uid() IS NULL` passa: é service_role (webhooks, functions) e SQL direto
-- de migration, que são os únicos escritores legítimos.
create or replace function public.contacts_telefone_imutavel()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.phone_number is distinct from old.phone_number
     and auth.uid() is not null then
    raise exception 'telefone_imutavel'
      using errcode = '42501',
            hint = 'contacts.phone_number só muda via service_role';
  end if;
  return new;
end;
$$;

drop trigger if exists contacts_telefone_imutavel on public.contacts;
create trigger contacts_telefone_imutavel
  before update on public.contacts
  for each row execute function public.contacts_telefone_imutavel();

-- ============================================================================
-- 3. update_client_memory fora do alcance de usuário
-- ============================================================================
-- Sem chamador desde o B1.3 (analyze-conversation grava por UPDATE com tenant).
-- É SECURITY DEFINER e grava `contacts` por `id` SEM olhar tenant. Em 25/09 a
-- ACL já era só postgres + service_role; o revoke fica explícito para que um
-- `grant` futuro ou recriação da função não reabra a porta em silêncio.
-- O drop é do B9.
revoke execute on function public.update_client_memory(uuid, jsonb) from public, anon, authenticated;
