-- D14 (resto), etapa B · sem escrita direta em `tenant_members` e `tenant_invites`.
-- Exceção aprovada (policy removida). Vem DEPOIS da publicação da tela que já usa as
-- RPCs (etapa A, `20261109201500`; bundle publicado conferido antes desta migration).
--
-- Quem escreve nas duas tabelas, depois disto:
--   - RPCs SECURITY DEFINER: `set_member_role`, `remove_member`, `accept_tenant_invite`,
--     `cancel_invite`, `hand_over_tenant`, `create_tenant` (dono da função; o revoke não
--     as alcança);
--   - Edge `invite-member`, com service_role (bypassa RLS e grant).
-- O front publicado não escreve direto em nenhuma das duas. O único código com escrita
-- direta é `TenantMembersPanel`, que não é renderizado (§8 item 92, sai na D39).
--
-- Backup das policies e grants de antes: fora do repo (nexo-dumps\D14-B-2026-11-09).

-- tenant_members: a ALL de owner/admin sai. A leitura continua pela
-- "Members view members" (is_tenant_member), que já cobre owner e admin.
drop policy if exists "Owners admins manage members" on public.tenant_members;

-- tenant_invites: a ALL de owner/admin vira só leitura (mesma regra).
drop policy if exists "Owners admins manage invites" on public.tenant_invites;
create policy "Owners admins view invites" on public.tenant_invites
  as permissive for select to authenticated
  using (public.has_tenant_role(tenant_id, array['owner', 'admin']::public.tenant_role[]));

-- Sem grant de escrita para quem vem pela API (a policy não basta: o grant é a
-- segunda tranca). Revogar no nível da tabela leva junto os grants por coluna.
revoke insert, update, delete on public.tenant_members from public, anon, authenticated;
revoke insert, update, delete on public.tenant_invites from public, anon, authenticated;
