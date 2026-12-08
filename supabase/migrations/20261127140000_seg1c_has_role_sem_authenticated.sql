-- SEG-1c · `has_role(uuid, app_role)` deixa de ser chamável por `authenticated`.
-- É SECURITY DEFINER (dono postgres) e responde "o usuário X tem o papel global Y?" para
-- QUALQUER X: um usuário logado podia sondar o papel de outro. Ninguém de fora chama:
--   * front e Edges: 0 chamadas (`git grep has_role` em src, supabase/functions, scripts,
--     tests e e2e só acha o `types.ts` gerado);
--   * banco: 0 policies a usam (`pg_policies`); a única função que a chama é
--     `prevent_role_self_assignment` (gatilho `enforce_admin_role_changes` em `user_roles`),
--     SECURITY DEFINER com dono postgres, que segue podendo chamar.
-- Volta (o grant de 20261119020000:51):
--   grant execute on function public.has_role(uuid, app_role) to authenticated;

revoke execute on function public.has_role(uuid, app_role) from authenticated;
