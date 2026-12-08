-- ============================================================================
-- Seis janelas fixas por campanha — filtro de período sem série diária
-- ============================================================================
-- O front precisa de filtro de período. A série diária resolveria, mas custa
-- tabela grande, backfill, mudança de MAX_PAGES e risco de resposta assíncrona.
-- Esta é a via mais barata que entrega o filtro: SEIS totais fechados por
-- campanha, um por `date_preset`, cada um vindo de uma chamada ao endpoint
-- dedicado `/{conta}/insights?level=campaign&date_preset=X`.
--
-- MEDIDO NA CONTA act_556822737143106 EM 31/08, antes de escrever isto:
--   * `maximum` é SÍNCRONO (veio `data`, não `report_run_id`), 15 campanhas em
--     UMA página, `date_start` 2024-12-06 em todas — quase 2 anos, a retenção da
--     Meta não mordeu. Maior acumulado: 18.951,19 na CP10.
--   * `last_7d` é SÍNCRONO e devolveu 3 campanhas, não 15 — campanha sem
--     veiculação na janela simplesmente NÃO VEM. É o fato que desenha a regra de
--     linha ausente, abaixo.
--   * `actions` completo nas duas: CP15 traz `lead`, `onsite_web_lead` e
--     `offsite_conversion.fb_pixel_lead` com valor 3 no MESMO registro — a
--     armadilha do pixel de novo, e o critério `lead` continua sendo o certo.
--
-- ----------------------------------------------------------------------------
-- POR QUE LINHA POR JANELA, E NÃO CINCO GRUPOS DE COLUNAS EM meta_campaigns
-- ----------------------------------------------------------------------------
-- Não é só 20 colunas contra 6. Com grupos de colunas seriam necessários
-- `date_start`/`date_stop` POR JANELA — 30 colunas — ou abandonar o invariante
-- de 20260824200000, que é gravar o período que a META devolveu e não o que
-- pedimos. Esse invariante deixou de ser zelo e virou obrigatório aqui, porque
-- `maximum` significa coisa diferente a cada sync e por campanha (é limitado à
-- vida dela): sem as duas datas na linha, o número de `maximum` não tem período.
--
-- E há a falha parcial, que é o motivo mais forte — ver o bloco seguinte.
--
-- ----------------------------------------------------------------------------
-- ATOMICIDADE: NÃO É ATÔMICO, É OBSERVÁVEL POR JANELA
-- ----------------------------------------------------------------------------
-- São seis chamadas. Falhar na terceira deixaria "dado meio velho" — e a decisão
-- é não esconder isso, e sim torná-lo legível:
--
--   * cada janela grava logo após o próprio fetch, com o MESMO `synced_at` da
--     invocação. Uma janela que falha não bloqueia as outras cinco e não desfaz
--     as que já gravaram: fica com a linha anterior e um `synced_at` MAIS VELHO.
--   * é exatamente isso que os cinco grupos de colunas impossibilitariam: numa
--     linha só, com um `synced_at` só, metade fresca e metade velha é
--     indistinguível. Aqui a idade é por janela, porque a linha é por janela.
--   * a sync devolve `warning` nomeando a janela que caiu, e `ok:false`.
--
-- ----------------------------------------------------------------------------
-- LINHA AUSENTE ≠ ZERO ≠ leads NULL — TRÊS ESTADOS, E COMO LER CADA UM
-- ----------------------------------------------------------------------------
-- `last_7d` devolveu 3 de 15 campanhas, e esta sync NÃO DELETA (decisão de
-- 20260824180000). Então a linha da semana passada PERSISTE, e lida sem cuidado
-- ela mente: mostra gasto de 7 dias que já não existe.
--
--   >>> CORRENTE = as linhas cujo `synced_at` é o MÁXIMO daquela janela. <<<
--
-- Como toda rodada bem-sucedida carimba o mesmo instante em todas as linhas que
-- escreveu, "linha da rodada atual" é `synced_at` igual ao máximo da janela.
-- Linha com carimbo anterior significa "a Meta parou de devolver esta campanha
-- nesta janela" — ou seja, SEM VEICULAÇÃO no período. Os três estados:
--
--   linha ausente (ou carimbo velho) = a campanha não veiculou nessa janela.
--   leads = 0                        = veiculou, e não houve nenhuma ação `lead`.
--   leads = NULL                     = `actions` veio numa forma que não sabemos
--                                      ler. É ausência de leitura, não de lead.
--
-- Nada disso inventa zero e nada disso exige DELETE.
--
-- QUEM LÊ TEM DE APLICAR O FILTRO DE `synced_at`. Não há view pronta de
-- propósito: criar uma agora seria escolher a forma da leitura antes de existir
-- tela que a use. Quando a tela existir, ou a query do front filtra, ou nasce uma
-- view — e aí ela nasce com consumidor.
--
-- SUBTRAÇÃO 14d − 7d (a pílula de variação sem série diária): só vale entre
-- linhas do MESMO `synced_at`, senão mistura duas fotos. Vale para spend,
-- impressions, clicks e leads, que são aditivas; CTR/CPC/CPM se recalculam dos
-- componentes subtraídos — subtrair razão de razão dá número sem significado.
--
-- ----------------------------------------------------------------------------
-- A COLUNA CHAMA `date_preset`, E NÃO `window`
-- ----------------------------------------------------------------------------
-- `WINDOW` é palavra RESERVADA no Postgres (cláusula de window function). Uma
-- coluna com esse nome exigiria aspas em toda query, para sempre, e a primeira
-- que esquecer falha com erro de sintaxe que não parece ser sobre o nome.
-- `date_preset` ainda é mais honesto: é literalmente o valor que vai no
-- parâmetro `date_preset` da chamada à Graph.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.meta_campaign_window_insights (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  -- Faz parte da chave pelo mesmo motivo de 20260824200000: o token é de
  -- agência e a conta do tenant pode mudar.
  ad_account_id text NOT NULL,
  campaign_id text NOT NULL,

  -- A janela pedida. O CHECK existe para que um preset digitado errado no código
  -- falhe na escrita, e não vire uma sétima janela fantasma que ninguém lê.
  date_preset text NOT NULL CHECK (date_preset IN (
    'last_7d', 'last_14d', 'last_30d', 'last_60d', 'last_90d', 'maximum'
  )),

  spend numeric,
  impressions bigint,
  clicks bigint,
  leads bigint,
  leads_action_type text,

  -- O período que a META devolveu para ESTA linha, nunca o que pedimos.
  -- Obrigatório aqui, não opcional: `maximum` muda de significado a cada sync.
  date_start date,
  date_stop date,

  synced_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT meta_campaign_window_insights_key
    UNIQUE (tenant_id, ad_account_id, campaign_id, date_preset)
);

-- A UNIQUE começa em tenant_id, então serve de índice para a leitura por tenant.
-- Um índice extra por (tenant_id, ad_account_id, date_preset, synced_at DESC)
-- seria o que a regra do "synced_at máximo" pede, mas fica para quando houver
-- consulta real medindo lentidão: índice sem query é peso de escrita sem ganho.

COMMENT ON TABLE public.meta_campaign_window_insights IS
$c$Totais de insight por (campanha, janela) para as seis janelas fixas, escritos só pela Edge Function meta-ads-sync (service_role). Upsert por (tenant_id, ad_account_id, campaign_id, date_preset); nada é deletado.

>>> ANTES DE LER ESTA TABELA NUMA TELA, LEIA ISTO. <<<

CORRENTE = as linhas cujo synced_at é o MÁXIMO daquela janela. Toda rodada bem-sucedida carimba o MESMO synced_at em tudo que escreveu, então "linha da rodada atual" é synced_at igual ao máximo da janela. Sem esse filtro a tela mostra período que já passou: campanha sem veiculação na janela NÃO VEM da Meta (medido em 31/08: last_7d devolveu 3 de 15 campanhas), a sync não deleta, e a linha da semana passada persiste com o gasto de então.

TRÊS ESTADOS, e eles significam coisas diferentes:
  1. SEM LINHA CORRENTE (ausente, ou com carimbo mais velho que o máximo da janela) = a campanha não veiculou nesse período. Não é zero: é ausência de veiculação.
  2. leads = 0 = veiculou, e não houve nenhuma ação `lead`. Isto É medição.
  3. leads = NULL = o campo `actions` veio em forma que não sabemos ler. É ausência de LEITURA, não de lead.

FALHA PARCIAL É VISÍVEL AQUI, de propósito: são seis chamadas à Graph e cada janela grava logo após o próprio fetch. Se uma falhar, as outras cinco ficam corretas e a que falhou mantém a linha anterior com synced_at MAIS VELHO — a idade é por janela porque a linha é por janela. Uma tela que ignore o synced_at apresenta as duas como se tivessem a mesma idade.

SUBTRAÇÃO 14d − 7d (variação vs. período anterior sem série diária): só vale entre linhas do MESMO synced_at, senão mistura duas fotos. Vale para spend, impressions, clicks e leads, que são aditivas. CTR/CPC/CPM se recalculam dos componentes subtraídos — subtrair razão de razão dá número sem significado.$c$;

COMMENT ON COLUMN public.meta_campaign_window_insights.date_preset IS
  'Janela pedida à Graph (parâmetro date_preset). Não se chama `window` porque WINDOW é palavra reservada no Postgres e exigiria aspas em toda query.';

COMMENT ON COLUMN public.meta_campaign_window_insights.leads IS
  'Leads na janela, de actions[action_type = lead]. 0 = veiculou e não houve ação lead. NULL = actions veio em forma ilegível — ausência de LEITURA, não de lead. Campanha que não veiculou na janela não tem linha corrente (ver o comentário da tabela). Medido em 31/08: last_7d da CP15 traz lead=3, onsite_web_lead=3 e offsite_conversion.fb_pixel_lead=3 no mesmo registro, para o MESMO lead — somar as variantes contaria três vezes.';

COMMENT ON COLUMN public.meta_campaign_window_insights.synced_at IS
  'Instante da RODADA que escreveu esta linha — igual em todas as linhas que a mesma invocação gravou. É o que torna a falha parcial legível (janela que falhou fica com carimbo mais velho) e o que autoriza a subtração 14d − 7d, que só vale entre linhas do mesmo synced_at.';

-- ----------------------------------------------------------------------------
-- RLS + privilégios — mesmo padrão de 20260824180000:87-108
-- ----------------------------------------------------------------------------
-- Policy só de SELECT. Nenhuma policy de escrita para usuário: quem escreve é a
-- meta-ads-sync com service_role, que bypassa RLS — a tranca daquele caminho é o
-- requireServiceRole no código.
ALTER TABLE public.meta_campaign_window_insights ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members read tenant meta_campaign_window_insights"
  ON public.meta_campaign_window_insights;
CREATE POLICY "Members read tenant meta_campaign_window_insights"
  ON public.meta_campaign_window_insights
  FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));

GRANT SELECT ON public.meta_campaign_window_insights TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.meta_campaign_window_insights FROM authenticated;
GRANT ALL ON public.meta_campaign_window_insights TO service_role;

-- ----------------------------------------------------------------------------
-- DÍVIDA QUE ESTA MIGRATION CRIA, dita aqui para não parecer descuido
-- ----------------------------------------------------------------------------
-- `last_30d` passa a existir em DOIS lugares: nas colunas de `meta_campaigns`
-- (escritas pelo insights ANINHADO em /campaigns, meta-ads-sync:460) e na linha
-- `date_preset = 'last_30d'` desta tabela. São dois fetches distintos da mesma
-- verdade, e é o "dois escritores divergentes" declarado do projeto — podem
-- discordar por terem sido buscados em instantes diferentes da mesma rodada.
--
-- Não foi resolvido aqui de propósito: retirar o bloco aninhado de `campQs`
-- deixaria `meta_campaigns.spend` sem fonte, e é ele que a tela de Marketing lê
-- hoje (api.ts, fetchMetaCampaigns). A retirada é o passo seguinte, quando o
-- front passar a ler esta tabela — e aí o `campQs` para de ser a chamada frágil
-- e o PAGE_LIMIT_CAMPAIGNS deixa de precisar ficar em 25.