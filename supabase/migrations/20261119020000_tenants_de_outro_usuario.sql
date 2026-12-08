-- Pente-fino de segurança (18/11), achados médios: as empresas de OUTRO usuário.
--
-- user_tenant_ids(_user_id) e current_tenant_id(_user_id) devolviam as empresas de QUALQUER id
-- (user_tenant_ids até para anon, pela API). Um membro de cliente vê o id da equipe Wolf
-- (membros_equipe_wolf) e listaria os ids de todas as empresas clientes.
--
-- Agora devolvem as empresas de _user_id só quando:
--   _user_id = auth.uid()             (as 3 policies do Storage audio-messages passam auth.uid());
--   auth.role() = 'service_role'      (a Edge _shared/auth.ts:142 chama com o id de quem chamou pelo
--                                      client de serviço — que já ignora a RLS de tudo);
--   plataforma_age_em(null)           (equipe Wolf de verdade, sem a conta de QA).
-- Nos outros casos: user_tenant_ids vazio e current_tenant_id nulo, NUNCA erro (não quebra RLS).
-- Sem anon em user_tenant_ids, has_role e current_tenant_id. As duas primeiras eram de PUBLIC
-- (é por aí que authenticated executava): sai de PUBLIC e anon, entra explícito para
-- authenticated e service_role.
--
-- Teste: supabase/tests/tenants_de_outro_usuario.sql

create or replace function public.user_tenant_ids(_user_id uuid default auth.uid())
 returns setof uuid
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select m.tenant_id from public.tenant_members m
    join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
   where m.user_id = _user_id
     and (_user_id = auth.uid() or auth.role() = 'service_role' or public.plataforma_age_em(null));
$function$;

create or replace function public.current_tenant_id(_user_id uuid default auth.uid())
 returns uuid
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select m.tenant_id from public.tenant_members m
    join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
   where m.user_id = _user_id
     and (_user_id = auth.uid() or auth.role() = 'service_role' or public.plataforma_age_em(null))
   order by m.created_at asc
   limit 1;
$function$;

revoke all on function public.user_tenant_ids(uuid) from public, anon;
revoke all on function public.has_role(uuid, app_role) from public, anon;
revoke all on function public.current_tenant_id(uuid) from public, anon;
grant execute on function public.user_tenant_ids(uuid) to authenticated, service_role;
grant execute on function public.has_role(uuid, app_role) to authenticated, service_role;
grant execute on function public.current_tenant_id(uuid) to authenticated, service_role;
