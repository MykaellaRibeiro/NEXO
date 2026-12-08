-- ============================================================================
-- nina_settings.evolution_webhook_secret — segredo do webhook, por tenant
-- ============================================================================
-- MEDIDO EM 08/09/2026, nao inferido: `POST /webhook/set/{instancia}` da
-- Evolution 2.3.7 aceita headers customizados. O corpo vai aninhado em
-- `webhook`, e o campo e `headers`, objeto plano:
--   {"webhook":{"enabled":true,"url":"...","events":["MESSAGES_UPSERT"],
--     "base64":true,"headers":{"x-nexo-secret":"<este valor>"}}}
-- O `GET /webhook/find/{instancia}` devolve os headers gravados, com o mesmo
-- nome de campo. Ou seja: da para autenticar a recepcao por header, que e o
-- desenho que o `zapi-webhook` ja usa (`zapi-webhook:220-222`).
--
-- POR QUE UM SEGREDO NOSSO, E NAO A `evolution_api_key`:
-- comparar o webhook contra a key da Evolution obrigaria descobrir QUAL key ela
-- manda (o `apikey` que viaja no corpo e o token da INSTANCIA; o que temos
-- gravado e a key GLOBAL — sao valores diferentes). Foi exatamente essa confusao
-- que gerou o `invalid_signature` do Z-API, documentada em
-- `zapi-webhook:194-204`. Com segredo proprio a comparacao e contra um valor que
-- este projeto escolheu e conhece, e a duvida deixa de existir.
--
-- E CREDENCIAL, e vale para ela tudo o que vale para as outras desta tabela:
-- NAO entra na view `nina_settings_public` (que enumera as 36 colunas uma por
-- uma, entao coluna nova nao entra sozinha), e quem for compara-la roda com
-- service_role.
--
-- ATENCAO, MESMO BURACO DAS OUTRAS CREDENCIAIS: o papel `authenticated` tem
-- SELECT nas colunas da TABELA BASE, e RLS filtra LINHA e nao COLUNA — medido em
-- 08/09/2026. Enquanto o REVOKE por coluna nao existir (adiado para o item do
-- wizard, porque `REVOKE SELECT (coluna)` e no-op enquanto ha SELECT de tabela e
-- a inversao para lista de permitidas derruba `OnboardingWizard.tsx:278`),
-- tratar este segredo como legivel por qualquer membro do tenant.
--
-- NULLABLE E SEM DEFAULT: um default aqui seria segredo versionado no repo, que
-- e a pior variacao possivel de "credencial em arquivo do Git". Cada tenant
-- recebe o seu, gerado fora daqui.
--
-- NAO ENTRA NA CONSTRAINT `nina_settings_evolution_campos_required`
-- (20260908140000), e isso e decisao, nao esquecimento: os tres campos daquela
-- regra sao o que o ENVIO precisa, e o envio ja funciona sem webhook nenhum
-- (provado em 08/09/2026). O segredo do webhook e preenchido DEPOIS, quando a
-- recepcao for ligada. Soma-lo aquele predicado impediria cadastrar um tenant em
-- 'evolution' para so enviar — que e exatamente o estado em que o projeto esta.

ALTER TABLE public.nina_settings
  ADD COLUMN IF NOT EXISTS evolution_webhook_secret text;

COMMENT ON COLUMN public.nina_settings.evolution_webhook_secret IS
  'CREDENCIAL. Segredo que o Nexo exige no header do webhook da Evolution deste tenant, comparado como em zapi-webhook:220-222 (segredo do tenant resolvido, nunca de outro). Gravado na instancia via POST /webhook/set/<instancia> no campo headers, ex. {"x-nexo-secret":"<valor>"}; o GET /webhook/find devolve o que foi gravado (medido em 08/09/2026 na 2.3.7). NAO e a apikey da Evolution e nao deve ser comparado com ela: o apikey que a Evolution manda no corpo do webhook e o token da instancia, diferente da key global. NAO entra na view nina_settings_public. Atencao: hoje o papel authenticated tem SELECT nesta coluna na tabela base — RLS filtra linha, nao coluna — ate existir REVOKE por coluna. ARMADILHA DE OPERACAO: com enabled=false a Evolution zera o events; ao ligar, mande events no MESMO POST que poe enabled=true, senao o webhook fica ativo escutando nada.';
