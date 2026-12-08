-- Desempenho (pente-fino de 18/11):
-- 1. As 8 policies que o linter acusa de reavaliar auth.uid() por linha passam a usar
--    (select auth.uid()). SÓ a expressão muda: nome, papel, operação e regra ficam iguais
--    (alter policy não mexe em nome, papel nem operação). No EXPLAIN de hoje não há ganho medível
--    (o auth.uid() já virava condição de índice); a troca é segura e evita a reavaliação se a
--    policy virar filtro de varredura.
-- 2. deals_stage_id_idx: a FK deals.stage_id não tinha índice (conferência ao apagar/mover etapa
--    lia todos os negócios da empresa). Sem CONCURRENTLY: o db push roda a migration em transação,
--    e a tabela é pequena (~4 mil linhas).

alter policy "notifications_select_proprias" on public.notifications
  using (recipient_user_id = (select auth.uid()));
alter policy "notifications_update_proprias" on public.notifications
  using (recipient_user_id = (select auth.uid()))
  with check (recipient_user_id = (select auth.uid()));

alter policy "Agents insert own notes" on public.notes
  with check (has_tenant_role(tenant_id, array['agent'::tenant_role])
              and agent_sees_contact(tenant_id, contact_id)
              and (author_id = (select auth.uid())));
alter policy "Owners admins insert own tenant notes" on public.notes
  with check (has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role])
              and (author_id = (select auth.uid())));

alter policy "Users can insert own profile" on public.profiles
  with check ((select auth.uid()) = user_id);
alter policy "Users can update own profile" on public.profiles
  using ((select auth.uid()) = user_id);
alter policy "Users can view own profile" on public.profiles
  using ((select auth.uid()) = user_id);

alter policy "Users can view own roles" on public.user_roles
  using ((select auth.uid()) = user_id);

create index if not exists deals_stage_id_idx on public.deals (stage_id);
