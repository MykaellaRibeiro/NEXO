-- ============================================================================
-- Passo B8 — os vazamentos de admin GLOBAL fecham por DROP, não por policy nova
-- ============================================================================
-- Policy permissiva SOMA por OR: enquanto uma policy autorizar pelo papel global
-- (`has_role(auth.uid(),'admin')`, via `user_roles`, SEM olhar tenant), a policy
-- por tenant do lado dela não filtra nada — o OR derrota o filtro. Adicionar
-- policy "mais restritiva" não conserta; o conserto é REMOVER a permissão.
--
-- Os alvos são EXATAMENTE os que `docs/testes/teste-isolamento-tenant.sql`
-- comprova como V1-V4 (o placar "17 OK + 4 VAZAMENTO"). São 4 vazamentos em 3
-- policies — V3 e V4 (ler e fabricar admin) são a MESMA policy de user_roles.
--
-- A cadeia já tinha matado as outras 5 irmãs de 20251210145352 ("Admins can
-- modify pipeline_stages/tag_definitions/teams/team_functions/team_members",
-- dropadas em 20260714152224 e 20260715032122). Estas três são as que sobraram.
--
-- O QUE NÃO ESTÁ AQUI, de propósito: nenhuma policy nova, nenhum toque na
-- tabela `user_roles` em si (viver ou morrer é a decisão D7), nada em
-- nina_settings além dos drops.
-- ============================================================================

-- V1 — admin global LIA a nina_settings de QUALQUER tenant: elevenlabs_api_key,
-- token do WhatsApp, meta_access_token de todos os clientes numa query.
-- Quem fica valendo é "Members read tenant nina_settings" (20260715032122:248),
-- por is_tenant_member — a asserção 11 do teste prova que membro comum continua
-- lendo a config do próprio tenant.
DROP POLICY IF EXISTS "Admins can read nina_settings" ON public.nina_settings;

-- V2 — admin global REESCREVIA a nina_settings de qualquer tenant (FOR ALL):
-- o prompt e os tokens da IA de outro cliente. Quem fica valendo é
-- "Owners admins manage tenant nina_settings" (20260715032122:250), por
-- has_tenant_role — o onboarding grava como owner DO tenant, nada quebra.
DROP POLICY IF EXISTS "Admins can modify nina_settings" ON public.nina_settings;

-- V3 e V4 — a mesma policy: admin global lia o papel de qualquer usuário (V3) e
-- FABRICAVA outro admin global (V4), que herdava V1/V2 em todos os tenants —
-- escada de privilégio completa. Depois do drop, `user_roles` fica só com
-- "Users can view own roles" (SELECT do próprio, 20251209152939): sem policy de
-- escrita, INSERT/UPDATE/DELETE de authenticated é negado por RLS. O signup não
-- quebra: `handle_new_user` é SECURITY DEFINER e roda como dono da tabela, que
-- não passa por RLS.
DROP POLICY IF EXISTS "Admins can manage all roles" ON public.user_roles;

-- ----------------------------------------------------------------------------
-- Sobra de privilégio nas tabelas pós-20260819170000 (varredura por classe)
-- ----------------------------------------------------------------------------
-- O ALTER DEFAULT PRIVILEGES de 20260819170000 dá ALL a `authenticated` em toda
-- tabela nova. Únicas tabelas criadas depois dele: meta_campaigns e meta_ads
-- (20260824180000), que revogaram INSERT/UPDATE/DELETE — sobrou TRUNCATE,
-- REFERENCES e TRIGGER. TRUNCATE é o que importa: ele NÃO passa por RLS — quem
-- tem o privilégio esvazia a tabela inteira, de todos os tenants, sem policy no
-- caminho. PostgREST não expõe TRUNCATE, então não há rota pelo front hoje; a
-- revogação fecha a classe antes de ela virar rota.
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.meta_campaigns, public.meta_ads FROM authenticated;

-- REGISTRADO, NÃO CORRIGIDO (fora do que o teste nomeia): a MESMA sobra existe
-- nas 23 tabelas antigas — o GRANT ALL ON ALL TABLES de 20260819170000 deu
-- TRUNCATE a `authenticated` em contacts, messages, conversations etc., e o
-- default privileges continuará dando em toda tabela futura que não revogar.
-- É item para a lista "fora do escopo" / segundo passe de grants, com a mesma
-- forma deste REVOKE, aplicada por classe.