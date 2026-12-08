-- ============================================================================
-- B10a — captura de lead da landing page: codigo de rastreio, telefone por
-- tenant, e 'landing_page' como origem
-- ============================================================================
-- Tres mudancas, no mesmo arquivo porque a segunda e PRE-REQUISITO da primeira:
-- sem ela, o primeiro lead de LP cujo telefone ja exista em outro cliente
-- morre num 23505 que o endpoint nao tem como resolver.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- 1. lead_capture_codes — o codigo resolve QUAL cliente e dono do lead
-- ----------------------------------------------------------------------------
-- `code` e TEXTO LIVRE de proposito: o formato final nao esta decidido (pode ser
-- WOLF-CP32, um UUID, um slug), e CHECK de formato aqui seria adivinhar. Quem
-- garante que o codigo e valido nao e o tipo: e a linha existir e estar ativa.
--
-- O UNICO E CASE-INSENSITIVE E GLOBAL, NAO POR TENANT — e isso e a regra, nao
-- descuido. O codigo chega SOZINHO no corpo do POST e e a unica coisa que diz de
-- quem e o lead; se dois tenants pudessem ter 'WOLF-CP32', a resolucao seria
-- ambigua e o lead cairia no cliente errado. `lower(code)` porque o codigo vai
-- ser copiado e colado em HTML de formulario, onde a caixa muda sem aviso.
--
-- Um tenant tem VARIAS LPs: a unicidade e do codigo, nao do tenant.
CREATE TABLE IF NOT EXISTS public.lead_capture_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  lp_name text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS lead_capture_codes_code_uniq
  ON public.lead_capture_codes (lower(code));
CREATE INDEX IF NOT EXISTS idx_lead_capture_codes_tenant_id
  ON public.lead_capture_codes (tenant_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.lead_capture_codes TO authenticated;
GRANT ALL ON public.lead_capture_codes TO service_role;

-- O ALTER DEFAULT PRIVILEGES de 20260819170000 da ALL a `authenticated` em toda
-- tabela nova, e o GRANT explicito acima nao desfaz o que ja veio. Sobra
-- TRUNCATE, REFERENCES e TRIGGER — e TRUNCATE NAO passa por RLS: quem tem o
-- privilegio esvazia a tabela de todos os tenants sem policy no caminho. Mesma
-- revogacao por classe de 20260824190000:54.
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.lead_capture_codes FROM authenticated;

ALTER TABLE public.lead_capture_codes ENABLE ROW LEVEL SECURITY;

-- UMA policy, `FOR ALL`, owner/admin — cadastrar codigo de rastreio e
-- configuracao, mesma classe de configurar o funil. Sem policy de leitura para
-- membro comum: `agent` nao precisa ver o codigo, e o codigo e o que autoriza a
-- criar lead naquele tenant. `has_tenant_role` e a mesma funcao das policies de
-- convite (20260715032122:138-140) e de pipeline_stages (:233-235) — nenhum
-- helper novo.
--
-- O ENDPOINT PUBLICO NAO DEPENDE DESTA POLICY: ele roda com service_role, que
-- bypassa RLS (nao existe usuario logado numa LP). A tranca dele e outra — o
-- codigo tem de existir e estar ativo, e o `tenant_id` usado em todo insert e o
-- que a linha do codigo devolveu, nunca um valor vindo do corpo.
DROP POLICY IF EXISTS "Owners admins manage tenant lead_capture_codes" ON public.lead_capture_codes;
CREATE POLICY "Owners admins manage tenant lead_capture_codes" ON public.lead_capture_codes FOR ALL TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]));

COMMENT ON TABLE public.lead_capture_codes IS
  'Codigo de rastreio de landing page -> tenant dono do lead. `code` e texto livre (formato nao decidido) com unico case-insensitive GLOBAL: o codigo chega sozinho no POST publico e e a unica coisa que resolve o tenant, entao repeticao entre clientes seria ambiguidade. Consumido por supabase/functions/lead-capture.';


-- ----------------------------------------------------------------------------
-- 2. contacts: telefone unico POR TENANT, nao global
-- ----------------------------------------------------------------------------
-- O QUE ERA: `contacts_phone_number_unique UNIQUE (phone_number)`
-- (20251126124558:87) — a ultima coluna do banco que tratava telefone como
-- identidade GLOBAL da plataforma. Consequencia real, ja escrita nos dois
-- webhooks: se o telefone de um lead ja existisse no cliente A, o cliente B nao
-- conseguia cadastra-lo, e a mensagem dele era DESCARTADA
-- (zapi-webhook:379-386, whatsapp-webhook:259-266). Com um cliente isso nunca
-- aparecia. Com dois, aparece como "o lead mandou mensagem e nao entrou".
--
-- O B10a e o que forca a decisao: na LP quem dispara e um estranho na internet,
-- perder o lead e o produto falhando, e a diferenca de resposta entre "criei" e
-- "nao criei" viraria oraculo de "este telefone ja existe na plataforma".
--
-- POR QUE O PUSH NAO PODE FALHAR: a constraint global de hoje garante que nao
-- existe telefone repetido em NENHUM par de linhas, entao (tenant_id,
-- phone_number) e trivialmente unico. Confira se quiser:
--   SELECT tenant_id, phone_number, count(*) FROM public.contacts
--    GROUP BY 1,2 HAVING count(*) > 1;   -- esperado: 0 linhas
--
-- CONFERIDO ANTES DE TROCAR, porque cada um destes quebraria em silencio:
--   - nenhum `upsert`/`ON CONFLICT` usa `phone_number` como arbitro (seria
--     42P10 no primeiro insert depois do drop);
--   - nenhuma FK aponta para `contacts(phone_number)` (indice unico serve de
--     alvo de FK; dropar levaria a constraint dependente junto);
--   - TODA busca de contato por telefone no repo ja e escopada por tenant
--     (zapi-webhook:332, whatsapp-webhook:218, test-whatsapp-message:138,
--     simulate-audio-webhook:145), entao nenhum `maybeSingle()` passa a receber
--     duas linhas agora que o mesmo numero pode existir em dois clientes;
--   - `contacts.email` NAO e unique, entao a LP nao troca uma colisao por outra.
--
-- EFEITO QUE FICA REGISTRADO, e nao e bug: linhas com `tenant_id IS NULL` (o
-- backfill de 20260715032122:170 so preencheu as que tinham `user_id` de owner)
-- ficam FORA da unicidade — em indice unico, NULL e distinto de NULL. Tornar
-- `tenant_id` NOT NULL em contacts e decisao propria, nao efeito colateral
-- desta. `idx_contacts_phone_number` (20251126124558:90) fica: as buscas agora
-- sao por (phone, tenant) e a constraint nova as cobre melhor, mas remover
-- indice e outro passo.
--
-- E o efeito de PRODUTO, dito por escrito: a mesma pessoa passa a poder ser lead
-- de dois clientes da Wolf, como DUAS linhas independentes. Nao ha unificacao de
-- pessoa entre tenants, e nao deve haver — o dado de um cliente nao atravessa
-- para o outro.
ALTER TABLE public.contacts DROP CONSTRAINT IF EXISTS contacts_phone_number_unique;
ALTER TABLE public.contacts ADD CONSTRAINT contacts_tenant_phone_number_unique UNIQUE (tenant_id, phone_number);

COMMENT ON CONSTRAINT contacts_tenant_phone_number_unique ON public.contacts IS
  'Telefone unico POR TENANT. Substituiu contacts_phone_number_unique, que era global e fazia o cliente B nao conseguir cadastrar um lead que ja existia no cliente A — descartando a mensagem dele nos dois webhooks. 23505 aqui passou a significar SO corrida dentro do mesmo tenant.';


-- ----------------------------------------------------------------------------
-- 3. contacts.source ganha 'landing_page'
-- ----------------------------------------------------------------------------
-- A lista de 20260825160000:40 nao tinha valor para lead de formulario de LP, e
-- o COMMENT daquela coluna diz que ampliar exige migration nova de proposito —
-- "origem nova e decisao, nao digitacao livre". Esta e a decisao.
-- Sem acento e com underscore, como os cinco vizinhos: e dominio, nao texto de
-- tela. `deals.source` NAO foi criada — a origem e do contato, e o deal do lead
-- de LP nasce do trigger `auto_create_deal_on_contact`, que nao copia campo.
ALTER TABLE public.contacts DROP CONSTRAINT IF EXISTS contacts_source_check;
ALTER TABLE public.contacts
  ADD CONSTRAINT contacts_source_check
  CHECK (source IN ('instagram', 'facebook', 'google', 'indicacao', 'csv', 'landing_page') OR source IS NULL);

COMMENT ON COLUMN public.contacts.source IS
  'Canal de origem do lead, restrito por contacts_source_check a: instagram, facebook, google, indicacao, csv, landing_page. NULL = origem desconhecida. Valores sem acento de proposito — sao dominio, nao texto de tela. Ampliar a lista exige nova migration, e isso e intencional: origem nova e decisao, nao digitacao livre. Hoje o unico caminho que preenche este campo e supabase/functions/lead-capture (landing_page).';
