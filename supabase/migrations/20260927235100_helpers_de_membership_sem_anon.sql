-- ============================================================================
-- Revisao final (27/09) — helpers de visibilidade do agent sem EXECUTE para anon.
--
-- O B2.3b (20260927120100) tirou anon/PUBLIC de current_tenant_id,
-- has_tenant_role e is_tenant_member. Ficaram de fora os cinco helpers de
-- 20260911150000, que seguiam com o EXECUTE padrao de PUBLIC. Sao SECURITY
-- DEFINER, entao pelo /rpc um anonimo perguntava a `agent_sees_contact(t, c)`
-- se o contato c existe no tenant t com deal sem dono — sonda de ids sem login.
--
-- Quem usa os cinco: policies `to authenticated` e funcoes SECURITY DEFINER
-- (conferido em pg_policies e pg_proc: nenhuma policy de anon/public e nenhuma
-- funcao invoker os chama). authenticated e service_role mantem o EXECUTE.
-- ============================================================================
revoke all on function public.my_team_member_ids(uuid)            from public, anon;
revoke all on function public.agent_sees_deal(uuid, uuid)         from public, anon;
revoke all on function public.agent_sees_deal_id(uuid, uuid)      from public, anon;
revoke all on function public.agent_sees_contact(uuid, uuid)      from public, anon;
revoke all on function public.agent_sees_conversation(uuid, uuid) from public, anon;

grant execute on function public.my_team_member_ids(uuid)            to authenticated, service_role;
grant execute on function public.agent_sees_deal(uuid, uuid)         to authenticated, service_role;
grant execute on function public.agent_sees_deal_id(uuid, uuid)      to authenticated, service_role;
grant execute on function public.agent_sees_contact(uuid, uuid)      to authenticated, service_role;
grant execute on function public.agent_sees_conversation(uuid, uuid) to authenticated, service_role;
