-- ============================================================================
-- Passo B1 — token de acesso da Meta Ads por tenant
-- ============================================================================
-- UMA coluna, nada mais. Sem tabela, sem índice, sem policy, sem trigger.
--
-- Análoga a `zapi_token` (20260714152224:13): `text`, nullable, sem DEFAULT.
-- Nullable de propósito — tenant que não usa Meta Ads fica com NULL, e a Edge
-- Function `meta-ads-sync` recusa com `meta_token_missing` antes de chamar a Meta.
-- Sem DEFAULT porque não existe valor que sirva para dois tenants diferentes.
--
-- `IF NOT EXISTS` porque esta migration precisa ser reaplicável sobre o banco de
-- construção, que foi montado pelo script e não pela cadeia (linha 6 da lista
-- "fora do escopo" de docs/NEXO-2.0-PASSO-A-PASSO.md).
--
-- NÃO ENTRA NA VIEW `nina_settings_public`: é segredo, e a view é o caminho que o
-- membro comum enxerga. Ver a ressalva ao pé desta migration.
-- ============================================================================

ALTER TABLE public.nina_settings
  ADD COLUMN IF NOT EXISTS meta_access_token text;

COMMENT ON COLUMN public.nina_settings.meta_access_token IS
  'Token de acesso da Meta Ads deste tenant, preenchido por SQL Editor.';

-- ----------------------------------------------------------------------------
-- RESSALVA MEDIDA, NÃO SUPOSTA — a coluna fica fora da view, e isso NÃO basta
-- ----------------------------------------------------------------------------
-- Deixar a coluna fora de `nina_settings_public` foi o pedido, e está cumprido.
-- Mas medido em 24/08/2026, o front NÃO lê só a view: ele lê a TABELA CRUA com
-- `select('*')` em quatro lugares —
--   src/components/OnboardingWizard.tsx:245
--   src/components/settings/AgentSettings.tsx:90
--   src/components/settings/ApiSettings.tsx:181
--   src/hooks/useOnboardingStatus.ts:87
-- (só src/hooks/useCompanySettings.tsx:42 usa a view).
--
-- Consequência: este token CHEGA AO NAVEGADOR de qualquer owner/admin do tenant,
-- porque `select('*')` traz coluna nova sem ninguém pedir. Ficar fora da view
-- protege o membro comum, não o dono — e não protege nada contra alguém que abra
-- o DevTools numa sessão de owner.
--
-- Não é regressão introduzida aqui: `whatsapp_access_token`, `elevenlabs_api_key`,
-- `zapi_token` e `openai_api_key` já viajam pelo mesmo `select('*')` hoje. É a
-- classe inteira, e o conserto é no front (trocar `select('*')` por lista nominal
-- de colunas), fora do escopo deste passo e de outra trilha.
--
-- Fica registrado aqui porque é neste arquivo que quem for procurar "onde mora o
-- token da Meta" vai olhar primeiro.