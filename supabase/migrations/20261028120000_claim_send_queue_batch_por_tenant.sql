-- ============================================================================
-- claim_send_queue_batch(p_limit, p_tenant_id): filtro opcional de tenant
-- ============================================================================
-- Mesmo molde de claim_nina_processing_batch(p_limit, p_tenant_id): NULL =
-- todos os tenants (comportamento de hoje); com valor, so a fila daquele tenant.
--
-- POR QUE (27/10/2026): o whatsapp-sender reivindicava a fila de TODOS os
-- tenants a cada invocacao. Rodadas e2e no tenant QA (que invocam o sender pelo
-- send-human-message ou direto) gastaram as 3 retentativas de 4 mensagens do
-- cliente id-22, que terminaram em failed. Com o filtro, quem invoca em nome
-- de um tenant so mexe na fila dele.
--
-- DROP + CREATE e nao CREATE OR REPLACE: mudar a lista de parametros com OR
-- REPLACE cria uma SEGUNDA funcao (overload), e o PostgREST passa a ter duas
-- candidatas para `rpc('claim_send_queue_batch', { p_limit })`. O corpo e o de
-- antes (pg_get_functiondef em 28/10) + a linha do filtro.
-- Grants iguais aos de hoje: so service_role/postgres executam
-- (20260727154920:39 revogou de PUBLIC, anon e authenticated).
-- ============================================================================

DROP FUNCTION IF EXISTS public.claim_send_queue_batch(integer);

CREATE FUNCTION public.claim_send_queue_batch(p_limit integer DEFAULT 10, p_tenant_id uuid DEFAULT NULL)
RETURNS SETOF public.send_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    RETURN QUERY
    WITH cte AS (
        SELECT id
        FROM public.send_queue
        WHERE status = 'pending'
          AND (scheduled_at IS NULL OR scheduled_at <= now())
          AND (p_tenant_id IS NULL OR tenant_id = p_tenant_id)
        ORDER BY priority DESC, scheduled_at ASC NULLS FIRST, created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT p_limit
    )
    UPDATE public.send_queue s
    SET status = 'processing', updated_at = now()
    WHERE s.id IN (SELECT id FROM cte)
    RETURNING s.*;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.claim_send_queue_batch(integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_send_queue_batch(integer, uuid) TO service_role;
