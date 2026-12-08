-- ============================================================================
-- Revisão C (R5) · has_tenant_role: _user_id de OUTRA pessoa só para service_role
-- ============================================================================
-- Mesma exposição que a 20261114121000 fechou em is_tenant_member e
-- pode_configurar: `has_tenant_role` é EXECUTE para authenticated e aceitava
-- `_user_id` livre — um usuário logado descobria o papel de X na empresa Y
-- (provado pela C no QA: has_tenant_role(QA, '{owner}', <owner>) = true com o JWT
-- de um membro não-owner).
--
-- AGORA: `_user_id` diferente de `auth.uid()` devolve false, a não ser para
-- service_role (papel corrente ou JWT). Mesmo corpo, assinatura, default, ACL e
-- search_path. Idêntico ao padrão da 20261114121000.
--
-- CHAMADORES (conferidos no banco e no repo em 14/11; nenhum quebra):
--   * 55 policies (public e storage.objects/chat-media): todas com 2 argumentos,
--     `_user_id` = default auth.uid().
--   * view nina_settings_public: default auth.uid().
--   * 39 funções. 37 com o default ou `auth.uid()` explícito. As 2 com variável
--     também passam auth.uid(): claim_meta_ad_account (`_uid uuid := auth.uid()`)
--     e o gatilho prevent_tenant_member_self_escalation (`uid uuid := auth.uid()`).
--   * Edges (12 chamadas):
--       service_role com `_user_id` do JWT: catalog-site-import, catalog-sync,
--         invite-member (2), test-whatsapp-message, whatsapp-cloud-setup,
--         whatsapp-connect (2), whatsapp-templates;
--       JWT de quem chamou com `_user_id` = o usuário do getUser desse JWT
--         (= auth.uid()): catalog-ai-import, insights-generate;
--       JWT de quem chamou sem `_user_id`: meta-ads-sync.
--   * Front (src/), cron.job, supabase/tests e scripts: nenhuma chamada direta.
--
-- BACKUP (definição no banco antes desta migration; md5 do prosrc
-- 5aab60846ceaa117bc0810f1ca201631) — para voltar, reaplicar:
--
--   create or replace function public.has_tenant_role(_tenant_id uuid, _roles tenant_role[], _user_id uuid default auth.uid())
--    returns boolean language sql stable security definer set search_path to 'public'
--   as $function$
--     select exists (
--       select 1 from public.tenant_members m
--         join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
--        where m.tenant_id = _tenant_id and m.user_id = _user_id and m.role = any(_roles)
--     );
--   $function$;
--   ACL antes: {postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}
-- ============================================================================

create or replace function public.has_tenant_role(_tenant_id uuid, _roles tenant_role[], _user_id uuid default auth.uid())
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
     where m.tenant_id = _tenant_id and m.user_id = _user_id and m.role = any(_roles)
  );
$function$;

-- create or replace mantém o ACL; repetido para a cadeia ficar explícita.
revoke all on function public.has_tenant_role(uuid, tenant_role[], uuid) from public, anon;
grant execute on function public.has_tenant_role(uuid, tenant_role[], uuid) to authenticated, service_role;

comment on function public.has_tenant_role(uuid, tenant_role[], uuid) is
  'papel no tenant (nao arquivado). _user_id de outra pessoa so para service_role (14/11).';
