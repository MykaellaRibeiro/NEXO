-- ============================================================================
-- contacts.phone_number na forma canônica — o nono dígito nas linhas antigas
-- ============================================================================
-- POR QUE ESTA MIGRATION EXISTE
--
-- `phone_number` é metade da identidade do contato: a unique é
-- `contacts_tenant_phone_number_unique (tenant_id, phone_number)`
-- (20260826140000) e todo caminho de entrada procura o contato por
-- `.eq('phone_number', ...)`. Até 29/08 cada origem gravava esse campo de um
-- jeito: a `lead-capture` normalizava com um `toE164BR` que só prefixava `55`,
-- e os dois webhooks gravavam a string do provedor como veio. Faltava o nono
-- dígito do celular, obrigatório no Brasil desde 2016.
--
-- O resultado está medido neste banco: `5500000000000` e `5500000000000` eram a
-- MESMA pessoa em dois contatos, duas conversas e dois cards. Com a abordagem
-- de LP (a Nina falando primeiro, 30s depois do formulário) isso deixou de ser
-- incômodo de relatório: a pessoa preenche o formulário, clica no botão de
-- WhatsApp da página de obrigado, e recebe DUAS Ninas — uma em cada contato —
-- porque a mensagem dela não casa com o contato que a LP acabou de criar.
--
-- >>> ORDEM DE DEPLOY: ESTA MIGRATION VEM ANTES DO NORMALIZADOR. <<<
--
-- O normalizador (`supabase/functions/_shared/telefone.ts`, consumido por
-- `lead-capture`, `whatsapp-webhook` e o parser de `whatsapp-provider.ts`) faz
-- o inbound chegar SEMPRE em 13 dígitos. Se ele subir antes desta migration, o
-- inbound normalizado deixa de casar com as linhas de 12 dígitos que ainda
-- estiverem gravadas — e o webhook cria contato novo. É o mesmo defeito, agora
-- invertido e atingindo contato de cliente real. A ordem correta é:
--
--   1. resolver colisão de par duplicado (feito à mão em 31/08: o contato de
--      material de replay foi ESTACIONADO em DDD 00, não apagado);
--   2. esta migration;
--   3. deploy das functions com o normalizador.
--
-- `whatsapp_id` NÃO É TOCADO, de propósito. Aquela coluna guarda o endereço do
-- provedor como ele mandou, e o envio usa `contact.whatsapp_id ||
-- contact.phone_number` (whatsapp-sender:271). Normalizar identidade é decisão
-- nossa; reescrever endereço de entrega com uma forma que nós deduzimos seria
-- trocar o que funciona pelo que achamos que funciona.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- A REGRA, IGUAL À DO NORMALIZADOR
-- ----------------------------------------------------------------------------
-- Casa só `55` + DDD + 8 dígitos cujo primeiro dígito local seja 6, 7, 8 ou 9 —
-- celular de antes de 2016 — e insere o `9` na quinta posição. Fixo (2/3/4/5)
-- não é tocado: ele tem 8 dígitos por definição e já está certo.
--
-- IDEMPOTENTE POR CONSTRUÇÃO: o predicado exige `length = 12`, e a linha sai
-- daqui com 13. Rodar de novo casa zero linhas. Não há coluna de controle nem
-- `IF NOT EXISTS` improvisado — quem garante é a própria forma do dado.
--
-- A GUARDA DE COLISÃO não é decoração. Se o tenant já tiver a forma canônica
-- gravada em OUTRA linha, o UPDATE violaria a unique e abortaria a migration
-- inteira. Neste banco isso foi resolvido antes (o par "Pessoa A"), mas
-- produção é montada desta cadeia e pode ter pares que ninguém mediu: melhor a
-- linha sobrar sem normalizar, com aviso, do que a migration parar o deploy.
UPDATE public.contacts AS c
   SET phone_number = substr(c.phone_number, 1, 4) || '9' || substr(c.phone_number, 5)
 WHERE length(c.phone_number) = 12
   AND c.phone_number LIKE '55%'
   AND substring(c.phone_number FROM 5 FOR 1) IN ('6', '7', '8', '9')
   AND NOT EXISTS (
     SELECT 1
       FROM public.contacts AS existente
      WHERE existente.tenant_id = c.tenant_id
        AND existente.phone_number = substr(c.phone_number, 1, 4) || '9' || substr(c.phone_number, 5)
   );

-- ----------------------------------------------------------------------------
-- O QUE SOBROU FALA ALTO
-- ----------------------------------------------------------------------------
-- Linha que continua em 12 dígitos depois do UPDATE só pode ser colisão (a
-- guarda acima a pulou) — e colisão é duplicata viva, exatamente o que este
-- passo existe para eliminar. Ela não pode sumir num log de deploy: o aviso sai
-- nomeado, com tenant e telefone, para virar decisão de merge à mão como a que
-- foi feita em 31/08.
DO $$
DECLARE
  restantes int;
  detalhe   text;
BEGIN
  SELECT count(*), string_agg(tenant_id::text || ' ' || phone_number, ', ')
    INTO restantes, detalhe
    FROM public.contacts
   WHERE length(phone_number) = 12
     AND phone_number LIKE '55%'
     AND substring(phone_number FROM 5 FOR 1) IN ('6', '7', '8', '9');

  IF restantes > 0 THEN
    RAISE WARNING
      'normalizacao de telefone: % contato(s) NAO normalizado(s) por colisao com a forma canonica ja existente no mesmo tenant. Precisam de merge a mao: %',
      restantes, detalhe;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- FORA DO ALCANCE DESTA MIGRATION, e registrado para nao parecer esquecimento
-- ----------------------------------------------------------------------------
-- Linhas com 10 ou 11 dígitos (sem o `55`) não são tocadas aqui. Não existe
-- nenhuma neste banco — a única foi estacionada em 31/08 junto com o par
-- duplicado — e escrever uma regra para um caso que não ocorre é adivinhar o
-- formato do próximo. Elas também deixam de ser criadas pelos três caminhos de
-- entrada assim que o normalizador subir. O que ainda pode gerá-las são dois
-- arneses de teste que escrevem `contacts.phone_number` com tratamento próprio
-- (`test-whatsapp-message:25` e `simulate-audio-webhook:145`), anotados na
-- dívida — não são caminho de entrada de lead.

COMMENT ON COLUMN public.contacts.phone_number IS
  'Telefone em forma canônica: 55 + DDD + 9 dígitos (celular) ou 8 (fixo), só dígitos, sem +. Normalizado na entrada por supabase/functions/_shared/telefone.ts nos três caminhos (lead-capture, whatsapp-webhook, parser da Z-API). É metade da identidade do contato, com contacts_tenant_phone_number_unique; gravar duas formas do mesmo número cria contato, conversa e card duplicados. Endereço de ENTREGA é whatsapp_id, que guarda o id do provedor como veio e não é normalizado.';