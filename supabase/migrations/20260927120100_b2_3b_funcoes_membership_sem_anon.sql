-- ============================================================================
-- B2.3b (2/3) — current_tenant_id, has_tenant_role e is_tenant_member deixam
-- de ser executáveis por anon.
--
-- A BRECHA: as três são SECURITY DEFINER e recebem `_user_id` como argumento.
-- Com EXECUTE para PUBLIC, qualquer um com a chave publicável chama
-- `/rest/v1/rpc/is_tenant_member` com um uuid de tenant e outro de usuário e
-- descobre quem é membro de quem, com que papel, e qual é a empresa de alguém.
--
-- O ACL era `=X/postgres` (PUBLIC), sem entrada própria para authenticated.
-- Por isso o REVOKE de PUBLIC vem com GRANT explícito para authenticated: as
-- policies e a view `nina_settings_public` (security_invoker) chamam estas
-- funções COM O PAPEL DE QUEM CONSULTA — sem o grant, toda leitura do front
-- quebraria com 42501. `service_role` já tem entrada própria e fica.
--
-- CONFERIDO ANTES: nenhuma policy de papel `anon` usa as três (a única policy
-- de anon é a `false` de zapi_webhook_log); nenhuma função SECURITY INVOKER as
-- chama; os `rpc()` das functions (meta-insights, meta-list-adaccounts,
-- test-whatsapp-message, _shared/auth.ts) usam client de service_role.
--
-- EFEITO LATERAL ACEITO: as quatro tabelas com policy de papel PUBLIC
-- (deal_lost_reasons, deal_stage_history, nina_business_hours, notes) e a view
-- passam a responder 42501 para anon em vez de lista vazia. Nada no front
-- consulta essas tabelas deslogado.
-- ============================================================================
revoke execute on function public.current_tenant_id(uuid)                     from public, anon;
revoke execute on function public.has_tenant_role(uuid, tenant_role[], uuid)  from public, anon;
revoke execute on function public.is_tenant_member(uuid, uuid)                from public, anon;

grant execute on function public.current_tenant_id(uuid)                      to authenticated, service_role;
grant execute on function public.has_tenant_role(uuid, tenant_role[], uuid)   to authenticated, service_role;
grant execute on function public.is_tenant_member(uuid, uuid)                 to authenticated, service_role;
