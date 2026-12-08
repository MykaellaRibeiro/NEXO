-- ============================================================================
-- B10c — atribuicao de anuncio no deal e campos de qualificacao no contato
-- ============================================================================
-- O QUE ISTO DESTRAVA: hoje o insight de IA so consegue correlacionar agregado
-- ("gastei X no mes, fechei Y no mes"), porque o gasto vive em meta_campaigns /
-- meta_ads (20260824180000) e o resultado vive em deals, e NAO HA COLUNA que
-- ligue um card a um anuncio. Depois desta migration a frase possivel passa a
-- ser "a campanha CP31 gerou 12 leads e 3 fecharam" — um JOIN de
-- deals.ad_campaign_id com meta_campaigns.campaign_id dentro do mesmo tenant.
--
-- POR QUE EM `deals` E NAO EM `contacts`: atribuicao e do EVENTO de conversao,
-- nao da pessoa. A mesma pessoa pode voltar por outra campanha seis meses
-- depois; o contato e um so, os cards sao dois, e cada card tem que carregar o
-- anuncio que o gerou. `contacts.source` (20260826140000:136) continua sendo o
-- canal grosso da pessoa — 'landing_page' — e nao briga com isto.
--
-- Escrito HOJE so por supabase/functions/lead-capture. Nenhuma tela le estas
-- colunas ainda.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- 1. deals: de que anuncio veio este card
-- ----------------------------------------------------------------------------
-- Todas `text` e todas NULL-avel, e isso e requisito de produto, nao preguica:
-- LP sem UTM configurada e o caso comum, nao a excecao. Um lead sem atribuicao
-- tem que entrar no funil igual — o que ele nao tem e resposta na pergunta "de
-- que campanha veio".
--
-- `text` e nao uuid/bigint porque sao IDENTIFICADORES DE TERCEIRO: o Meta manda
-- numero de 15+ digitos como string, o Google manda outra coisa, e uma LP
-- caseira manda o que quiser. Mesma escolha ja feita em meta_ads.ad_id e
-- meta_campaigns.campaign_id (20260824180000:46,66), que sao `text NOT NULL`.
-- Sem FK para meta_campaigns / meta_ads pelo mesmo motivo declarado la
-- (20260824180000:17): o lead chega ANTES da sync do Meta rodar, e uma FK faria
-- o lead ser recusado por causa de ordem de sincronizacao. A ligacao e por
-- valor, conferida na consulta, nao imposta pelo banco.
ALTER TABLE public.deals
  ADD COLUMN IF NOT EXISTS ad_platform        text,
  ADD COLUMN IF NOT EXISTS ad_campaign_id     text,
  ADD COLUMN IF NOT EXISTS ad_campaign_name   text,
  ADD COLUMN IF NOT EXISTS ad_set_id          text,
  ADD COLUMN IF NOT EXISTS ad_id              text,
  ADD COLUMN IF NOT EXISTS ad_form_id         text,
  ADD COLUMN IF NOT EXISTS external_lead_id   text;

COMMENT ON COLUMN public.deals.ad_platform IS
  'Plataforma do anuncio que gerou o card: meta, google, ou o proprio utm_source em minusculas quando nao e nenhuma das duas. Preenchida por lead-capture, que aceita o valor explicito ou o deriva de utm_source. NULL = lead sem atribuicao (LP sem UTM), que e caso normal.';
COMMENT ON COLUMN public.deals.ad_campaign_id IS
  'ID da campanha na plataforma de origem. Casa com meta_campaigns.campaign_id DO MESMO TENANT, por valor — sem FK, porque o lead chega antes da sync do Meta rodar. NULL quando a LP so mandou UTM (nesse caso a campanha aparece so em ad_campaign_name).';
COMMENT ON COLUMN public.deals.ad_campaign_name IS
  'Nome legivel da campanha. Preenchido pelo valor explicito ou, na falta dele, por utm_campaign — que e o unico nome de campanha que uma LP com UTM tem para dar. Nao serve para JOIN: nome muda no gerenciador sem avisar, o duravel e ad_campaign_id.';
COMMENT ON COLUMN public.deals.ad_set_id IS
  'ID do conjunto de anuncios (ad set / grupo de anuncios) na plataforma de origem. Sem tabela espelho local hoje — meta-ads-sync so traz campanhas e anuncios.';
COMMENT ON COLUMN public.deals.ad_id IS
  'ID do anuncio na plataforma de origem. Casa com meta_ads.ad_id do mesmo tenant, por valor e sem FK. E o nivel mais fino de atribuicao: e por aqui que se responde "qual criativo trouxe o lead que fechou".';
COMMENT ON COLUMN public.deals.ad_form_id IS
  'ID do formulario de lead da plataforma (lead form do Meta / lead form extension do Google). Distingue dois formularios do mesmo anuncio.';
COMMENT ON COLUMN public.deals.external_lead_id IS
  'ID do lead NA ORIGEM (leadgen_id do Meta, id da linha na LP). E a chave de idempotencia do endpoint publico: lead-capture consulta por (tenant_id, external_lead_id) ANTES de criar qualquer coisa e, se achar, devolve o deal existente sem inserir nada. NULL = origem que nao manda id proprio, e ai nao ha protecao contra reenvio.';

-- ----------------------------------------------------------------------------
-- 1a. o unico de external_lead_id — POR TENANT, nao global
-- ----------------------------------------------------------------------------
-- ESTA E A DECISAO DO PASSO, e o schema ja tinha respondido duas vezes:
--
--   * meta_campaigns tem `UNIQUE (tenant_id, campaign_id)` e meta_ads tem
--     `UNIQUE (tenant_id, ad_id)` (20260824180000:57,74). Um campaign_id do
--     Meta e globalmente unico no namespace do Meta — e mesmo assim o schema
--     escopou por tenant. Identificador de terceiro neste banco e unico POR
--     TENANT. `external_lead_id` e da mesma classe, entao segue a mesma regra.
--
--   * a licao do phone_number (20260826140000:74-114) diz o custo de errar isso
--     para o outro lado: unico GLOBAL fazia o lead do cliente A IMPEDIR o
--     cadastro no cliente B, e a mensagem dele era descartada. Um unico global
--     em external_lead_id reproduziria o bug inteiro, so que pior: uma LP
--     caseira que manda id sequencial ('1', '2', '3') travaria o segundo
--     cliente da Wolf no primeiro lead dele, com 23505 dentro de um endpoint
--     publico. E o valor sequencial NAO e hipotese remota — e o default de
--     qualquer formulario com id de linha.
--
-- O contraste com lead_capture_codes (:18-24, unico GLOBAL de proposito) e o
-- que fecha o raciocinio: la o codigo chega SOZINHO e e ele que RESOLVE o
-- tenant, entao repeticao seria ambiguidade. Aqui o tenant JA foi resolvido
-- pelo codigo antes de external_lead_id ser lido — ele nunca decide de quem e o
-- lead, so decide se aquele lead ja entrou. Nao precisa ser global, e ser
-- global so faz mal.
--
-- PARCIAL `WHERE NOT NULL` porque a grande maioria dos deals nao tem origem
-- externa (todo card criado a mao, todo lead de WhatsApp). Em indice unico NULL
-- ja e distinto de NULL, entao o parcial nao muda a semantica: muda o tamanho
-- do indice e deixa a intencao escrita.
CREATE UNIQUE INDEX IF NOT EXISTS deals_tenant_external_lead_id_uniq
  ON public.deals (tenant_id, external_lead_id)
  WHERE external_lead_id IS NOT NULL;

COMMENT ON INDEX public.deals_tenant_external_lead_id_uniq IS
  'Garante que o mesmo lead da origem nunca vira dois cards DENTRO DO MESMO TENANT. Escopado por tenant e nao global, seguindo meta_campaigns/meta_ads: id de terceiro so e unico no namespace dele. Global reproduziria o bug do contacts_phone_number_unique — o lead de um cliente travando o cadastro no outro, agora dentro de um endpoint publico.';

-- ----------------------------------------------------------------------------
-- 1b. indice de leitura: "quantos leads e quanto fechou a campanha X"
-- ----------------------------------------------------------------------------
-- CORRECAO DELIBERADA DO PEDIDO, dita por escrito: foi pedido indice em
-- (ad_platform, ad_campaign_id), e aqui ele nasce com `tenant_id` NA FRENTE.
-- O motivo e o invariante do projeto — nenhuma leitura de deals acontece sem
-- filtro por tenant. A consulta real e sempre
--   WHERE tenant_id = $1 AND ad_campaign_id = $2
-- e um indice que comeca em ad_platform nao ajuda a chegar no tenant: o
-- planejador teria que varrer as linhas de TODOS os clientes com aquela
-- campanha para depois descartar. Com tenant_id na primeira posicao o indice
-- serve tanto "todos os deals atribuidos deste cliente" quanto o par completo.
-- Mesmo indice, ordem util.
--
-- Parcial pelo mesmo motivo do de cima: card sem campanha nao entra.
CREATE INDEX IF NOT EXISTS idx_deals_tenant_ad_campaign
  ON public.deals (tenant_id, ad_platform, ad_campaign_id)
  WHERE ad_campaign_id IS NOT NULL;


-- ----------------------------------------------------------------------------
-- 2. contacts: qualificacao vinda do formulario
-- ----------------------------------------------------------------------------
-- Estas SAO da pessoa, nao do evento — por isso em contacts e nao em deals.
-- Porte da empresa nao muda porque o lead voltou por outra campanha.
--
-- SEM CHECK DE VALORES, DE PROPOSITO, e isto e escolha reversivel e nao
-- desleixo: as faixas que a LP manda ainda nao estao definidas ("1-10", "1 a
-- 10 funcionarios", "ate 10"?). Um CHECK agora seria adivinhar o vocabulario do
-- formulario e o efeito de errar e um lead RECUSADO no endpoint publico por
-- causa de um rotulo de select — o dado se perde para proteger uma lista que
-- nem existe ainda. O caminho e o contrario do que contacts.source fez
-- (20260826140000:131, CHECK fechado): la o dominio ja estava decidido.
-- Quando as faixas estabilizarem, migration nova normaliza e fecha.
ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS employee_count_range        text,
  ADD COLUMN IF NOT EXISTS monthly_revenue_range       text,
  ADD COLUMN IF NOT EXISTS marketing_investment_range  text,
  ADD COLUMN IF NOT EXISTS business_type               text;

COMMENT ON COLUMN public.contacts.employee_count_range IS
  'Faixa de numero de funcionarios, TEXTO LIVRE vindo do formulario da landing page — o rotulo do select, como a LP mandou. Sem CHECK ate as faixas estarem padronizadas; nao agregue por este campo sem normalizar antes, "1-10" e "1 a 10" sao a mesma faixa e strings diferentes.';
COMMENT ON COLUMN public.contacts.monthly_revenue_range IS
  'Faixa de faturamento mensal, TEXTO LIVRE vindo do formulario da landing page. Sem CHECK ate padronizarmos — ver employee_count_range. Nao e valor numerico e nao serve para conta.';
COMMENT ON COLUMN public.contacts.marketing_investment_range IS
  'Faixa de investimento mensal em marketing DECLARADA PELO LEAD no formulario. Nao confundir com gasto real medido: esse vem de meta_insights, e a declaracao do lead nao deve ser somada nem comparada com ele. Texto livre, sem CHECK ate padronizarmos.';
COMMENT ON COLUMN public.contacts.business_type IS
  'Tipo/segmento de negocio, TEXTO LIVRE vindo do formulario da landing page. Sem CHECK ate padronizarmos — ver employee_count_range.';