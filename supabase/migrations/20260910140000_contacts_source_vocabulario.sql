-- ============================================================================
-- contacts.source ganha 'whatsapp' — e as linhas antigas ganham origem
-- ============================================================================
-- ADITIVA, no molde de 20260826140000:122-137, que foi quem acrescentou
-- 'landing_page'. Nada e removido: os seis valores atuais continuam validos.
--
-- POR QUE 'whatsapp' PRECISA EXISTIR: os tres webhooks de entrada criam
-- contato e ate hoje nao gravavam origem nenhuma — evolution-webhook:256,
-- zapi-webhook:359, whatsapp-webhook:259. Sao o caminho por onde entra a
-- maioria dos leads, e sao a razao de 31 das 41 linhas estarem com `source`
-- NULL. O card do Pipeline e o "leads por canal" do Relatorios nao tem o que
-- mostrar enquanto o canal mais usado nao tiver valor.
--
-- UM VALOR SO PARA AS TRES PONTAS, de proposito. Evolution, Z-API e Cloud API
-- sao PROVEDOR, nao canal: sao a infraestrutura que o cliente contratou para
-- falar WhatsApp, e ja estao em `nina_settings.whatsapp_provider`. O lead veio
-- do WhatsApp nos tres casos. Gravar 'evolution' aqui faria o relatorio de
-- canal responder uma pergunta de infraestrutura.
--
-- O QUE NAO ENTROU, E POR QUE:
--
--   manual     contato criado a mao (CreateDealModal.tsx:200) fica com NULL.
--              Nao entra porque (a) nao tem produtor — aquela tela nao grava
--              `source` e nao e tocada aqui — e (b) "manual" e METODO DE
--              CRIACAO, nao canal: misturado com 'instagram' e 'whatsapp' na
--              mesma coluna, ele estraga a soma de "leads por canal". Quem
--              cria a mao e sabe o canal escolhe um dos seis; quem nao sabe
--              deixa NULL, que e a resposta honesta.
--   meta_ads   nao existe function de leadgen da Meta. As tres que existem
--              (meta-ads-sync, meta-insights, meta-list-adaccounts) leem
--              metrica e nao criam contato. O `_shared/gravar-lead.ts` foi
--              escrito para essa function futura, mas o unico importador dele
--              e o `lead-capture`.
--   google_ads Google Ads NAO EXISTE no produto: zero referencia em `src/` e
--              em `supabase/`. O cliente citou no PDF; o software nao tem.
--              (`google` na lista e canal generico, herdado de
--              20260825160000:40 — nao e Google Ads.)
--
-- Os dois entram por migration quando a integracao existir, que e exatamente o
-- que o COMMENT de 20260826140000:137 pede: origem nova e decisao.
-- ============================================================================
-- O QUE ESTA MIGRATION NAO GARANTE
-- ============================================================================
-- `source` CONTINUA NULLABLE. `SET NOT NULL` quebraria a criacao manual, que
-- insere contato sem `source` (CreateDealModal.tsx:200), e as duas ferramentas
-- de teste que tambem criam contato (simulate-audio-webhook:126,
-- test-whatsapp-message:147).
--
-- Depois desta migration, "todo contato novo nasce com origem" vale para os
-- TRES CAMINHOS DE ENTRADA — nao para toda linha da tabela. O dia em que a
-- tela gravar um canal e o dia em que `SET NOT NULL` vira possivel, e ai e ele
-- que passa a ser a garantia, em vez desta observacao.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. contacts.source ganha 'whatsapp'
-- ----------------------------------------------------------------------------
-- VEM ANTES DO BACKFILL, e a ordem nao e estetica: o CHECK vigente
-- (20260826140000:134) continua em vigor ate ser trocado, e ele nao aceita
-- 'whatsapp'. Um UPDATE para 'whatsapp' antes desta troca e recusado com 23514
-- e aborta a migration inteira — foi exatamente o que aconteceu na primeira
-- tentativa deste passo.
--
-- `DROP` + `ADD` porque `ADD CONSTRAINT` nao aceita `IF NOT EXISTS` e nao ha
-- ALTER de CHECK: a forma e a mesma de 20260826140000:131-134, inclusive o
-- `DROP ... IF EXISTS`, que deixa a cadeia repetivel sem abortar com 42710.
--
-- `OR source IS NULL` continua explicito, como nas duas migrations anteriores:
-- em CHECK, `NULL IN (...)` avalia UNKNOWN e UNKNOWN nao viola constraint,
-- entao NULL passaria mesmo sem essa metade. Fica escrito porque NULL aqui e
-- valor legitimo — origem desconhecida — e nao esquecimento.
ALTER TABLE public.contacts DROP CONSTRAINT IF EXISTS contacts_source_check;
ALTER TABLE public.contacts
  ADD CONSTRAINT contacts_source_check
  CHECK (source IN ('instagram', 'facebook', 'google', 'indicacao', 'csv', 'landing_page', 'whatsapp') OR source IS NULL);

-- ----------------------------------------------------------------------------
-- 2. BACKFILL — depois do CHECK novo, e condicionado a evidencia
-- ----------------------------------------------------------------------------
-- MEDIDO em 10/09/2026 na construcao: 31 linhas com `source IS NULL`, e as 31
-- tem conversa. Nenhuma sem. Contato com conversa entrou por um webhook de
-- WhatsApp — a criacao manual nao cria conversa, e a LP grava 'landing_page'
-- desde 20260826140000.
--
-- O `EXISTS` nao e decoracao: sem ele isto seria "todo nulo virou whatsapp",
-- que e chute. Com ele, uma linha sem conversa — que hoje nao existe aqui, mas
-- pode existir em outro ambiente onde esta cadeia rodar — fica NULL de
-- proposito, e "nao sei" continua sendo resposta possivel do banco.
UPDATE public.contacts c
   SET source = 'whatsapp'
 WHERE c.source IS NULL
   AND EXISTS (SELECT 1 FROM public.conversations cv WHERE cv.contact_id = c.id);

COMMENT ON COLUMN public.contacts.source IS
  'Canal de origem do lead, restrito por contacts_source_check a: instagram, facebook, google, indicacao, csv, landing_page, whatsapp. NULL = origem desconhecida. Valores sem acento de proposito — sao dominio, nao texto de tela. Ampliar a lista exige nova migration, e isso e intencional: origem nova e decisao, nao digitacao livre. Caminhos que preenchem hoje: supabase/functions/lead-capture (landing_page) e os tres webhooks de entrada — evolution-webhook, zapi-webhook, whatsapp-webhook (whatsapp, um valor so para as tres pontas: provedor e nina_settings.whatsapp_provider, nao canal). Os cinco primeiros valores sao escolha a mao no formulario de contato. Contato criado pela tela (CreateDealModal) nasce NULL. NAO existe meta_ads nem google_ads: nao ha caminho que os produza — nao ha function de leadgen da Meta, e Google Ads nao existe no produto.';
