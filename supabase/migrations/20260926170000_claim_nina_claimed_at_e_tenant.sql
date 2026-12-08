-- ============================================================================
-- B1.8 itens 4 + contencao — a lease do claim passa a olhar `claimed_at`, e o
-- claim aceita um tenant.
--
-- 1) QUARENTENA. A lease de 20260926130000 retomava QUALQUER `processing` com
--    `updated_at` velho — inclusive linha presa de antes da lease existir, que
--    nunca passou pelo marcador `retomado_por_lease` e pode ja ter resposta na
--    send_queue. Os `processing` que existem agora viram
--    `failed 'quarentena_pre_lease'` (medido em 26/09/2026: zero linhas).
--
-- 2) `claimed_at`, gravado SO pelo claim. A lease usa ele no lugar de
--    `updated_at`: item que o claim nunca pegou (claimed_at nulo) nao e
--    retomado, nunca. `updated_at` muda por qualquer UPDATE e por trigger; ele
--    nao diz "quando este item foi reclamado".
--
-- 3) `p_tenant_id uuid DEFAULT NULL`. NULL = comportamento de antes (todos os
--    tenants). Com valor, o claim so ve linhas daquele tenant — e a contencao
--    da bancada local (QA_ONLY_TENANT_ID no nina-orchestrator): um orquestrador
--    rodando na maquina de alguem nao pega item de cliente real.
--    DROP + CREATE porque a assinatura muda; o unico chamador e o
--    nina-orchestrator (`.rpc(..., { p_limit })`), que resolve na nova pelos
--    defaults. As ACL voltam iguais as de antes: EXECUTE so para service_role.
--
-- Corpo de partida: `pg_get_functiondef` vivo em 26/09/2026 (= 20260926130000).
-- ============================================================================

ALTER TABLE public.nina_processing_queue
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz;

COMMENT ON COLUMN public.nina_processing_queue.claimed_at IS
  'Quando claim_nina_processing_batch pegou o item pela ultima vez. A lease de 10 min conta a partir daqui; nulo = nunca reclamado depois de 20260926170000.';

UPDATE public.nina_processing_queue
SET status = 'failed', processed_at = now(), error_message = 'quarentena_pre_lease'
WHERE status = 'processing';

DROP FUNCTION public.claim_nina_processing_batch(integer);

CREATE FUNCTION public.claim_nina_processing_batch(p_limit integer DEFAULT 50, p_tenant_id uuid DEFAULT NULL)
RETURNS SETOF nina_processing_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    -- Lease vencida no limite de tentativas: fecha, nao volta.
    UPDATE public.nina_processing_queue n
    SET status = 'failed', processed_at = now(), error_message = 'lease_expirada'
    WHERE n.id IN (
        SELECT id
        FROM public.nina_processing_queue
        WHERE status = 'processing'
          AND claimed_at < now() - interval '10 minutes'
          AND retry_count + 1 >= 3
          AND (p_tenant_id IS NULL OR tenant_id = p_tenant_id)
        FOR UPDATE SKIP LOCKED
    );

    RETURN QUERY
    WITH cte AS (
        SELECT id
        FROM public.nina_processing_queue
        WHERE ((status = 'pending'
                AND (scheduled_for IS NULL OR scheduled_for <= now()))
            OR (status = 'processing'
                AND claimed_at < now() - interval '10 minutes'))
          AND (p_tenant_id IS NULL OR tenant_id = p_tenant_id)
        ORDER BY priority DESC, scheduled_for ASC NULLS FIRST, created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT p_limit
    )
    UPDATE public.nina_processing_queue n
    SET status = 'processing',
        updated_at = now(),
        claimed_at = now(),
        retry_count = CASE WHEN n.status = 'processing' THEN n.retry_count + 1 ELSE n.retry_count END,
        error_message = CASE WHEN n.status = 'processing' THEN 'retomado_por_lease' ELSE n.error_message END
    WHERE n.id IN (SELECT id FROM cte)
    RETURNING n.*;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_nina_processing_batch(integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_nina_processing_batch(integer, uuid) TO service_role;
