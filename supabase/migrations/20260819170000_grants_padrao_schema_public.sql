-- ============================================================================
-- Privilégios do schema public — o que a plataforma dava por fora
-- ============================================================================
-- POR QUE ESTA MIGRATION EXISTE
--
-- O Supabase configura, na criação do projeto, os privilégios padrão do schema
-- `public` para `anon`, `authenticated` e `service_role`. Isso NUNCA esteve nas
-- migrations. `supabase db reset --linked` recria o schema e leva esse estado
-- junto — e o banco sai estruturalmente completo e funcionalmente morto:
--
--   [MessageGrouper] Error fetching messages: 42501
--   permission denied for table message_grouping_queue
--
-- A cadeia concedia privilégio explícito em apenas 12 das 23 tabelas
-- (20260714152224 e 20260715032122), sempre para `authenticated` e
-- `service_role`. As outras 11 — as três filas, conversation_states,
-- zapi_webhook_log, profiles, user_roles, teams, team_members, team_functions e
-- tag_definitions — dependiam do default da plataforma. As filas nesse grupo é
-- o que parava o fluxo inteiro da Nina.
--
-- ESCOPO: `authenticated` e `service_role`. NADA para `anon`.
-- Não é invenção: é o precedente do próprio projeto — os 12 grants que já
-- existem na cadeia nunca incluem `anon`. `anon` é o papel da chave publishable,
-- que qualquer visitante tem, e num CRM atrás de login não existe leitura
-- pré-login legítima. Se algo quebrar por falta de `anon`, aparece na hora e se
-- concede pontualmente — é mais fácil abrir depois do que descobrir que estava
-- aberto.
--
-- MIGRATION NOVA, no fim da cadeia, e não edição de histórico: ela precisa valer
-- para tudo que já existe (os objetos criados acima) e para tudo que vier (via
-- ALTER DEFAULT PRIVILEGES). O fim da cadeia é o único ponto que pega os dois.
--
-- ATENÇÃO — FUNÇÕES NÃO LEVAM GRANT GERAL PARA `authenticated`:
-- a cadeia tem um endurecimento deliberado que REVOGA execução de 16 funções
-- internas SECURITY DEFINER de `authenticated`/`anon`/`PUBLIC`
-- (20260522012528:45-50, 20260715050511:39-53, 20260727154920:30-44) — as
-- `claim_*`, `cleanup_*`, `handle_new_user`, `set_tenant_id_from_user` e os
-- gatilhos. Um `GRANT EXECUTE ON ALL FUNCTIONS TO authenticated` aqui, no fim da
-- cadeia, desfaria os três de uma vez, calado. As duas únicas funções que o
-- front chama por RPC — `create_tenant` (CreateTenantModal.tsx:25) e
-- `accept_tenant_invite` (AcceptInvite.tsx:51) — já têm GRANT explícito em
-- 20260715040223:30 e 20260731135022:96. Por isso: EXECUTE geral só para
-- `service_role`.
--
-- Os 12 grants explícitos anteriores ficam onde estão: redundantes e
-- inofensivos, e continuam documentando a intenção de quem os escreveu.
--
-- RISCO ACEITO, EXPLÍCITO: com grant geral, a policy de RLS passa a ser a ÚNICA
-- coisa entre um usuário autenticado e a linha de outro cliente. As 23 tabelas
-- têm RLS habilitada e ao menos uma policy, mas ter policy não é ter policy
-- certa — auditar as 23 quanto a filtro por tenant é o item de maior risco do
-- Passo 5.
-- ============================================================================

-- Sem USAGE no schema, nenhum GRANT de tabela tem efeito.
GRANT USAGE ON SCHEMA public TO authenticated, service_role;

-- Tabelas e views que já existem.
GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated, service_role;

-- Sequences: sem isso, INSERT em coluna serial/identity falha com 42501 mesmo
-- com o grant da tabela.
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO authenticated, service_role;

-- Funções: geral só para service_role (ver ATENÇÃO no cabeçalho).
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;

-- ----------------------------------------------------------------------------
-- Tudo que for criado daqui em diante — Passo 5 e além
-- ----------------------------------------------------------------------------
-- Sem isto, cada tabela nova nasce sem privilégio e o problema se repete na
-- Fase B. A forma sem `FOR ROLE` é proposital: vale para o papel que executa as
-- migrations, que é exatamente quem criará as tabelas futuras.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL ON TABLES TO authenticated, service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL ON SEQUENCES TO authenticated, service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO service_role;
