-- ============================================================================
-- Revisao final (27/09) — SELECT por papel em notes, deal_stage_history,
-- deal_events e conversation_transfers; INSERT de nota sem viewer.
--
-- As quatro tabelas abriam SELECT para qualquer membro (`is_tenant_member`):
-- pelo PostgREST o agent lia o historico, as notas e as transferencias de
-- deals e contatos que a RLS de deals/contacts esconde dele. Agora seguem o
-- mesmo desenho de deals/deal_activities/contacts (20260911150000, B2.3a):
--   owner, admin, viewer -> tudo do tenant
--   agent                -> pelo mesmo helper da tabela-mae
--     notes                  agent_sees_contact(tenant_id, contact_id)
--     deal_stage_history     agent_sees_deal_id(tenant_id, deal_id)
--     deal_events            agent_sees_deal_id(tenant_id, deal_id)
--     conversation_transfers agent_sees_conversation(tenant_id, conversation_id)
--
-- INSERT em notes era `is_tenant_member AND author_id = auth.uid()`: o viewer
-- gravava nota, e a espec diz que viewer nao escreve nada. Passa a owner/admin
-- em qualquer contato do tenant e agent so em contato que ele enxerga.
--
-- As funcoes que leem estas tabelas como SECURITY DEFINER (get_lead_timeline,
-- tenant_activity_feed) aplicam o mesmo filtro por conta propria
-- (20260927233000). Os escritores (triggers e RPCs) sao DEFINER e nao passam
-- por estas policies.
-- ============================================================================

-- notes ----------------------------------------------------------------------
drop policy if exists "Members read tenant notes" on public.notes;
drop policy if exists "Members insert own tenant notes" on public.notes;

create policy "Owners admins viewers read tenant notes"
  on public.notes for select to authenticated
  using (has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role, 'viewer'::tenant_role]));

create policy "Agents read own notes"
  on public.notes for select to authenticated
  using (has_tenant_role(tenant_id, array['agent'::tenant_role])
         and agent_sees_contact(tenant_id, contact_id));

create policy "Owners admins insert own tenant notes"
  on public.notes for insert to authenticated
  with check (has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role])
              and author_id = auth.uid());

create policy "Agents insert own notes"
  on public.notes for insert to authenticated
  with check (has_tenant_role(tenant_id, array['agent'::tenant_role])
              and agent_sees_contact(tenant_id, contact_id)
              and author_id = auth.uid());

-- deal_stage_history ---------------------------------------------------------
drop policy if exists "Members read tenant deal_stage_history" on public.deal_stage_history;

create policy "Owners admins viewers read tenant deal_stage_history"
  on public.deal_stage_history for select to authenticated
  using (has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role, 'viewer'::tenant_role]));

create policy "Agents read own deal_stage_history"
  on public.deal_stage_history for select to authenticated
  using (has_tenant_role(tenant_id, array['agent'::tenant_role])
         and agent_sees_deal_id(tenant_id, deal_id));

-- deal_events ----------------------------------------------------------------
drop policy if exists "deal_events_select_do_tenant" on public.deal_events;

create policy "Owners admins viewers read tenant deal_events"
  on public.deal_events for select to authenticated
  using (has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role, 'viewer'::tenant_role]));

create policy "Agents read own deal_events"
  on public.deal_events for select to authenticated
  using (has_tenant_role(tenant_id, array['agent'::tenant_role])
         and agent_sees_deal_id(tenant_id, deal_id));

-- conversation_transfers -----------------------------------------------------
drop policy if exists "conversation_transfers_select_do_tenant" on public.conversation_transfers;

create policy "Owners admins viewers read tenant conversation_transfers"
  on public.conversation_transfers for select to authenticated
  using (has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role, 'viewer'::tenant_role]));

create policy "Agents read own conversation_transfers"
  on public.conversation_transfers for select to authenticated
  using (has_tenant_role(tenant_id, array['agent'::tenant_role])
         and agent_sees_conversation(tenant_id, conversation_id));
