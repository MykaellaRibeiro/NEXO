-- Virada pela API oficial (decisão do tech lead em 11/11): os segredos da Cloud API deixam de
-- ser legíveis por `authenticated`.
--
-- Antes: `authenticated` tinha SELECT nas colunas `whatsapp_access_token` e
-- `whatsapp_verify_token`, e a RLS de SELECT libera a linha para owner/admin — ou seja, o
-- token da Meta saía pela API REST para quem pedisse a coluna, mesmo a tela não pedindo.
-- (Permissão que só esconde no front não é permissão.)
--
-- Conferido em 11/11 antes de revogar:
--   - front (src): nenhuma leitura destas colunas; as telas usam `tem_*` e a view
--     `nina_settings_public`;
--   - `nina_settings_public` é security_invoker=false (dono postgres) e usa o token só num
--     booleano (`whatsapp_conectado`) — não depende do grant de `authenticated`;
--   - funções que leem as colunas: `platform_tenant_health` e `seed_tenant_defaults`, ambas
--     SECURITY DEFINER; nenhuma policy as cita;
--   - `authenticated` não tem SELECT de TABELA em nina_settings (só por coluna, desde a W06),
--     então revogar por coluna tem efeito.
-- `whatsapp_app_secret` nunca recebeu grant; o revoke dele aqui é explícito, para registro.
revoke select (whatsapp_access_token, whatsapp_verify_token, whatsapp_app_secret)
  on public.nina_settings from authenticated;
