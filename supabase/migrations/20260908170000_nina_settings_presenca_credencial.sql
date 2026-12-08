-- ============================================================================
-- Presenca de credencial em coluna GERADA — o pre-requisito do REVOKE
-- ============================================================================
-- POR QUE ISTO EXISTE, e por que sem isto o REVOKE nao pode entrar:
--
-- O plano era `REVOKE SELECT ON nina_settings FROM authenticated` +
-- `GRANT SELECT (colunas nao-secretas)`, porque REVOKE por coluna e no-op
-- enquanto existe GRANT de tabela (medido em 08/09/2026: o papel leu a coluna
-- "revogada"). Mas MEDIR o resto revelou o bloqueio:
--
--   COLUNA CITADA EM `WHERE` EXIGE `SELECT` NAQUELA COLUNA.
--   Provado por comparacao controlada em 08/09/2026, mesmo grant
--   (`GRANT SELECT (id, publico)`), duas queries:
--     `select id, publico from t`               -> OK, 1 linha
--     `select id from t where segredo is not null` -> ERROR 42501 permission denied
--   A unica diferenca entre as duas e o `WHERE`.
--
-- E o padrao de PRESENCA do front e exatamente um `WHERE` na coluna do segredo
-- (`.not('zapi_token','is',null).neq('zapi_token','')`). Sao 14 sondas em 3
-- arquivos: `useOnboardingStatus.tsx:179-182`, `ApiSettings.tsx:304-326` e
-- `OnboardingWizard.tsx:330-331`. Ou seja: a coisa que existe para NAO descer
-- credencial era a unica que ainda precisava do privilegio de le-la. O REVOKE
-- quebraria os quatro badges "configurado" E o status de onboarding.
--
-- ESTAS COLUNAS SAO A SAIDA: o banco calcula "tem valor?" e o front passa a
-- filtrar por um BOOLEANO, que pode ser concedido sem expor o segredo.
--
-- `STORED` e nao `VIRTUAL`: o Postgres so implementa STORED. `GENERATED ALWAYS`
-- significa que ninguem escreve nelas — INSERT/UPDATE que as mencione FALHA
-- (erro 428C9). Isso e feature, nao limitacao: a presenca nunca pode divergir do
-- valor, porque nao existe caminho para grava-la separado.
--
-- A EXPRESSAO E `coalesce(col,'') <> ''`, e nao `col IS NOT NULL`: NULL e string
-- vazia sao o MESMO estado para quem consome, e e a mesma expressao que a
-- constraint do Z-API (20260821100000:141-144) e as sondas do front ja usam
-- (`.not(...,'is',null)` + `.neq(...,'')`). Uma definicao de "tem credencial"
-- para o projeto inteiro, e nao uma por leitor.
--
-- ============================================================================
-- ATENCAO — DUAS LISTAS ENUMERADAS A MANTER EM SINCRONIA
-- ============================================================================
-- A partir do REVOKE (que NAO esta neste arquivo), toda coluna nova de
-- `nina_settings` nasce INVISIVEL para o front ate ser adicionada em DOIS
-- lugares, os dois enumerados a mao:
--
--   1. o `GRANT SELECT (...)` do REVOKE — sem ela, o PostgREST responde 42501
--      e a TELA QUEBRA (nao e campo vazio: e erro);
--   2. a view `nina_settings_public` (20260908160000) — sem ela, o campo volta
--      vazio depois do F5, que e o bug que aquela migration consertou.
--
-- Esta e a classe `migration -> tipo -> select`: o `tsc` nao pega, porque o
-- `types.ts` gerado conhece a coluna; quem recusa e o banco, em runtime. Coluna
-- nova de credencial precisa AINDA de uma terceira: a booleana aqui.
--
-- NADA DE REVOKE NEM GRANT NESTE ARQUIVO, de proposito. O REVOKE so entra
-- DEPOIS que o front trocar as 14 sondas, e no mesmo deploy que a troca — se
-- vier antes, as telas quebram na janela entre os dois, e e producao que paga.

ALTER TABLE public.nina_settings
  ADD COLUMN IF NOT EXISTS tem_zapi_token boolean
    GENERATED ALWAYS AS (coalesce(zapi_token, '') <> '') STORED,
  ADD COLUMN IF NOT EXISTS tem_zapi_client_token boolean
    GENERATED ALWAYS AS (coalesce(zapi_client_token, '') <> '') STORED,
  ADD COLUMN IF NOT EXISTS tem_whatsapp_access_token boolean
    GENERATED ALWAYS AS (coalesce(whatsapp_access_token, '') <> '') STORED,
  ADD COLUMN IF NOT EXISTS tem_whatsapp_verify_token boolean
    GENERATED ALWAYS AS (coalesce(whatsapp_verify_token, '') <> '') STORED,
  ADD COLUMN IF NOT EXISTS tem_elevenlabs_api_key boolean
    GENERATED ALWAYS AS (coalesce(elevenlabs_api_key, '') <> '') STORED,
  ADD COLUMN IF NOT EXISTS tem_meta_access_token boolean
    GENERATED ALWAYS AS (coalesce(meta_access_token, '') <> '') STORED,
  ADD COLUMN IF NOT EXISTS tem_evolution_api_key boolean
    GENERATED ALWAYS AS (coalesce(evolution_api_key, '') <> '') STORED,
  ADD COLUMN IF NOT EXISTS tem_evolution_webhook_secret boolean
    GENERATED ALWAYS AS (coalesce(evolution_webhook_secret, '') <> '') STORED;

COMMENT ON COLUMN public.nina_settings.tem_zapi_token IS
  'Presenca, nao valor: TRUE quando zapi_token tem conteudo. Coluna GERADA (read-only, INSERT/UPDATE que a mencione falha com 428C9). Existe para o front saber que ha credencial gravada SEM precisar de SELECT na coluna do segredo — filtrar pelo segredo em WHERE exige o privilegio dele (medido em 08/09/2026), e era isso que impedia o REVOKE. Substitui .not(zapi_token,is,null).neq(zapi_token,) nas sondas do front.';

COMMENT ON COLUMN public.nina_settings.tem_zapi_client_token IS
  'Presenca de zapi_client_token. Ver o COMMENT de tem_zapi_token.';

COMMENT ON COLUMN public.nina_settings.tem_whatsapp_access_token IS
  'Presenca de whatsapp_access_token (Cloud API). Ver o COMMENT de tem_zapi_token. Nenhuma tela le esta coluna hoje — Cloud API saiu do wizard (StepWhatsApp.tsx:8-14).';

COMMENT ON COLUMN public.nina_settings.tem_whatsapp_verify_token IS
  'Presenca de whatsapp_verify_token. Ver o COMMENT de tem_zapi_token.';

COMMENT ON COLUMN public.nina_settings.tem_elevenlabs_api_key IS
  'Presenca de elevenlabs_api_key. Ver o COMMENT de tem_zapi_token.';

COMMENT ON COLUMN public.nina_settings.tem_meta_access_token IS
  'Presenca de meta_access_token (Meta Ads). Ver o COMMENT de tem_zapi_token.';

COMMENT ON COLUMN public.nina_settings.tem_evolution_api_key IS
  'Presenca de evolution_api_key. Ver o COMMENT de tem_zapi_token.';

COMMENT ON COLUMN public.nina_settings.tem_evolution_webhook_secret IS
  'Presenca de evolution_webhook_secret. Ver o COMMENT de tem_zapi_token. Hoje nenhuma tela le: quem gera e grava o segredo e a function evolution-setup-webhook (9b36bcc), e ela roda com service_role.';
