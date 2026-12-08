-- ============================================================================
-- Passo B10b (peça 1) — vínculo Página do Meta → tenant, e log do leadgen
-- ============================================================================
-- O QUE ESTE PASSO RESOLVE: o formulário nativo de Lead Ads (Instagram/Facebook)
-- entrega o lead por webhook, e o webhook diz de qual PÁGINA o lead veio — nunca
-- de qual cliente. Sem uma tabela que ligue `page_id` a tenant, o endpoint não
-- tem como saber em qual funil gravar, e a única saída seria confiar em algo do
-- corpo do POST, que vem da internet. É o mesmo problema que
-- `lead_capture_codes` resolveu para a landing page (20260826140000), com um
-- endereço diferente: lá o código de rastreio, aqui a Página.
--
-- POR QUE `UNIQUE (page_id)` É GLOBAL, E NÃO POR TENANT
-- Esta coluna é o que RESOLVE o tenant. Se a mesma Página existisse em dois
-- tenants, a resolução seria ambígua e o lead cairia no cliente errado — sem
-- erro, sem log, com o card aparecendo no Kanban do vizinho. Uma Página pertence
-- a um cliente; a unicidade global é essa verdade escrita no banco. Mesma
-- decisão e mesmo motivo de `lead_capture_codes_code_uniq`, que é único sobre
-- `lower(code)` sem recortar por tenant (20260826140000:34-35).
--
-- O CHECK de formato existe para o erro aparecer no INSERT do SQL Editor, alto e
-- na hora, em vez de virar linha que nunca casa com nenhum webhook e um cliente
-- que "não recebe lead" sem ninguém saber por quê. `page_id` do Meta é numérico.
--
-- ---------------------------------------------------------------------------
-- O TOKEN DA PÁGINA MORA AQUI, E ISSO DEFINE A REGRA DE PRIVILÉGIO
-- ---------------------------------------------------------------------------
-- `page_access_token` é CREDENCIAL: com ele se lê o lead na Graph e se inscreve
-- a Página. Não é dado de negócio que o cliente consulta — é chave. Por isso
-- esta tabela tem RLS ligada e **NENHUMA policy**, para papel nenhum: não existe
-- leitura por `authenticated`, nem para membro, nem para owner.
--
-- E O REVOKE NÃO É REDUNDANTE — É A LIÇÃO DO meta_campaigns
-- 20260819170000:74-75 tem `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL
-- ON TABLES TO authenticated, service_role`. Toda tabela criada depois daquela
-- migration **nasce com ALL para `authenticated`**. RLS sem policy já devolveria
-- zero linhas, mas o privilégio herdado continuaria lá, esperando o dia em que
-- alguém adicionar uma policy "só de leitura" sem perceber que está destrancando
-- um token. `meta_campaigns`/`meta_ads` (20260824180000:100-108) precisaram
-- exatamente deste par por este motivo. Com o REVOKE, o front que tentar ler
-- toma erro de permissão em vez de resultado vazio — falha ruidosa, que é o que
-- se quer quando o segredo é o assunto.
--
-- QUEM ESCREVE: a Wolf, via SQL Editor (service_role), e a function
-- meta-leadgen-subscribe (peça 3) atualizando `subscribed_at`. Vincular Página a
-- cliente é ato comercial, como em `tenant_ad_accounts` (20260827120000:14-18).
--
-- AVISO QUE VALE REPETIR: `service_role` BYPASSA RLS. A proteção real desta
-- tabela é não existir NENHUM caminho de leitura no front — e o hábito de
-- `select('*')` em `nina_settings` (quatro telas) é precedente de como um token
-- vaza por descuido. Esta tabela nunca deve entrar numa query do `src/`.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.meta_lead_pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  page_id text NOT NULL,
  page_name text,
  page_access_token text NOT NULL,
  -- Desligar sem apagar: Página que sai do ar deixa de resolver tenant, mas o
  -- histórico do log continua apontando para uma linha que existe.
  is_active boolean NOT NULL DEFAULT true,
  -- Preenchida pela peça 3 quando a inscrição em `subscribed_apps` dá certo.
  -- NULL = Página vinculada mas ainda NÃO inscrita: ela não vai receber webhook,
  -- e essa é a diferença que o diagnóstico precisa ver sem chamar a Meta.
  subscribed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (page_id),
  CONSTRAINT meta_lead_pages_page_id_format CHECK (page_id ~ '^[0-9]+$')
);

-- A UNIQUE de `page_id` já é o índice do caminho quente (webhook resolvendo
-- tenant). Este outro serve à pergunta inversa — "quais Páginas são deste
-- cliente?" — que a peça 3 e o suporte fazem.
CREATE INDEX IF NOT EXISTS idx_meta_lead_pages_tenant_id
  ON public.meta_lead_pages (tenant_id);

ALTER TABLE public.meta_lead_pages ENABLE ROW LEVEL SECURITY;

-- Nenhum GRANT para `authenticated`, de propósito: ver o cabeçalho.
REVOKE ALL ON public.meta_lead_pages FROM authenticated;
GRANT ALL ON public.meta_lead_pages TO service_role;

COMMENT ON TABLE public.meta_lead_pages IS
  'Vínculo Página do Meta -> tenant para Lead Ads (B10b), com o token da Página. GUARDA CREDENCIAL: RLS ligada, NENHUMA policy, e REVOKE ALL de authenticated — nunca inclua esta tabela em query do front. Escrita só pela Wolf via SQL Editor e pela meta-leadgen-subscribe (service_role).';
COMMENT ON COLUMN public.meta_lead_pages.page_id IS
  'Id numérico da Página no Meta. UNIQUE GLOBAL, não por tenant: é esta coluna que resolve de qual cliente é o lead, e a mesma Página em dois tenants faria o lead cair no funil errado sem erro nenhum.';
COMMENT ON COLUMN public.meta_lead_pages.page_access_token IS
  'Token de acesso da Página, usado para ler o lead na Graph (/{leadgen_id}) e para inscrever a Página em subscribed_apps. CREDENCIAL — nunca exposta a authenticated. Token de Página vencido/revogado se manifesta como falha na leitura do lead, registrada no log com outcome page_token_invalid.';
COMMENT ON COLUMN public.meta_lead_pages.subscribed_at IS
  'Instante em que a meta-leadgen-subscribe confirmou a inscrição em subscribed_apps. NULL = vinculada e NÃO inscrita, ou seja, não recebe webhook.';

-- ----------------------------------------------------------------------------
-- Log do webhook — MESMA FORMA de zapi_webhook_log, outcome mais largo
-- ----------------------------------------------------------------------------
-- O precedente é `zapi_webhook_log` (20260727155000): `instance_id, outcome,
-- detail, payload, received_at`, lida só para diagnóstico. Aqui o endereço é
-- `page_id` em vez de `instance_id`, e `leadgen_id`/`form_id` entram porque são
-- o que se procura quando um lead específico não apareceu no funil.
--
-- O `outcome` cobre TODOS os desfechos, não só o órfão. O motivo é o mesmo que
-- fez o log da Z-API ser útil: a pergunta do suporte quase nunca é "houve
-- órfão?", é "o que aconteceu com ESTE lead?", e para responder isso o log
-- precisa registrar também o que deu certo. Vocabulário previsto:
--   received            chegou e passou pela assinatura
--   processed           lead lido na Graph e gravado (contato/card)
--   duplicate           external_lead_id já conhecido — nada criado, e isso é
--                       resposta certa, não falha (a Meta reentrega com retry)
--   orphan_page         page_id não está em meta_lead_pages, ou está inativo
--   invalid_signature   x-hub-signature-256 ausente ou não confere
--   no_phone            o formulário não trouxe telefone — decisão de 28/08:
--                       NÃO cria contato e para aqui. A identidade do contato é
--                       (tenant_id, phone_number) e `contacts.phone_number` é
--                       NOT NULL; a Nina responde por WhatsApp, então contato
--                       sem telefone quebraria o modelo. A Wolf evita na origem:
--                       todo formulário de cliente pede telefone.
--   lead_fetch_failed   a Graph não devolveu o lead (erro que não é de token)
--   page_token_invalid  token da Página vencido/revogado na hora de ler o lead
--
-- SEM CHECK nesta coluna, e é escolha: `zapi_webhook_log.outcome` também não
-- tem, e a peça 2 vai medir a realidade do payload da Meta. Fechar o vocabulário
-- antes de medir é o mesmo erro que as faixas de qualificação evitaram
-- (20260826160000:126-132). Se fechar depois, é CHECK numa migration própria.
--
-- SOBRE O `payload`: o webhook de leadgen traz `page_id`, `form_id`,
-- `leadgen_id` e `created_time` — e NÃO traz os dados do lead. O nome, telefone
-- e e-mail só chegam na leitura da Graph, que NÃO é gravada aqui. Guardar este
-- payload inteiro é diagnóstico sem PII, ao contrário do log da Z-API, que
-- carrega a mensagem do lead.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.meta_leadgen_webhook_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id text,
  leadgen_id text,
  form_id text,
  outcome text,
  detail text,
  payload jsonb,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- Sem `tenant_id`: a linha órfã e a de assinatura inválida existem JUSTAMENTE
-- porque não houve tenant resolvido, e uma coluna que fica NULL nos dois casos
-- que mais importam não é eixo de nada. Quem tem o tenant é `meta_lead_pages`,
-- alcançável por `page_id` quando existe.

-- A pergunta do diagnóstico é sempre "o que chegou por esta Página, do mais
-- recente para o mais antigo". `zapi_webhook_log` não tem índice nenhum e a
-- consulta dele varre a tabela; aqui um índice já nasce, porque o log de leadgen
-- é o único lugar onde um lead perdido pode ser encontrado.
CREATE INDEX IF NOT EXISTS idx_meta_leadgen_log_page_received
  ON public.meta_leadgen_webhook_log (page_id, received_at DESC);

ALTER TABLE public.meta_leadgen_webhook_log ENABLE ROW LEVEL SECURITY;

-- Mesmo tratamento da tabela de cima: nenhuma leitura por authenticated. Aqui o
-- motivo não é token — é que a linha não tem tenant e, sem eixo de tenant, uma
-- policy de leitura entregaria a um cliente o `page_id` e o volume de lead do
-- outro. Diagnóstico é da Wolf, com service_role.
REVOKE ALL ON public.meta_leadgen_webhook_log FROM authenticated;
GRANT ALL ON public.meta_leadgen_webhook_log TO service_role;

COMMENT ON TABLE public.meta_leadgen_webhook_log IS
  'Log de TODO evento recebido pela meta-leadgen-webhook (B10b), no formato de zapi_webhook_log. Registra desfecho bom e ruim — inclusive orphan_page, invalid_signature e no_phone — porque a pergunta do suporte é "o que aconteceu com este lead". Sem tenant_id de propósito: os casos que mais importam são justamente os sem tenant resolvido. O payload do webhook NÃO contém dados do lead (só ids), então este log não guarda PII.';
COMMENT ON COLUMN public.meta_leadgen_webhook_log.outcome IS
  'received | processed | duplicate | orphan_page | invalid_signature | no_phone | lead_fetch_failed | page_token_invalid. Sem CHECK até a peça 2 medir o payload real da Meta — fechar o vocabulário antes de medir é adivinhar.';