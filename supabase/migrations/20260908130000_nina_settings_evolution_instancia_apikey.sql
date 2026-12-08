-- ============================================================================
-- nina_settings: evolution_instance_name + evolution_api_key
-- ============================================================================
-- Completa o que 20260908120100 comecou. Com so a `evolution_base_url` o
-- provider nao monta chamada nenhuma: o endpoint medido em 08/09/2026 e
-- POST <base_url>/message/sendText/<instancia>, e a autorizacao vai no header
-- `apikey`. Sao tres valores, e os tres variam por cliente — servidor Evolution
-- e auto-hospedado, cada tenant pode ter o seu.
--
-- PARALELO EXATO COM O Z-API, que e o precedente desta tabela:
--   evolution_instance_name  <->  zapi_instance_id   (identificador, nao segredo)
--   evolution_api_key        <->  zapi_token         (credencial)
-- O nome da instancia da Evolution e string livre e pode ter espaco — a medicao
-- de 08/09 foi na instancia 'Pessoa A'. Quem montar a URL precisa
-- percent-encodar; nao ha normalizacao aqui, e por isso esta anotado no COMMENT.
--
-- NULLABLE E SEM DEFAULT, os dois. Nenhum tenant usa Evolution hoje, e default
-- de credencial no schema seria credencial versionada — invariante do projeto.
--
-- SEM CONSTRAINT NOVA, de proposito e por decisao pendente. O analogo do Z-API
-- (`nina_settings_zapi_token_required`, 20260821100000:140-144) existe justamente
-- porque provider ativo sem credencial e falha silenciosa: o COMMENT dela diz
-- "o lead nao e atendido, sem sintoma na tela". A regra equivalente aqui seria
-- "provider 'evolution' exige base_url + instance_name + api_key nao vazios", e
-- ela NAO foi criada neste arquivo — fica registrada como a proxima decisao, nao
-- como esquecimento.
--
-- A VIEW `nina_settings_public` NAO E TOCADA e nao precisa ser: ela enumera as
-- 36 colunas uma por uma (conferido na definicao vigente em 08/09/2026), entao
-- coluna nova nao entra sozinha. Nem esta apikey nem a `evolution_base_url`
-- aparecem nela.
--
-- ATENCAO, E ISTO NAO E RESOLVIDO POR ESTE ARQUIVO: a view nao e a barreira. O
-- papel `authenticated` tem SELECT nas colunas da TABELA BASE
-- (`has_column_privilege('authenticated','public.nina_settings','zapi_token','select')`
-- = true em 08/09/2026), e RLS filtra LINHA, nao COLUNA. Ou seja: um membro
-- logado le `zapi_token`, `whatsapp_access_token`, `elevenlabs_api_key` — e, a
-- partir deste arquivo, tambem `evolution_api_key` — do proprio tenant direto
-- pelo PostgREST. Esconder no front nao muda isso. O conserto e REVOKE por
-- coluna, em migration propria.

ALTER TABLE public.nina_settings
  ADD COLUMN IF NOT EXISTS evolution_instance_name text,
  ADD COLUMN IF NOT EXISTS evolution_api_key text;

COMMENT ON COLUMN public.nina_settings.evolution_instance_name IS
  'Nome da instancia no servidor Evolution do tenant, como o servidor reporta em GET /instance/fetchInstances (campo "name"). String livre: PODE CONTER ESPACO — medido em 08/09/2026 na instancia "Pessoa A" —, entao quem monta a URL precisa percent-encodar o segmento. Equivalente do zapi_instance_id: identificador, nao segredo.';

COMMENT ON COLUMN public.nina_settings.evolution_api_key IS
  'CREDENCIAL. Key da Evolution API do tenant, enviada no header `apikey` (nao e Bearer/Authorization). Equivalente do zapi_token. NAO entra na view nina_settings_public. ATENCAO: hoje o papel authenticated tem SELECT nesta coluna na tabela base, igual as outras credenciais desta tabela — RLS filtra linha, nao coluna. Ate existir REVOKE por coluna, tratar como legivel por qualquer membro do tenant.';
