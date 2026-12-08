-- ============================================================================
-- O AGENDADOR DA META-ADS-SYNC — uma vez por dia, em ate 12 disparos (B7.1)
-- ============================================================================
-- MESMO PADRAO do `followup-sweeper-hourly` (20260916160000:63-107): nenhum
-- segredo neste arquivo, tudo lido de `vault.decrypted_secrets` A CADA EXECUCAO
-- (girar segredo e `vault.update_secret`, sem mexer no agendamento), e a URL
-- tambem vem do Vault para o cron de producao nao bater no projeto de construcao.
--
--   meta_sync_url          — o endpoint da meta-ads-sync DESTE projeto
--   meta_sync_cron_secret  — o `x-cron-secret`; igual ao SYNC_CRON_SECRET da function
--   followup_gateway_key   — REAPROVEITADO: a chave publicavel, que o gateway exige
--                            no Authorization (verify_jwt ligado) e que nao autoriza
--                            nada na porta de cron
--
-- POR QUE `*/5 6 * * *` (06:00-06:55 UTC, 12 disparos) E NAO UM SO: `net.http_post`
-- nao le a resposta, entao ninguem repete ate `remaining: 0`. Cada disparo roda 1
-- ou 2 tenants (orcamento de 40s da porta); o seguinte pega o resto. A fila da
-- porta so aceita tenant tentado ha mais de 20h (JANELA_CRON_H), entao depois que
-- todos rodaram os disparos restantes do dia sao uma consulta e zero chamadas a
-- Meta. 5 minutos entre disparos cobre a resposta mais longa (~125s).
--
-- A UNICA DIFERENCA DO FOLLOW-UP: `timeout_milliseconds := 150000`. O default do
-- pg_net e 2000ms e cancela a requisicao; a porta so responde no fim do laco
-- (~70-125s). 150s e o idle timeout do gateway — acima disso seria 504 de todo jeito.
--
-- VAULT VAZIO: WARNING em `cron.job_run_details` e nenhuma chamada.
-- ============================================================================

-- Idempotente: aplicar duas vezes nao cria dois agendamentos.
select cron.unschedule('meta-ads-sync-daily')
where exists (select 1 from cron.job where jobname = 'meta-ads-sync-daily');

select cron.schedule(
  'meta-ads-sync-daily',
  '*/5 6 * * *',
  $cmd$
  do $blk$
  declare
    v_url    text;
    v_key    text;
    v_secret text;
  begin
    select decrypted_secret into v_url
      from vault.decrypted_secrets where name = 'meta_sync_url';
    select decrypted_secret into v_key
      from vault.decrypted_secrets where name = 'followup_gateway_key';
    select decrypted_secret into v_secret
      from vault.decrypted_secrets where name = 'meta_sync_cron_secret';

    if v_url is null or v_key is null or v_secret is null then
      raise warning
        '[meta-ads-sync-cron] segredo ausente no Vault (url=%, gateway_key=%, cron_secret=%) — sync NAO disparada',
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
      timeout_milliseconds := 150000
    );
  end
  $blk$;
  $cmd$
);
