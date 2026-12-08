-- ============================================================================
-- B9.1 — followup-sweeper-hourly com timeout_milliseconds explícito.
--
-- MESMO PADRÃO do meta-ads-sync-daily (20260926180200:22-24, :65). Comando
-- idêntico ao de 20260916160000:66-107; a única diferença é o timeout.
--
-- O DEFAULT DO pg_net É 5000 ms (pg_net 0.20.4, assinatura de net.http_post
-- conferida em 27/09) e, estourado, cancela a requisição: a resposta se perde e
-- a varredura pode ser cortada no meio do lote.
--
-- DURAÇÃO MEDIDA: `net._http_response` não guarda duração — `created` é a hora
-- do disparo (a linha 265 da meta-sync tem created 06:10:00.096 e
-- decorrido_ms 76267). O que ela prova: as 6 execuções retidas (06:07–11:07 de
-- 27/09, TTL de 6h) voltaram 200 com timed_out=false sob o default, então
-- cada uma levou menos de 5000 ms, com 1 candidata. O lote é de até 25
-- conversas processadas uma a uma (followup-sweeper:73, :389), sem orçamento
-- interno: um lote cheio pode passar de 5 s.
--
-- 60000 ms: 12× o teto medido e abaixo dos 150000 do idle timeout do gateway.
-- ============================================================================

-- Idempotente: aplicar duas vezes não cria dois agendamentos.
select cron.unschedule('followup-sweeper-hourly')
where exists (select 1 from cron.job where jobname = 'followup-sweeper-hourly');

select cron.schedule(
  'followup-sweeper-hourly',
  '7 * * * *',
  $cmd$
  do $blk$
  declare
    v_url    text;
    v_key    text;
    v_secret text;
  begin
    select decrypted_secret into v_url
      from vault.decrypted_secrets where name = 'followup_sweeper_url';
    select decrypted_secret into v_key
      from vault.decrypted_secrets where name = 'followup_gateway_key';
    select decrypted_secret into v_secret
      from vault.decrypted_secrets where name = 'followup_cron_secret';

    if v_url is null or v_key is null or v_secret is null then
      raise warning
        '[followup-cron] segredo ausente no Vault (url=%, gateway_key=%, cron_secret=%) — varredura NAO disparada',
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
      body    := '{}'::jsonb,
      timeout_milliseconds := 60000
    );
  end
  $blk$;
  $cmd$
);
