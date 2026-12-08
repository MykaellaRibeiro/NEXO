-- ============================================================================
-- Passo B17 (etapa 1) — a escolha da conta de anúncio vira UMA operação atômica
-- ============================================================================
-- DECISÃO DE PRODUTO QUE ORIGINA ESTA RPC (27/08): a conta é escolhida UMA VEZ,
-- no onboarding assistido, e TRAVA. Nem cliente nem admin trocam pela tela;
-- troca futura é SQL da Wolf. Antes disso a escolha era um `update` direto do
-- navegador (`api.ts:1462-1481`), que gravava `nina_settings.meta_ad_account_id`
-- e mais nada — o vínculo em `tenant_ad_accounts` era colocado à mão, ANTES, por
-- SQL. Com o travamento, o vínculo passa a nascer no MOMENTO da escolha, e é
-- isso que exige as duas escritas juntas.
--
-- POR QUE RPC, E NÃO A EDGE FUNCTION SOZINHA
-- Toda chamada do supabase-js é um request HTTP em autocommit: duas escritas
-- seriam duas transações. Falhando a segunda, `nina_settings` ficaria apontando
-- para uma conta SEM vínculo — exatamente o estado em que a guarda da peça 3
-- (meta-ads-sync:297-345) devolve 403 e a tela fica sem dado, com o travamento
-- já consumido. Aqui as duas acontecem no mesmo BEGIN implícito da função.
--
-- E É TAMBÉM O QUE FECHA O TOCTOU: "consultar se está travado" e depois "gravar"
-- em dois passos deixa duas escolhas simultâneas passarem as duas pelo teste. O
-- `WHERE meta_ad_account_id IS NULL` do UPDATE é o teste E a trava na mesma
-- instrução — a segunda transação espera o lock da linha, reavalia o WHERE, não
-- acha linha e cai no erro de "já definida".
--
-- RISCO ACEITO CONSCIENTEMENTE, registrado aqui porque é decisão e não descuido:
-- esta função INSERE em `tenant_ad_accounts` em nome do chamador, e a peça 1
-- negou INSERT a `authenticated` justamente para ninguém se autorizar uma conta.
-- Como a listagem destravada mostra a carteira inteira da agência, um owner do
-- próprio cliente que chegue à tela ANTES da Wolf pode vincular seu tenant à
-- conta de um concorrente — e a peça 3 aprova, porque o vínculo passa a existir.
-- O que segura isso hoje NÃO é o código: é o processo. O link do NEXO só é
-- enviado ao cliente no dia do onboarding assistido, então a janela não existe.
-- >>> SE UM DIA O ACESSO FOR LIBERADO ANTES DO ONBOARDING, ESTA JANELA VOLTA A
-- EXISTIR e a proteção que faltava precisa entrar: um destravamento explícito
-- por tenant, ligado pela Wolf no início da sessão assistida. <<<
--
-- SECURITY DEFINER: a função escreve em `tenant_ad_accounts`, que não tem policy
-- de INSERT para usuário nenhum (20260827120000). É o ÚNICO caminho pelo qual um
-- usuário logado grava naquela tabela, e por isso o gate de papel está dentro
-- dela, antes de qualquer escrita. `pg_temp` no search_path porque em função
-- DEFINER um schema temporário do chamador na frente do `public` reescreveria
-- qual tabela cada nome resolve.
--
-- ERROS DISTINGUÍVEIS, um por causa. Os SQLSTATE `PTxxx` são a convenção que o
-- PostgREST traduz em status HTTP (PT403 -> 403, PT409 -> 409), mas o que o front
-- deve ler é o `code`/`message`, que chegam sempre, independente dessa tradução:
--   PT400 ad_account_id_invalid    formato fora de act_<numero>, ou vazio
--   PT400 tenant_id_missing        chamada sem tenant
--   PT403 forbidden               não é owner/admin daquele tenant (ou sem JWT)
--   PT409 ad_account_already_set  JÁ TRAVADO — é o caminho esperado do 2º clique
--   PT404 tenant_settings_not_found  tenant sem linha em nina_settings
-- `forbidden` e `ad_account_already_set` são erros DIFERENTES de propósito: um é
-- "você não pode", o outro é "não tem o que fazer" — juntá-los faria o front
-- pedir permissão para o operador quando o problema é que a conta já existe.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.claim_meta_ad_account(
  _tenant_id uuid,
  _account_id text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  -- Quem chama vem do JWT, NUNCA de parâmetro: parâmetro de usuário numa função
  -- DEFINER seria o próprio chamador dizendo quem ele é.
  _uid uuid := auth.uid();
  _account text := btrim(coalesce(_account_id, ''));
  _written text;
BEGIN
  IF _tenant_id IS NULL THEN
    RAISE EXCEPTION 'tenant_id_missing' USING ERRCODE = 'PT400';
  END IF;

  -- MESMO formato do CHECK de `tenant_ad_accounts` (20260827120000:42-43) e da
  -- comparação da peça 3. Recusa aqui em vez de normalizar: normalizar seria uma
  -- terceira ideia de formato, e a divergência entre as três é o bug que a
  -- whitelist existe para não ter. Sem prefixo, o INSERT abaixo bateria no CHECK
  -- e abortaria a transação — só que DEPOIS do UPDATE, com mensagem de banco em
  -- vez de erro nomeado.
  IF _account !~ '^act_[0-9]+$' THEN
    RAISE EXCEPTION 'ad_account_id_invalid' USING
      ERRCODE = 'PT400',
      DETAIL  = 'esperado act_<numero>';
  END IF;

  -- MESMA lista de papéis das policies de escrita de nina_settings
  -- (20260715032122:250-252) e do gate da meta-list-adaccounts (:129-145 do
  -- arquivo dela, meta-list-adaccounts/index.ts), para
  -- não existirem duas ideias de quem administra. `_uid` explícito: sob esta
  -- função o default `auth.uid()` de has_tenant_role funcionaria, mas passar o
  -- valor já lido torna visível que uma chamada sem usuário (service_role, que
  -- não tem `sub`) cai no IF acima e não em "membro de nada".
  IF _uid IS NULL OR NOT public.has_tenant_role(
       _tenant_id,
       ARRAY['owner','admin']::public.tenant_role[],
       _uid
     ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'PT403';
  END IF;

  -- O TRAVAMENTO. `updated_at` não é setado aqui: o trigger `set_updated_at`
  -- (20260304184800:92-93) já cuida, e dois escritores do mesmo campo é o padrão
  -- que este projeto já pagou para aprender.
  UPDATE public.nina_settings
     SET meta_ad_account_id = _account
   WHERE tenant_id = _tenant_id
     AND meta_ad_account_id IS NULL
  RETURNING meta_ad_account_id INTO _written;

  IF _written IS NULL THEN
    -- Nenhuma linha atingida tem DUAS causas possíveis, e elas pedem respostas
    -- opostas: conta já definida (nada a fazer, é o esperado) ou tenant sem linha
    -- de settings (defeito de provisionamento, o seed de 20260820140000 não
    -- rodou). Devolver a mesma coisa nos dois casos mandaria alguém procurar
    -- permissão onde falta linha.
    IF EXISTS (SELECT 1 FROM public.nina_settings WHERE tenant_id = _tenant_id) THEN
      RAISE EXCEPTION 'ad_account_already_set' USING
        ERRCODE = 'PT409',
        DETAIL  = 'a conta deste tenant já foi definida — troca é por SQL';
    END IF;
    RAISE EXCEPTION 'tenant_settings_not_found' USING ERRCODE = 'PT404';
  END IF;

  -- O VÍNCULO, na mesma transação. `DO NOTHING` porque a Wolf pode ter inserido
  -- a linha antes por SQL (foi assim nos dois tenants que já existem): a mesma
  -- conta vinda de dois caminhos é convergência, não conflito. Note que o
  -- ON CONFLICT cobre APENAS o par idêntico — outra conta para o mesmo tenant
  -- entra como linha nova, que é o que permite a troca por SQL no futuro.
  INSERT INTO public.tenant_ad_accounts (tenant_id, ad_account_id)
  VALUES (_tenant_id, _account)
  ON CONFLICT (tenant_id, ad_account_id) DO NOTHING;

  -- Devolve o que FICOU gravado, não o que foi pedido — é o mesmo cuidado do
  -- `assertWrote` do front (api.ts:1476-1480): confirmação vem da linha.
  RETURN _written;
END;
$$;

-- ----------------------------------------------------------------------------
-- Privilégios
-- ----------------------------------------------------------------------------
-- Função DEFINER nasce executável por PUBLIC. O REVOKE é obrigatório aqui, não
-- higiene: sem ele, `anon` (o papel de quem não fez login) poderia chamar — e o
-- gate interno só barraria porque `auth.uid()` é nulo, uma checagem a uma
-- refatoração de distância de virar porta aberta.
REVOKE ALL ON FUNCTION public.claim_meta_ad_account(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_meta_ad_account(uuid, text) TO authenticated;

-- service_role NÃO recebe EXECUTE de propósito: a chave de serviço não tem `sub`,
-- então `auth.uid()` é nulo e a chamada cairia em `forbidden` de qualquer forma.
-- A Wolf troca a conta por UPDATE direto no SQL Editor, como a decisão diz — o
-- papel `postgres` de lá não passa por estes privilégios.

COMMENT ON FUNCTION public.claim_meta_ad_account(uuid, text) IS
  'Registra a conta de anúncio escolhida no onboarding: grava nina_settings.meta_ad_account_id e o vínculo em tenant_ad_accounts na MESMA transação, e recusa se o tenant já tiver conta (PT409 ad_account_already_set). Gate interno: owner/admin via has_tenant_role. Único caminho pelo qual um usuário logado escreve em tenant_ad_accounts. Troca posterior é UPDATE por SQL da Wolf.';
