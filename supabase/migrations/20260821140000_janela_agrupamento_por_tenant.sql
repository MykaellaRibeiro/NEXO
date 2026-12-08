-- ============================================================================
-- A janela de agrupamento vira configuração do cliente (10s → 25s)
-- ============================================================================
-- DECISÃO DE PRODUTO, NÃO CONSERTO DE BUG
-- O lead manda a mensagem picada, o grouper concatena, a Nina responde UMA vez.
-- A concatenação já existe (`message-grouper:146`); muda só a espera. 25s porque
-- o intervalo típico entre mensagens de uma rajada no WhatsApp é de 2 a 8s: 10s
-- corta quem está escrevendo um pensamento mais longo, e 45s — que com janela
-- deslizante viraria quase dois minutos — lê como ninguém em casa.
--
-- POR QUE POR TENANT E NÃO CONSTANTE DA WOLF
-- Tempo de espera antes de responder é config de cliente: estética quer 25s,
-- plantão quer 5s. É a mesma decisão de arquitetura de `response_delay_min/max`
-- (20251126124558:276-277), que já mora aqui e já é por tenant.
--
-- ---------------------------------------------------------------------------
-- ERA TRÊS LUGARES, E UM DIVERGIA
-- ---------------------------------------------------------------------------
--   `zapi-webhook:12`       GROUPING_DELAY_MS = 10000
--   `whatsapp-webhook:13`   GROUPING_DELAY_MS = 10000
--   `process_after` DEFAULT now() + 20 segundos   (20251209210741:3)  <- divergente
--
-- Os dois primeiros viram leitura desta coluna, com fallback em
-- `_shared/grouping.ts`. O terceiro é tratado na seção 3 — e a razão de ele NÃO
-- ser simplesmente apagado está escrita lá, porque é a parte contraintuitiva.
--
-- O SEED NÃO PRECISA MUDAR, e isso é o que torna esta migration barata
-- `seed_tenant_defaults` insere `nina_settings` com QUATRO colunas —
-- `(tenant_id, user_id, is_active, whatsapp_verify_token)` — e deixa todo o resto
-- por DEFAULT da coluna (corpo vivo em 20260821110000, originado em
-- 20260820140000:171-172). Uma coluna `NOT NULL DEFAULT` nasce preenchida em todo
-- tenant novo sem tocar naquela função, e portanto sem repetir aquele corpo
-- inteiro aqui. Se o seed enumerasse colunas, esta migration seria o dobro.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. A coluna, com o CHECK que a torna configuração em vez de pé no próprio pé
-- ----------------------------------------------------------------------------
-- `NOT NULL DEFAULT 25`: o ADD COLUMN preenche as linhas que já existem, inclusive
-- a linha legada de `tenant_id` NULL (20251126124558:291). Ninguém fica sem valor.
ALTER TABLE public.nina_settings
  ADD COLUMN IF NOT EXISTS grouping_delay_seconds integer NOT NULL DEFAULT 25;

-- O CHECK não é zelo — os dois extremos quebram o fluxo de formas diferentes:
--   0  -> `process_after` nasce no passado, o grouper pega cada fragmento na hora
--         e a Nina responde 3x a uma mensagem picada em 3. É exatamente o bug que
--         a janela existe para matar, agora com o cliente como autor.
--   300 -> `scheduleNextProcessing` (`message-grouper:343-346`) limita cada salto
--         de auto-reagendamento a 30s, então uma janela de 300s viraria uma
--         corrente de 10 auto-invocações por rajada.
-- O teto de 60 também é o que mantém o teto da janela deslizante
-- (`_shared/grouping.ts:GROUPING_MAX_WINDOW_MS`, 120s) sempre >= 2x a janela: teto
-- menor que a janela faria o grupo fechar ANTES de a janela vencer, e cada
-- mensagem seria respondida sozinha.
--
-- DO/EXCEPTION porque `ADD CONSTRAINT` não tem `IF NOT EXISTS` e esta migration
-- precisa ser reaplicável sobre o banco de construção, que foi montado pelo
-- script e não pela cadeia.
DO $$
BEGIN
  ALTER TABLE public.nina_settings
    ADD CONSTRAINT nina_settings_grouping_delay_seconds_check
    CHECK (grouping_delay_seconds BETWEEN 1 AND 60);
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

COMMENT ON COLUMN public.nina_settings.grouping_delay_seconds IS
  'Janela de agrupamento de mensagens do lead, em segundos (1-60, default 25). Lida pelos dois webhooks via _shared/grouping.ts. O teto da janela deslizante NAO esta aqui: e constante em _shared/grouping.ts, por ser valvula de seguranca e nao config de cliente.';

-- ----------------------------------------------------------------------------
-- 2. A view pública ganha a coluna
-- ----------------------------------------------------------------------------
-- `nina_settings_public` (20260727154920:8-24) enumera coluna por coluna e está EM
-- USO pelo front (`useCompanySettings.tsx:41-45`). Sem a coluna aqui, quando a
-- tela vier o membro comum — que não tem a policy de owner/admin sobre a tabela —
-- não veria o campo, e isso apareceria como bug da tela.
--
-- A coluna entra NO FIM da lista, depois de `updated_at`: `CREATE OR REPLACE VIEW`
-- só aceita acrescentar no fim, nunca reordenar, renomear ou retipar. O corpo vem
-- repetido inteiro porque `CREATE OR REPLACE` exige a query completa.
-- Nada no front quebra: o único leitor pede duas colunas nominais.
CREATE OR REPLACE VIEW public.nina_settings_public AS
SELECT
  id, tenant_id, user_id,
  is_active, auto_response_enabled, adaptive_response_enabled,
  message_breaking_enabled, response_delay_min, response_delay_max,
  timezone, business_hours_start, business_hours_end, business_days,
  async_booking_enabled, route_all_to_receiver_enabled,
  company_name, sdr_name, ai_model_mode,
  audio_response_enabled, ai_scheduling_enabled,
  whatsapp_provider, whatsapp_phone_number_id, whatsapp_business_account_id,
  zapi_instance_id, zapi_webhook_url,
  elevenlabs_voice_id, elevenlabs_model, elevenlabs_stability,
  elevenlabs_similarity_boost, elevenlabs_style, elevenlabs_speaker_boost,
  elevenlabs_speed, elevenlabs_use_platform_account,
  created_at, updated_at,
  grouping_delay_seconds
FROM public.nina_settings
WHERE public.is_tenant_member(tenant_id);

-- `CREATE OR REPLACE VIEW` preserva grants e reloptions, mas os dois vêm
-- repetidos: o dia em que alguém precisar de um DROP/CREATE (para reordenar ou
-- retipar coluna) é o dia em que a ausência destas duas linhas silencia a view
-- para o `authenticated` e a faz rodar com privilégio de dono.
GRANT SELECT ON public.nina_settings_public TO authenticated;
ALTER VIEW public.nina_settings_public SET (security_invoker = true);

-- ----------------------------------------------------------------------------
-- 3. O DEFAULT de `process_after`: alinhado, e por que NÃO é apagado
-- ----------------------------------------------------------------------------
-- Ele é um default GLOBAL para um valor que agora é POR TENANT, então vai divergir
-- de novo por construção. As três saídas foram consideradas:
--
--   apagar o DEFAULT  -> `process_after` fica NULL, e `.lte('process_after', ...)`
--     (`message-grouper:30`) NUNCA casa com NULL. A linha some das duas camadas:
--     nem o grouper a pega, nem o varredor de fila a acha. É PERDA SILENCIOSA DE
--     LEAD, pior que qualquer número errado. Descartado.
--   `SET DEFAULT now()`  -> falha alto: sem agrupamento, resposta por fragmento.
--   alinhar em 25s  -> herda o mesmo número que o código usaria. Escolhido.
--
-- Hoje NENHUM escritor omite o campo: os dois webhooks sempre o passam, e são os
-- únicos que inserem nesta fila (conferido). Então este DEFAULT só morde no dia em
-- que aparecer um terceiro escritor — e nesse dia é melhor ele herdar 25s do que
-- não agrupar, e muito melhor do que a linha nunca ser respondida.
ALTER TABLE public.message_grouping_queue
  ALTER COLUMN process_after SET DEFAULT (now() + interval '25 seconds');

COMMENT ON COLUMN public.message_grouping_queue.process_after IS
  'Instante em que o grupo fecha. Escrito pelos webhooks a partir de nina_settings.grouping_delay_seconds; o DEFAULT abaixo e so fallback para escritor que omita o campo, e esta alinhado ao default daquela coluna (25s) de proposito. NAO troque este DEFAULT por NULL: message-grouper filtra por .lte(process_after), que nunca casa com NULL, e a linha ficaria invisivel para sempre.';
