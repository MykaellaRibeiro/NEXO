-- ============================================================================
-- Guarda de intervalo da meta-ads-sync — carimbo de ULTIMA TENTATIVA por tenant
-- ============================================================================
-- POR QUE EXISTE
--
-- A `meta-ads-sync` passa a ter DOIS disparadores: a tela, logo depois do
-- `claim_meta_ad_account` (20260827140000), e o cron que vem depois. Nada
-- impedia os dois de correrem juntos — a function nao tem lock, nem coluna de
-- estado, nem flag de "rodando". Duas chamadas seguidas para a mesma conta e
-- exatamente o que produz o 403 `code 4` (rate limit) da Meta, ja medido.
--
-- ONDE MORA, E POR QUE AQUI E NAO EM `tenant_ad_accounts` NEM EM TABELA PROPRIA
--
--   nina_settings  ESCOLHIDA. E a linha que a sync JA le para descobrir o que
--                  sincronizar (`meta_access_token`, `meta_ad_account_id`,
--                  meta-ads-sync/index.ts:423-427), e ela e garantida: uma por
--                  tenant. Se ela nao existe, a sync ja devolve
--                  `tenant_settings_not_found` e nao ha o que guardar. Isso
--                  importa porque a guarda e um UPDATE condicional: linha
--                  ausente = zero linhas afetadas = recusa. Guarda que recusa
--                  para sempre por falta de linha e pior que guarda nenhuma.
--
--   tenant_ad_accounts  RECUSADA. E `UNIQUE (tenant_id, ad_account_id)`: zero,
--                  uma ou VARIAS linhas por tenant — e a lista de contas que o
--                  tenant pode usar, nao a conta ativa (essa e
--                  `nina_settings.meta_ad_account_id`). Pior: nos dois tenants
--                  que ja existiam, a linha foi inserida a mao por SQL, e o
--                  `ON CONFLICT DO NOTHING` do claim (20260827140000) admite
--                  que ela pode faltar. Guarda ancorada numa linha que pode
--                  nao existir tem buraco por construcao.
--
--   tabela propria  RECUSADA POR ORA. Uma tabela de EXECUCOES — com inicio,
--                  fim, resultado e erro — e o que resolve "se a sync falhar,
--                  alguem sabe?", que hoje e nao. Mas isso e observabilidade,
--                  e este passo e guarda de concorrencia. Uma linha por tenant
--                  numa tabela nova seria a mesma coluna com mais cerimonia.
--                  Registrado na lista "fora do escopo".
--
-- EFEITO COLATERAL, DECLARADO: `nina_settings` tem trigger `set_updated_at`
-- (20260304184800:92-93), entao cada tentativa de sync passa a mexer em
-- `updated_at` da linha de settings. Verificado antes de escolher: NINGUEM le
-- essa coluna como "quando as configuracoes mudaram" — o front so a ESCREVE
-- (ApiSettings.tsx:220,539,551,559; AgentSettings.tsx:165). Se um dia alguem
-- passar a ler, este e o motivo de ela se mexer sozinha.
-- ============================================================================

ALTER TABLE public.nina_settings
  ADD COLUMN IF NOT EXISTS meta_sync_last_attempt_at timestamptz;

COMMENT ON COLUMN public.nina_settings.meta_sync_last_attempt_at IS
  'Quando a meta-ads-sync foi TENTADA pela ultima vez neste tenant — tentativa, nao sucesso. Gravada ANTES da primeira chamada a Graph, por UPDATE condicional atomico: quem consegue afetar a linha ganha a rodada, quem afeta zero linhas e recusado com 429 sync_muito_recente. E o que impede a tela (disparo no claim) e o cron de correrem juntos e tomarem 403 code 4 da Meta. NAO diz se a sync deu certo: sucesso continua sendo o synced_at das linhas de meta_campaigns / meta_campaign_window_insights, e falha continua sem registro proprio.';
