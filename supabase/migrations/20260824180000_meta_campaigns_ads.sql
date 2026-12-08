-- ============================================================================
-- Passo B4 — a sync da Meta passa a GRAVAR: conta configurada + duas tabelas
-- ============================================================================
-- O formato veio da MEDIÇÃO do passo B1 (meta-ads-sync em modo sonda), não de
-- suposição. As decisões que este schema carrega:
--
--   * O token é de AGÊNCIA: enxerga 25+ contas de terceiros. Por isso o tenant
--     aponta para UMA conta (`meta_ad_account_id`) e a function só toca essa —
--     dado de conta alheia não pode entrar nem no banco nem no log.
--   * `daily_budget` veio ausente em 25/25 campanhas medidas: quando o orçamento
--     está no ad set, a Meta OMITE a chave (não manda null). Coluna nullable, e o
--     código trata chave ausente.
--   * `created_time` vem com offset tipo `-0700`; timestamptz normaliza.
--   * `thumbnail_url` é URL assinada de *.fbcdn.net que EXPIRA (parâmetro `oe=`).
--     Guardamos como veio porque fidelidade é o contrato desta fase; quem for
--     exibir precisa saber que ela apodrece — o que persiste é `creative_id`.
--   * `meta_ads.campaign_id` é text SEM FK para meta_campaigns: a ordem de
--     gravação não pode quebrar inserção, e anúncio pode chegar antes (ou sem) a
--     campanha correspondente.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- a) A conta de anúncios do tenant
-- ----------------------------------------------------------------------------
ALTER TABLE public.nina_settings
  ADD COLUMN IF NOT EXISTS meta_ad_account_id text;

COMMENT ON COLUMN public.nina_settings.meta_ad_account_id IS
  'Id da conta de anúncios da Meta (formato act_...) deste tenant, preenchido via SQL Editor.';

-- Fora da view `nina_settings_public`, como meta_access_token. A mesma ressalva
-- medida em 20260824150000 vale aqui: o front lê a tabela crua com select('*')
-- em quatro lugares, então "fora da view" não esconde do owner — esconde do
-- membro comum. O id de conta não é segredo do calibre do token, mas não há
-- razão para expor antes de existir tela.

-- ----------------------------------------------------------------------------
-- b) Campanhas
-- ----------------------------------------------------------------------------
-- Sem coluna `user_id`, de propósito: é o vestígio do modelo anterior de dono
-- (11 tabelas o carregam, linha 25 da lista "fora do escopo") e tabela nova não
-- herda vestígio. O eixo é tenant_id, só.
CREATE TABLE IF NOT EXISTS public.meta_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  campaign_id text NOT NULL,
  name text,
  status text,
  effective_status text,
  objective text,
  created_time timestamptz,
  daily_budget bigint,
  spend numeric,
  impressions bigint,
  clicks bigint,
  synced_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, campaign_id)
);

-- ----------------------------------------------------------------------------
-- c) Anúncios
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.meta_ads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  ad_id text NOT NULL,
  name text,
  status text,
  effective_status text,
  campaign_id text,
  creative_id text,
  thumbnail_url text,
  synced_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, ad_id)
);

-- A UNIQUE composta começando em tenant_id já serve de índice para as leituras
-- por tenant — não há índice extra a criar.

-- ----------------------------------------------------------------------------
-- d) RLS + privilégios
-- ----------------------------------------------------------------------------
-- Policy SÓ de SELECT, no padrão de 33 policies da cadeia (is_tenant_member).
-- NENHUMA policy de INSERT/UPDATE/DELETE para usuário: quem escreve é a
-- meta-ads-sync com service_role, que bypassa RLS — a tranca daquele caminho é
-- o requireServiceRole no código, e está dito lá.
ALTER TABLE public.meta_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_ads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members read tenant meta_campaigns" ON public.meta_campaigns;
CREATE POLICY "Members read tenant meta_campaigns" ON public.meta_campaigns
  FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS "Members read tenant meta_ads" ON public.meta_ads;
CREATE POLICY "Members read tenant meta_ads" ON public.meta_ads
  FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));

-- GRANT: 20260819170000 tem ALTER DEFAULT PRIVILEGES que dá ALL a authenticated
-- e service_role em TODA tabela nova — então estas duas já nascem com ALL, sem
-- escrever nada. O par abaixo torna o estado intencional em vez de herdado:
-- authenticated fica com SELECT (o REVOKE tira as escritas que o default deu,
-- já negadas pela ausência de policy — camada dupla, não redundância inútil) e
-- service_role fica com ALL, explícito como nas tabelas de 20260715032122.
GRANT SELECT ON public.meta_campaigns, public.meta_ads TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.meta_campaigns, public.meta_ads FROM authenticated;
GRANT ALL ON public.meta_campaigns, public.meta_ads TO service_role;

COMMENT ON TABLE public.meta_campaigns IS
  'Campanhas da conta Meta do tenant, escritas só pela Edge Function meta-ads-sync (service_role). Upsert por (tenant_id, campaign_id); nada é deletado na sync — remoção é decisão futura.';
COMMENT ON TABLE public.meta_ads IS
  'Anúncios da conta Meta do tenant, escritos só pela Edge Function meta-ads-sync (service_role). Upsert por (tenant_id, ad_id). thumbnail_url expira (URL assinada do CDN); o durável é creative_id.';