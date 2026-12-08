-- Codex R6 item 4 (13/11): na view `nina_settings_public` o `authenticated` fica SÓ com SELECT.
--
-- Antes (catálogo de 13/11): authenticated tinha DELETE, INSERT, REFERENCES, SELECT, TRIGGER e
-- UPDATE. E a view é auto-atualizável (uma tabela só, sem agregação: `is_updatable` = YES) com
-- `security_invoker = false` — a escrita por ela roda como o DONO da view e NÃO passa pela RLS de
-- `nina_settings`. Provado com rollback no QA id-02: um AGENT fez
-- `update nina_settings_public set sdr_name = sdr_name` e mudou 1 linha (a tabela, pela RLS, só
-- aceita owner/admin). O WHERE da view (`is_tenant_member`) prende o UPDATE/DELETE à própria
-- empresa, mas não o INSERT (sem WITH CHECK OPTION).
--
-- Nenhum código escreve pela view (grep de 13/11: todo `.from('nina_settings_public')` em src/ é
-- select). anon não tem grant nenhum (20261112110000). service_role e o dono ficam como estão.
-- Para voltar: `grant insert, update, delete, references, trigger on public.nina_settings_public to authenticated`.
revoke all on public.nina_settings_public from authenticated;
grant select on public.nina_settings_public to authenticated;
