-- ============================================================================
-- B1.8 item 1 — tenant de QA marcado no banco.
--
-- `tenants.is_qa` diz quem pode usar o provedor 'stub' (whatsapp-provider.ts) e
-- onde a bancada de QA (scripts/qa/) aceita rodar. So o tenant "Nexo QA"
-- id-02 nasce true; em producao a linha nao existe e o UPDATE casa zero.
--
-- QUEM PODE MUDAR A COLUNA: ninguem pelo cliente. Medido em 26/09/2026:
-- `authenticated` tinha UPDATE e INSERT na TABELA inteira, e grant de tabela
-- cobre toda coluna — um REVOKE so da coluna nao tiraria nada. Por isso o REVOKE
-- e da tabela e o GRANT volta coluna a coluna, com as 7 que existiam:
-- id, name, slug, plan, created_by, created_at, updated_at.
-- O INSERT recebe o mesmo tratamento: sem ele, um owner criaria uma empresa
-- nova ja com is_qa = true.
--
-- Quem grava em tenants hoje nao perde nada: o front nao escreve na tabela
-- (so chama `create_tenant`), e `create_tenant`/`handle_new_user` sao SECURITY
-- DEFINER. As policies nao mudam.
--
-- ATENCAO: coluna NOVA em tenants nasce sem UPDATE/INSERT para authenticated.
-- Se o cliente precisar grava-la, o GRANT dela entra na mesma migration.
-- ============================================================================

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS is_qa boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.tenants.is_qa IS
  'Tenant de QA: unico que aceita whatsapp_provider = stub e onde scripts/qa rodam. So service_role grava.';

UPDATE public.tenants SET is_qa = true
WHERE id = '00000000-0000-4000-8000-000000000002';

REVOKE UPDATE, INSERT ON public.tenants FROM authenticated;
GRANT UPDATE (id, name, slug, plan, created_by, created_at, updated_at) ON public.tenants TO authenticated;
GRANT INSERT (id, name, slug, plan, created_by, created_at, updated_at) ON public.tenants TO authenticated;
