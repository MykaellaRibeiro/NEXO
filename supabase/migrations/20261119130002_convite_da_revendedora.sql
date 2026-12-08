-- REV1.2 (Nexo Joias): convite e aceite da revendedora. ADITIVA: 3 funções novas.
-- Nenhuma tabela, função, policy, gatilho ou grant existente muda (handle_new_user inclusive:
-- conta criada pelo convite não ganha empresa, 20261106235930:64).
--
-- Quem usa o quê:
--   reseller_issue_invite(p_tenant_id, p_reseller_id) → (token, email). Owner/admin, empresa
--     joias com revendedoras, revendedora 'invited'. Token novo de 32 hex (o anterior deixa de
--     valer) e validade de 7 dias. A Edge reseller-invite chama com o JWT de quem pediu e manda
--     o email pelo Auth.
--   reseller_invite_preview(p_token) → (brand_name, reseller_name, status). anon e authenticated
--     (a tela /convite-revenda/:token é pública). Só convite válido; sem email, telefone nem ids.
--   reseller_accept_invite(p_token) → reseller_id. authenticated. O email do login tem de ser o
--     da revendedora. Grava user_id, 'active', joined_at e apaga o token. NÃO cria empresa nem
--     membro: a revendedora só existe em resellers (02-TRD §6).
-- Convite válido = token existe, não venceu, revendedora 'invited', empresa joias com
--   revendedoras e não arquivada (desligar as revendedoras invalida o convite, PRD A2).
-- As 3 são SECURITY DEFINER (BYPASSAM RLS): issue filtra por p_tenant_id depois de
--   has_tenant_role; preview e accept acham a linha só pelo token.
-- Erros: '<código>: <frase>' com HINT fixo (05 › Regras gerais).
--
-- Teste: supabase/tests/convite_da_revendedora.sql

create function public.reseller_issue_invite(p_tenant_id uuid, p_reseller_id uuid)
 returns table (token text, email text)
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  r public.resellers;
  v_token text := pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '');
begin
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[]) then
    raise exception 'forbidden: só owner ou admin da empresa' using errcode = '42501', hint = 'sem_permissao';
  end if;
  if not public.tenant_is_joias(p_tenant_id) then
    raise exception 'invalid_input: a empresa não é da edição joias' using errcode = '22023', hint = 'empresa_nao_joias';
  end if;
  if not (select t.has_resellers from public.tenants t where t.id = p_tenant_id) then
    raise exception 'invalid_input: a empresa não trabalha com revendedoras' using errcode = '22023', hint = 'empresa_sem_revendedoras';
  end if;

  select * into r from public.resellers x
   where x.tenant_id = p_tenant_id and x.id = p_reseller_id
   for update;
  if not found then
    raise exception 'not_found: revendedora não encontrada' using errcode = 'P0002', hint = 'revendedora_nao_encontrada';
  end if;
  if r.status = 'active' then
    raise exception 'conflict: ela já aceitou o convite' using errcode = '23505', hint = 'ja_ativa';
  end if;
  if r.status <> 'invited' then
    raise exception 'invalid_input: só revendedora convidada recebe convite' using errcode = '22023', hint = 'transicao_invalida';
  end if;

  update public.resellers x
     set invite_token = v_token,
         invite_expires_at = pg_catalog.now() + interval '7 days'
   where x.tenant_id = p_tenant_id and x.id = r.id;

  return query select v_token, r.email;
end;
$function$;


create function public.reseller_invite_preview(p_token text)
 returns table (brand_name text, reseller_name text, status text)
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
begin
  return query
    select t.name, r.name, r.status
      from public.resellers r
      join public.tenants t on t.id = r.tenant_id
     where r.invite_token = p_token
       and r.invite_expires_at > pg_catalog.now()
       and r.status = 'invited'
       and t.edition = 'joias' and t.has_resellers and t.deleted_at is null;
  if not found then
    raise exception 'not_found: convite não vale mais' using errcode = 'P0002', hint = 'convite_invalido';
  end if;
end;
$function$;


create function public.reseller_accept_invite(p_token text)
 returns uuid
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_email text;
  r public.resellers;
begin
  if v_uid is null then
    raise exception 'forbidden: entre com o seu login' using errcode = '42501', hint = 'sem_permissao';
  end if;

  select x.* into r
    from public.resellers x
    join public.tenants t on t.id = x.tenant_id
   where x.invite_token = p_token
     and x.invite_expires_at > pg_catalog.now()
     and x.status = 'invited'
     and t.edition = 'joias' and t.has_resellers and t.deleted_at is null
   for update of x;
  if not found then
    raise exception 'not_found: convite não vale mais' using errcode = 'P0002', hint = 'convite_invalido';
  end if;

  select pg_catalog.lower(u.email) into v_email from auth.users u where u.id = v_uid;
  if v_email is distinct from pg_catalog.lower(r.email) then
    raise exception 'forbidden: o convite é para outro email' using errcode = '42501', hint = 'email_diferente';
  end if;
  if exists (select 1 from public.resellers o where o.user_id = v_uid) then
    raise exception 'conflict: este login já é de outra revendedora' using errcode = '23505', hint = 'login_ja_revendedora';
  end if;

  update public.resellers x
     set user_id = v_uid,
         status = 'active',
         joined_at = pg_catalog.now(),
         invite_token = null,
         invite_expires_at = null
   where x.tenant_id = r.tenant_id and x.id = r.id;
  return r.id;
exception when unique_violation then
  -- corrida com outro aceite do mesmo login (resellers_user_id_key)
  raise exception 'conflict: este login já é de outra revendedora' using errcode = '23505', hint = 'login_ja_revendedora';
end;
$function$;


revoke all on function public.reseller_issue_invite(uuid, uuid) from public, anon;
revoke all on function public.reseller_invite_preview(text) from public;
revoke all on function public.reseller_accept_invite(text) from public, anon, service_role;
grant execute on function public.reseller_issue_invite(uuid, uuid) to authenticated, service_role;
grant execute on function public.reseller_invite_preview(text) to anon, authenticated;
grant execute on function public.reseller_accept_invite(text) to authenticated;
