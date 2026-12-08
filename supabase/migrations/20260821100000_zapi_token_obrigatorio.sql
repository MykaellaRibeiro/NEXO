-- ============================================================================
-- Token da instância Z-API obrigatório — no BANCO, não na tela
-- ============================================================================
-- ESTE ARQUIVO FOI REESCRITO NO LUGAR, E O MOTIVO IMPORTA
-- A primeira versão desta migration exigia `zapi_client_token`, com a
-- justificativa "sem ele o zapi-webhook recusa toda mensagem com 401". Aquilo
-- **era verdade quando foi escrito e deixou de ser no mesmo dia**: a premissa
-- durou cerca de seis horas. A migration nunca foi aplicada em nenhum banco
-- (`supabase migration list` mostrava o remoto vazio nela), então não há nada a
-- corrigir por migration nova — corrigir por cima criaria uma constraint errada
-- em produção só para removê-la na linha seguinte. O que existe do mundo antigo
-- está no histórico do Git.
--
-- ---------------------------------------------------------------------------
-- O QUE FOI MEDIDO EM 21/08/2026, e derrubou a premissa antiga
-- ---------------------------------------------------------------------------
--   no banco                  -> length(zapi_token) = 24
--                                length(zapi_client_token) = 34
--   no log da requisição real -> header `z-api-token` = 24 caracteres
--
-- Ou seja: **a Z-API manda no header o token da INSTÂNCIA (`zapi_token`), não o
-- da CONTA (`zapi_client_token`)**. O webhook comparava com o da conta, e nunca
-- batia — era metade do `invalid_signature` que recusava webhook legítimo (a
-- outra metade era o nome do header). A medição está registrada no ponto onde
-- ela é usada, em `zapi-webhook/index.ts:192-203`.
--
-- Depois disso (commit ebaa0a5) o webhook passou a:
--   autenticar principalmente por `zapi_token`, aceitando `zapi_client_token`
--     como alternativa (`zapi-webhook/index.ts:219-221`);
--   **exigir `zapi_token`**: tenant com essa coluna vazia é recusado com 401 e
--     `no_zapi_token` no log (`zapi-webhook/index.ts:165-173`).
--
-- Então a coluna cuja ausência hoje deixa o lead sem atendimento é `zapi_token`,
-- e é ela que esta constraint passa a exigir.
--
-- ---------------------------------------------------------------------------
-- POR QUE `zapi_client_token` FICA OPCIONAL
-- ---------------------------------------------------------------------------
-- Ele NÃO é resíduo: continua em uso no ENVIO. `ZApiProvider.headers()`
-- (`_shared/whatsapp-provider.ts:117-121`) manda `Client-Token` **se existir** —
-- e é exatamente esse `if` que decide a questão.
--
-- O token de segurança da conta é um recurso que o cliente LIGA OU NÃO no painel
-- da Z-API dele. Com ele ligado, envio sem o header é recusado pela Z-API; com
-- ele desligado, o header é desnecessário. **O banco não tem como saber em qual
-- dos dois estados a conta do cliente está** — essa informação vive na Z-API, não
-- aqui. Uma constraint que o exigisse estaria obrigando todo cliente Z-API a
-- preencher um campo que boa parte deles não tem, e o custo de errar para esse
-- lado é bloquear o cadastro de quem está certo.
--
-- Regra que fica: obrigatório o que o NOSSO código exige para funcionar
-- (`zapi_token`); opcional o que depende de configuração externa que não podemos
-- inspecionar (`zapi_client_token`). Quando ele falta e a conta exige, o sintoma
-- aparece no ENVIO, com erro da Z-API no log do `whatsapp-sender` — visível, ao
-- contrário do silêncio de um webhook recusado.
--
-- ---------------------------------------------------------------------------
-- POR QUE ISTO VEM PARA O BANCO, e não fica só na validação de tela
-- ---------------------------------------------------------------------------
-- Validação de tela avisa; ela não fecha. Duas razões concretas:
--   1. A coluna aceita string vazia. Nada no banco distingue "não configurado"
--      de "configurado com nada".
--   2. `nina_settings` é gravável por fora da tela: a policy
--      "Owners admins manage tenant nina_settings" (`20260715032122:250`) dá
--      `UPDATE` a qualquer owner/admin do tenant com a chave anon e um cliente
--      HTTP. E o `service_role` das Edge Functions bypassa RLS inteiro.
-- É a regra do projeto: validação que só existe no front não é validação. Aqui é
-- ainda mais direto — quem grava vazio não vê erro, e quem descobre é o lead que
-- não foi respondido.
--
-- PENDÊNCIA DE TELA, E ELA MUDOU DE CAMPO
-- A linha 32 da lista "fora do escopo" do documento mestre descreve a validação
-- de tela para o **Client-Token**, com `ApiSettings.tsx:664,713,715-721`. Aquela
-- descrição nasceu da premissa velha e hoje aponta para o campo ERRADO: marcar
-- `zapi_client_token` como obrigatório na tela passou a ser um bug, não uma
-- pendência. O aviso que falta é sobre `zapi_token`. Registrado aqui porque é
-- aqui que quem for mexer vai olhar; a linha do documento precisa ser corrigida
-- por quem o edita.
--
-- POR QUE SEM `NOT VALID`
-- A constraint entra **validada**, conferindo as linhas que já existem.
-- `whatsapp_provider` é `NOT NULL DEFAULT 'cloud_api'` (`20260714152224:11`) e a
-- única ocorrência de `'zapi'` em toda a cadeia é a definição do enum
-- (`20260714152224:5`) — nenhuma migration atribui `'zapi'` a ninguém, e o seed
-- (`20260820140000`) não define provider, então a linha que ele cria pega o
-- default. Toda linha nascida pela cadeia tem `'cloud_api'` e satisfaz a condição
-- por vacuidade. Só o front cria linha `'zapi'` — e é justamente por isso que o
-- bloco 1 confere antes: o banco de construção tem linha criada pela tela.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Confere antes, e falha dizendo onde
-- ----------------------------------------------------------------------------
-- Abortar aqui é melhor do que deixar o `ALTER` estourar: a mensagem genérica do
-- Postgres diz que a constraint falhou, não QUAL tenant está sem token.
DO $$
DECLARE
  n int;
  ids text;
BEGIN
  SELECT count(*), string_agg(coalesce(tenant_id::text, 'tenant_id NULL'), ', ')
    INTO n, ids
    FROM public.nina_settings
   WHERE whatsapp_provider = 'zapi'::public.whatsapp_provider
     AND coalesce(zapi_token, '') = '';

  IF n > 0 THEN
    RAISE EXCEPTION
      '[zapi_token_obrigatorio] % linha(s) de nina_settings com provider zapi e zapi_token vazio: %. '
      'Estes tenants HOJE recebem 401 em toda mensagem que chega (zapi-webhook:165-173, outcome no_zapi_token), '
      'ou seja, a constraint nao criou o problema: ela achou. '
      'Preencha o token da INSTANCIA (24 caracteres, nao o Client-Token de 34) '
      'desses tenants e rode a migration de novo.', n, ids;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. A constraint
-- ----------------------------------------------------------------------------
-- `coalesce(...) <> ''` e não `IS NOT NULL`: NULL e string vazia são o mesmo
-- estado para quem consome (o webhook recusa nos dois), então a constraint trata
-- os dois igual. Sem isso, salvar `''` pela tela continuaria passando.
--
-- Não é `NOT NULL` na coluna, e o `OR` é o motivo: quem usa Cloud API não tem
-- token de instância nenhum e não deve ser obrigado a inventar um. A regra é
-- condicional ao provider ativo, e é isso que a expressão diz.
--
-- Guarda de existência porque `ADD CONSTRAINT` não aceita `IF NOT EXISTS` —
-- sem ela, rodar a cadeia duas vezes falharia com "already exists", que é
-- exatamente a classe de falha de replay registrada na linha 17 da lista "fora
-- do escopo".
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.nina_settings'::regclass
       AND conname = 'nina_settings_zapi_token_required'
  ) THEN
    ALTER TABLE public.nina_settings
      ADD CONSTRAINT nina_settings_zapi_token_required
      CHECK (
        whatsapp_provider <> 'zapi'::public.whatsapp_provider
        OR coalesce(zapi_token, '') <> ''
      );
  END IF;
END $$;

COMMENT ON CONSTRAINT nina_settings_zapi_token_required ON public.nina_settings IS
  'Provider zapi exige zapi_token (token da INSTANCIA, 24 chars) nao vazio: sem ele o zapi-webhook recusa toda mensagem com 401 e o lead nao e atendido, sem sintoma na tela. zapi_client_token (token da CONTA, 34 chars) fica OPCIONAL de proposito: ele so e necessario quando o cliente liga o token de seguranca no painel da Z-API, e o banco nao tem como saber esse estado. Medido em 21/08/2026: o header z-api-token traz os 24 chars da instancia, nao os 34 da conta.';
