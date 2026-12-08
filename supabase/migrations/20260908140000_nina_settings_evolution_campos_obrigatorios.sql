-- ============================================================================
-- Provider 'evolution' exige os TRES campos preenchidos
-- ============================================================================
-- Irma da `nina_settings_zapi_token_required` (20260821100000:132-146), e pelo
-- mesmo motivo: provider ativo sem credencial e falha silenciosa. O COMMENT da
-- constraint do Z-API descreve o sintoma exato — "o lead nao e atendido, sem
-- sintoma na tela". Aqui e pior um grau, porque a Evolution precisa de TRES
-- valores e nao de um: sem `evolution_base_url` nao ha para onde chamar, sem
-- `evolution_instance_name` nao ha path (o endpoint e
-- POST <base_url>/message/sendText/<instancia>), e sem `evolution_api_key` o
-- servidor responde 401. Faltando qualquer um dos tres, o resultado e o mesmo.
--
-- A REGRA E CONDICIONAL AO PROVIDER, e nao `NOT NULL` nas colunas: quem usa
-- Cloud API ou Z-API nao tem servidor Evolution nenhum e nao deve ser obrigado a
-- inventar tres valores. E o que o `OR` do lado esquerdo diz.
--
-- `coalesce(...) <> ''` e nao `IS NOT NULL`, copiado do precedente: NULL e string
-- vazia sao o mesmo estado para quem consome, e sem isso salvar `''` pela tela
-- continuaria passando. Como no precedente, a expressao NAO usa `btrim` — um
-- valor de um espaco em branco passa. E a mesma folga que a constraint do Z-API
-- tem; ficou igual de proposito para as duas regras nao divergirem, e esta
-- registrado aqui para quem for apertar as duas juntas.
--
-- NAO REPLICA O BLOCO 1 DO PRECEDENTE (a pre-checagem que aborta listando os
-- tenants em falta). La ele existia porque havia linhas com provider 'zapi' sem
-- token no banco antes da regra. Aqui nao pode haver: o valor 'evolution' do
-- enum nasceu em 20260908120000, tres migrations atras, e a tabela tem 6 linhas
-- com ZERO em 'evolution' (medido em 08/09/2026). Bloco de pre-checagem aqui
-- seria codigo inalcancavel.
--
-- Guarda de existencia porque `ADD CONSTRAINT` nao aceita `IF NOT EXISTS`, e a
-- cadeia tem que ser replayavel — mesma razao anotada no precedente:128-131.
--
-- ESCOPO: so a constraint. O REVOKE das colunas de credencial ficou adiado para
-- o item do wizard — `REVOKE SELECT (coluna)` e no-op enquanto existe SELECT de
-- tabela (medido em 08/09/2026: o papel leu a coluna "revogada"), e a inversao
-- para lista de permitidas derruba `OnboardingWizard.tsx:278`.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.nina_settings'::regclass
       AND conname = 'nina_settings_evolution_campos_required'
  ) THEN
    ALTER TABLE public.nina_settings
      ADD CONSTRAINT nina_settings_evolution_campos_required
      CHECK (
        whatsapp_provider <> 'evolution'::public.whatsapp_provider
        OR (
          coalesce(evolution_base_url, '') <> ''
          AND coalesce(evolution_instance_name, '') <> ''
          AND coalesce(evolution_api_key, '') <> ''
        )
      );
  END IF;
END $$;

COMMENT ON CONSTRAINT nina_settings_evolution_campos_required ON public.nina_settings IS
  'Provider evolution exige os TRES campos nao vazios: evolution_base_url, evolution_instance_name e evolution_api_key. Faltando qualquer um, nao ha chamada possivel — o envio e POST <base_url>/message/sendText/<instancia> com a key no header apikey (medido em 08/09/2026, resposta 201), entao os tres entram na mesma URL/header. Sem esta regra o tenant fica configurado em evolution e nenhuma mensagem sai, sem sintoma na tela — mesmo defeito que a nina_settings_zapi_token_required existe para achar. Nao usa btrim: um espaco em branco passa, igual ao precedente do Z-API.';
