-- ============================================================================
-- Varredor da send_queue: cron `send-queue-sweeper`, a cada 2 minutos
-- ============================================================================
-- O sender so relia a fila quando alguem o invocava: item devolvido a fila por
-- falha (DNS da Evolution, credencial recusada) ficava parado ate o proximo
-- envio do mesmo tenant. A Edge Function `send-queue-sweeper` expira o que passou
-- de 2 h e invoca o whatsapp-sender POR TENANT (com `tenant_id`) para o que esta
-- vencido ha mais de 1 min. Logica e motivo em `send-queue-sweeper/plano.ts`.
--
-- MESMO PADRAO do followup-sweeper-hourly (20260916160000, 20260927200300):
-- nenhum segredo neste arquivo; URL, chave do gateway e segredo da porta lidos
-- do Vault A CADA EXECUCAO. Producao e montada destas migrations: URL fixa aqui
-- apontaria o cron para o projeto errado sem ninguem ver.
--   send_queue_sweeper_url  — https://<ref>.supabase.co/functions/v1/send-queue-sweeper
--   followup_gateway_key    — a chave publicavel (ja usada pelo cron de follow-up;
--                             e publica, esta no bundle do front)
--   send_queue_cron_secret  — o `x-cron-secret`; o MESMO valor vai no secret
--                             SEND_QUEUE_CRON_SECRET da function
-- Segredo ausente: WARNING e nenhuma chamada.
--
-- timeout_milliseconds := 120000: o varredor espera os senders (um por tenant,
-- em paralelo); cada sender roda ate ~25 s de laco, mais ate 7 s por item com
-- falha de rede (whatsapp-sender/rede.ts). Abaixo dos 150000 do idle timeout do
-- gateway. O default do pg_net (5000) cortaria a resposta no meio.
--
-- A cada 2 min: e o atraso maximo entre uma falha e a proxima tentativa. Item
-- com menos de 1 min nao e varrido (quem enfileirou ja disparou o sender).
-- ============================================================================

-- Idempotente: aplicar duas vezes nao cria dois agendamentos.
select cron.unschedule('send-queue-sweeper')
where exists (select 1 from cron.job where jobname = 'send-queue-sweeper');

select cron.schedule(
  'send-queue-sweeper',
  '*/2 * * * *',
  $cmd$
  do $blk$
  declare
    v_url    text;
    v_key    text;
    v_secret text;
  begin
    select decrypted_secret into v_url
      from vault.decrypted_secrets where name = 'send_queue_sweeper_url';
    select decrypted_secret into v_key
      from vault.decrypted_secrets where name = 'followup_gateway_key';
    select decrypted_secret into v_secret
      from vault.decrypted_secrets where name = 'send_queue_cron_secret';

    if v_url is null or v_key is null or v_secret is null then
      raise warning
        '[send-queue-cron] segredo ausente no Vault (url=%, gateway_key=%, cron_secret=%) — varredura NAO disparada',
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
      timeout_milliseconds := 120000
    );
  end
  $blk$;
  $cmd$
);
