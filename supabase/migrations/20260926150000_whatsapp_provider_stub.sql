-- ============================================================================
-- B1.8 item 2 — whatsapp_provider ganha o valor 'stub'.
--
-- Sozinho neste arquivo: valor novo de enum nao pode ser USADO na mesma
-- transacao do ADD VALUE. Quem usa e 20260926160000 (configuracao do QA).
--
-- 'stub' nao envia nada: `providerFromSettings` (_shared/whatsapp-provider.ts)
-- so o aceita para tenant com `tenants.is_qa = true` e devolve id 'stub-<uuid>'.
-- `update_tenant_connection` (20260923060000:406) continua recusando o valor —
-- o cliente nao escolhe 'stub' pela tela.
-- ============================================================================

ALTER TYPE public.whatsapp_provider ADD VALUE IF NOT EXISTS 'stub';
