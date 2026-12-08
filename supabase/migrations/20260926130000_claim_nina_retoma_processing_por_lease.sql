-- ============================================================================
-- B1-fix r2 item 3 — o claim da fila da Nina retoma item preso em `processing`.
--
-- Antes: o claim so pegava `pending`. Um item cujo UPDATE final falhou (ou cuja
-- invocacao morreu no meio) ficava em `processing` para sempre.
--
-- Corpo igual ao `pg_get_functiondef` vivo em 26/09/2026 (= 20251126124558:424),
-- com a lease:
--   * `processing` com `updated_at` de mais de 10 min volta a ser elegivel. 10 min
--     fica acima do wall clock de 400s de uma Edge Function, com folga: nenhuma
--     invocacao viva ainda segura um item tao velho.
--   * Retomar soma 1 em `retry_count` e grava `error_message = 'retomado_por_lease'`.
--     E esse marcador que diz ao orquestrador "este item ja rodou uma vez; confira
--     se ja ha resposta antes de rodar de novo" (nina-orchestrator).
--   * Limite 3, o mesmo `newRetryCount < 3` do catch do orquestrador: o item
--     vencido que chegaria a 3 vira `failed 'lease_expirada'` aqui mesmo e nao e
--     devolvido.
-- `updated_at` e renovado por este UPDATE (e pelos triggers da tabela), entao um
-- segundo claim logo em seguida nao pega o mesmo item. A send_queue nao muda.
-- CREATE OR REPLACE preserva os GRANT/REVOKE de antes.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.claim_nina_processing_batch(p_limit integer DEFAULT 50)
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
          AND updated_at < now() - interval '10 minutes'
          AND retry_count + 1 >= 3
        FOR UPDATE SKIP LOCKED
    );

    RETURN QUERY
    WITH cte AS (
        SELECT id
        FROM public.nina_processing_queue
        WHERE (status = 'pending'
               AND (scheduled_for IS NULL OR scheduled_for <= now()))
           OR (status = 'processing'
               AND updated_at < now() - interval '10 minutes')
        ORDER BY priority DESC, scheduled_for ASC NULLS FIRST, created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT p_limit
    )
    UPDATE public.nina_processing_queue n
    SET status = 'processing',
        updated_at = now(),
        retry_count = CASE WHEN n.status = 'processing' THEN n.retry_count + 1 ELSE n.retry_count END,
        error_message = CASE WHEN n.status = 'processing' THEN 'retomado_por_lease' ELSE n.error_message END
    WHERE n.id IN (SELECT id FROM cte)
    RETURNING n.*;
END;
$function$;
