-- ============================================================================
-- Revisao final (27/09) — grant por coluna sem chave/dono e `stub` so no QA.
--
-- (1) contacts: o grant de UPDATE de 20260927160000 incluia id, tenant_id,
-- user_id e created_at. O front grava so name, call_name, email, tags,
-- is_blocked, blocked_at e blocked_reason (api.ts). Com tenant_id no grant, um
-- owner/admin de duas empresas movia o contato de uma para a outra pelo
-- PostgREST (o WITH CHECK aceita, porque ele e owner das duas), deixando deals,
-- conversas e mensagens no tenant antigo. Saem as quatro.
--
-- (2) tenants: o front nao escreve na tabela (create_tenant e handle_new_user
-- sao SECURITY DEFINER). O grant de 20260926140000 deixava o owner trocar id,
-- created_by, created_at e plan da propria empresa. Sai o UPDATE dessas quatro
-- e o INSERT de plan (a policy de INSERT deixa qualquer usuario criar linha
-- com created_by = ele; o plano fica no DEFAULT).
--
-- (3) nina_settings.whatsapp_provider = 'stub' so em tenant is_qa. A coluna
-- tem grant de UPDATE (a aba WhatsApp grava o provedor direto), entao um owner
-- punha 'stub' pelo PostgREST: o evolution-webhook aceita entrada pelo stub e
-- todo envio falha fechado ("stub provider recusado") — respostas somem em
-- failed. A trava fica no banco, para todo caminho (front, RPC, function).
-- Hoje so o QA id-02 usa stub.
-- ============================================================================

revoke update (id, tenant_id, user_id, created_at) on public.contacts from authenticated;

revoke update (id, plan, created_by, created_at) on public.tenants from authenticated;
revoke insert (plan) on public.tenants from authenticated;

create or replace function public.nina_settings_stub_so_qa()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.whatsapp_provider = 'stub'
     and not exists (select 1 from public.tenants t where t.id = new.tenant_id and t.is_qa) then
    raise exception 'stub_so_qa: o provedor stub e so do tenant de QA' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.nina_settings_stub_so_qa() from public, anon, authenticated;

drop trigger if exists nina_settings_stub_so_qa on public.nina_settings;
create trigger nina_settings_stub_so_qa
  before insert or update of whatsapp_provider, tenant_id on public.nina_settings
  for each row execute function public.nina_settings_stub_so_qa();

comment on function public.nina_settings_stub_so_qa() is
  'Trigger de nina_settings: whatsapp_provider = stub so quando tenants.is_qa. 23514 stub_so_qa.';
