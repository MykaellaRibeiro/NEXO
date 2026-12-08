-- ============================================================================
-- D29 · cron catalog_sync_tick (a cada 15 min) → catalog-sync {mode:'due'}
-- ============================================================================
-- Mesmo padrão dos crons que já existem (send-queue-sweeper, meta-ads-sync-daily,
-- followup-sweeper-hourly): URL e segredo no Vault, nunca no SQL.
--   catalog_sync_url          URL da Edge
--   followup_gateway_key      passa o gateway (verify_jwt) — a mesma dos outros crons
--   catalog_sync_cron_secret  vai em `x-cron-secret`; a Edge confere contra
--                             CATALOG_SYNC_CRON_SECRET em tempo constante
-- Os valores do Vault e o secret da Edge NÃO estão aqui (gravados à parte na D29).
-- Faltando qualquer um: warning e nenhuma chamada.
-- A Edge processa até 3 fontes vencidas por rodada (claim_due_catalog_sources(3)).
-- ============================================================================

select cron.unschedule('catalog_sync_tick')
where exists (select 1 from cron.job where jobname = 'catalog_sync_tick');

select cron.schedule(
  'catalog_sync_tick',
  '*/15 * * * *',
  $cmd$
  do $blk$
  declare
    v_url    text;
    v_key    text;
    v_secret text;
  begin
    select decrypted_secret into v_url
      from vault.decrypted_secrets where name = 'catalog_sync_url';
    select decrypted_secret into v_key
      from vault.decrypted_secrets where name = 'followup_gateway_key';
    select decrypted_secret into v_secret
      from vault.decrypted_secrets where name = 'catalog_sync_cron_secret';
    if v_url is null or v_key is null or v_secret is null then
      raise warning
        '[catalog-sync-cron] segredo ausente no Vault (url=%, gateway_key=%, cron_secret=%) — rodada NAO disparada',
        (v_url is not null), (v_key is not null), (v_secret is not null);
      return;
    end if;
    perform net.http_post(
      url     := v_url,
      headers := jsonb_build_object(
        'Content-Type',   'application/json',
        'Authorization',  'Bearer ' || v_key,
        'x-cron-secret',  v_secret
      ),
      body    := '{"mode":"due"}'::jsonb,
      timeout_milliseconds := 150000
    );
  end
  $blk$;
  $cmd$
);
