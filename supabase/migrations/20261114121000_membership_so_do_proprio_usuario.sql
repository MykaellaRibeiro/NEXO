-- ============================================================================
-- §8 (auditoria B 14/11) · is_tenant_member e pode_configurar: _user_id de OUTRA
-- pessoa só para service_role
-- ============================================================================
-- Antes: as duas são EXECUTE para authenticated e aceitam `_user_id` livre. Um
-- usuário logado chamava `rpc('is_tenant_member', {_tenant_id: Y, _user_id: X})`
-- e descobria se X é membro (ou owner/admin, por pode_configurar) da empresa Y.
--
-- AGORA: `_user_id` diferente de `auth.uid()` devolve false, a não ser que quem
-- chama seja service_role (papel corrente `service_role`, como o PostgREST faz com
-- a chave de serviço, ou o JWT com role service_role). Mesmo corpo, mesma
-- assinatura, mesmo default, mesmo ACL, mesmo search_path.
--
-- CHAMADORES (todos conferidos no banco em 14/11 e no repo; nenhum quebra):
--   * 19 policies (todas em public): `is_tenant_member(tenant_id|id)` com o default
--     `auth.uid()` -> é o próprio usuário. Nenhuma policy chama pode_configurar.
--   * 2 views (nina_settings_public, catalog_sources_public): `is_tenant_member(tenant_id)`,
--     default -> próprio usuário (auth.uid() lê o JWT mesmo na view do dono).
--   * 7 funções: get_lead_context, get_lead_timeline, list_tenant_members,
--     membros_equipe_wolf, tenant_activity_feed -> `is_tenant_member(x)` (default);
--     save_agent_prompt, save_agent_profile -> `pode_configurar(x, auth.uid())`.
--   * Edges: _shared/auth.ts (is_tenant_member, cliente service_role, _user_id do
--     JWT), agent-preview e validate-setup (pode_configurar, service_role),
--     _shared/pode-configurar.ts de extract-playbook e generate-prompt
--     (pode_configurar com o JWT de quem chamou e _user_id = o usuário do getUser
--     desse mesmo JWT = auth.uid()).
--   * Front (src/): nenhuma chamada RPC às duas. cron.job: nenhuma.
--   * Teste s8_113_pode_configurar.sql: service_role por `set role` (aceito).
--
-- BACKUP (definições no banco antes desta migration; md5 do prosrc
-- is_tenant_member 180167a749042c262fcb6e70969a8027, pode_configurar
-- de5fefadab53b5b99e63454fdda5ca5a) — para voltar, reaplicar:
--
--   create or replace function public.is_tenant_member(_tenant_id uuid, _user_id uuid default auth.uid())
--    returns boolean language sql stable security definer set search_path to 'public'
--   as $function$
--     select exists (
--       select 1 from public.tenant_members m
--         join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
--        where m.tenant_id = _tenant_id and m.user_id = _user_id
--     );
--   $function$;
--   create or replace function public.pode_configurar(_tenant_id uuid, _user_id uuid default auth.uid())
--    returns boolean language sql stable security definer set search_path to ''
--   as $function$
--     select exists (
--       select 1
--         from public.tenant_members m
--         join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
--        where m.tenant_id = _tenant_id
--          and m.user_id = _user_id
--          and m.role in ('owner'::public.tenant_role, 'admin'::public.tenant_role)
--     );
--   $function$;
--   ACL das duas antes: {postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}
-- ============================================================================

create or replace function public.is_tenant_member(_tenant_id uuid, _user_id uuid default auth.uid())
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select (_user_id is not distinct from auth.uid()
          or current_setting('role', true) = 'service_role'
          or coalesce(auth.role(), '') = 'service_role')
     and exists (
    select 1 from public.tenant_members m
      join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
     where m.tenant_id = _tenant_id and m.user_id = _user_id
  );
$function$;

create or replace function public.pode_configurar(_tenant_id uuid, _user_id uuid default auth.uid())
 returns boolean
 language sql
 stable security definer
 set search_path to ''
as $function$
  select (_user_id is not distinct from auth.uid()
          or current_setting('role', true) = 'service_role'
          or coalesce(auth.role(), '') = 'service_role')
     and exists (
    select 1
      from public.tenant_members m
      join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
     where m.tenant_id = _tenant_id
       and m.user_id = _user_id
       and m.role in ('owner'::public.tenant_role, 'admin'::public.tenant_role)
  );
$function$;

-- create or replace mantém o ACL; repetido para a cadeia ficar explícita.
revoke all on function public.is_tenant_member(uuid, uuid) from public, anon;
grant execute on function public.is_tenant_member(uuid, uuid) to authenticated, service_role;
revoke all on function public.pode_configurar(uuid, uuid) from public, anon;
grant execute on function public.pode_configurar(uuid, uuid) to authenticated, service_role;

comment on function public.pode_configurar(uuid, uuid) is
  'true so para owner/admin do tenant (nao arquivado). _user_id de outra pessoa so para service_role (14/11).';
comment on function public.is_tenant_member(uuid, uuid) is
  'membro do tenant (nao arquivado). _user_id de outra pessoa so para service_role (14/11).';
