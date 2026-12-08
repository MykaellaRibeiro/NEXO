-- ============================================================================
-- B1.8 item 2 — o tenant de QA id-02 passa a usar o provedor 'stub'.
--
-- A entrada simulada chega pelo MESMO `evolution-webhook` do provedor real, com
-- a autenticacao normal (`x-nexo-secret` = `evolution_webhook_secret` do
-- tenant, resolvido por `evolution_instance_name`). Por isso o QA precisa dos
-- dois campos. O segredo e gerado AQUI, no banco: o valor nao esta neste
-- arquivo nem em nenhum outro versionado. So e gerado se ainda nao houver.
--
-- A condicao `is_qa = true` no WHERE amarra a troca ao flag de 20260926140000:
-- em producao (sem o tenant de QA) o UPDATE casa zero linhas.
-- O guard `nina_settings_guard_client_update` sai cedo com auth.uid() nulo,
-- entao a migration grava o provedor mesmo com a linha ja configurada.
-- ============================================================================

UPDATE public.nina_settings ns
SET whatsapp_provider = 'stub',
    evolution_instance_name = 'nexo-qa-stub',
    evolution_webhook_secret = COALESCE(
      NULLIF(ns.evolution_webhook_secret, ''),
      replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
    )
FROM public.tenants t
WHERE t.id = ns.tenant_id
  AND t.id = '00000000-0000-4000-8000-000000000002'
  AND t.is_qa = true;
