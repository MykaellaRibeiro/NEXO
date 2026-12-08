-- ============================================================================
-- Passo B4c — a conta entra na chave, e a janela dos insights fica registrada
-- ============================================================================
-- Dois achados de auditoria sobre 20260824180000:
--
--   1. `UNIQUE (tenant_id, campaign_id)` não tem a CONTA. O token é de agência e
--      enxerga 25+ contas; no dia em que `nina_settings.meta_ad_account_id` mudar,
--      a sync grava campanha de outra conta na MESMA chave e os dois conjuntos
--      ficam indistinguíveis na tabela — sem erro, sem sinal. A conta entra na
--      chave para que troca de conta seja linha nova, não sobrescrita silenciosa.
--
--   2. `spend/impressions/clicks` eram gravados SEM janela. Número sem período é
--      número sem significado: 30 dias e 7 dias ocupam a mesma coluna e ninguém
--      sabe qual está lendo. Passam a vir com `date_preset(last_30d)`, e o que é
--      gravado é o período que a PRÓPRIA Meta devolve (`date_start`/`date_stop`
--      do insight) — não o que pedimos. Se ela ignorar ou ajustar o preset, a
--      tabela mostra o que valeu, não o que foi pedido.
--
-- POR QUE DEFAULT E DEPOIS DROP DEFAULT, na mesma migration
-- `ad_account_id` precisa ser NOT NULL, mas as tabelas já têm linhas (gravadas
-- hoje, no B4). `NOT NULL` puro falharia. Como TODO o dado existente veio de UMA
-- conta — `act_221697049`, a primeira da conta de agência, única usada até aqui —
-- o backfill é conhecido e correto. O DEFAULT preenche as linhas de hoje e sai na
-- linha seguinte: coluna nova nunca deve herdar valor de conta por omissão, senão
-- um INSERT que esqueça a conta grava dado no lugar errado sem reclamar.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. A conta em cada linha
-- ----------------------------------------------------------------------------
ALTER TABLE public.meta_campaigns
  ADD COLUMN IF NOT EXISTS ad_account_id text NOT NULL DEFAULT 'act_221697049';
ALTER TABLE public.meta_campaigns
  ALTER COLUMN ad_account_id DROP DEFAULT;

ALTER TABLE public.meta_ads
  ADD COLUMN IF NOT EXISTS ad_account_id text NOT NULL DEFAULT 'act_221697049';
ALTER TABLE public.meta_ads
  ALTER COLUMN ad_account_id DROP DEFAULT;

COMMENT ON COLUMN public.meta_campaigns.ad_account_id IS
  'Conta de anúncios (act_...) de onde esta linha veio. Faz parte da chave: o token é de agência e a conta do tenant pode mudar.';
COMMENT ON COLUMN public.meta_ads.ad_account_id IS
  'Conta de anúncios (act_...) de onde esta linha veio. Faz parte da chave: o token é de agência e a conta do tenant pode mudar.';

-- ----------------------------------------------------------------------------
-- 2. A janela dos insights, como a Meta a devolveu
-- ----------------------------------------------------------------------------
ALTER TABLE public.meta_campaigns
  ADD COLUMN IF NOT EXISTS insights_date_start date,
  ADD COLUMN IF NOT EXISTS insights_date_stop  date;

COMMENT ON COLUMN public.meta_campaigns.insights_date_start IS
  'Início do período que a Meta reportou para spend/impressions/clicks (date_start do insight). NULL = insight não veio, e as três métricas também são NULL.';
COMMENT ON COLUMN public.meta_campaigns.insights_date_stop IS
  'Fim do período que a Meta reportou para spend/impressions/clicks (date_stop do insight). Pedimos date_preset(last_30d), mas o gravado é o que ela devolveu.';

-- ----------------------------------------------------------------------------
-- 3. A chave passa a incluir a conta
-- ----------------------------------------------------------------------------
-- Os nomes dropados são os que o Postgres gerou para as `UNIQUE` inline de
-- 20260824180000:57 e :74 (padrão `<tabela>_<col>_<col>_key`). `IF EXISTS`
-- porque esta migration precisa ser reaplicável.
ALTER TABLE public.meta_campaigns
  DROP CONSTRAINT IF EXISTS meta_campaigns_tenant_id_campaign_id_key;
ALTER TABLE public.meta_ads
  DROP CONSTRAINT IF EXISTS meta_ads_tenant_id_ad_id_key;

-- Nomeadas explicitamente, ao contrário das anteriores: é o que torna o DROP da
-- próxima vez previsível em vez de dependente do gerador de nomes.
-- DO/EXCEPTION porque `ADD CONSTRAINT` não tem `IF NOT EXISTS`.
DO $$
BEGIN
  ALTER TABLE public.meta_campaigns
    ADD CONSTRAINT meta_campaigns_tenant_account_campaign_key
    UNIQUE (tenant_id, ad_account_id, campaign_id);
EXCEPTION WHEN duplicate_table OR duplicate_object THEN
  NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE public.meta_ads
    ADD CONSTRAINT meta_ads_tenant_account_ad_key
    UNIQUE (tenant_id, ad_account_id, ad_id);
EXCEPTION WHEN duplicate_table OR duplicate_object THEN
  NULL;
END $$;

-- A UNIQUE nova começa em tenant_id, então continua servindo de índice para as
-- leituras por tenant — nada a criar. Os REVOKE de TRUNCATE/REFERENCES/TRIGGER
-- (20260824190000) e as policies de SELECT (20260824180000) seguem valendo:
-- coluna nova não muda privilégio nem policy.