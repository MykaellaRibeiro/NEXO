-- §8 135 (tech lead, 11/11): cron diário para `cleanup_processed_queues()`, que existia e
-- nenhum job chamava (26 falhas da fila da IA acumuladas desde 19/08).
--
-- O QUE A FUNÇÃO APAGA (definição atual, sem mudança aqui; md5 a14f66468e487b37da1e99238f4581f8):
--   - message_processing_queue, nina_processing_queue: status 'completed' com
--     processed_at > 24 h; send_queue: 'completed' com sent_at > 24 h;
--   - as 3 filas: status 'failed' com updated_at > 7 dias.
--   Nunca toca 'pending'/'processing'. É de todas as empresas (um DELETE por fila).
--
-- É DADO TRANSITÓRIO: a mensagem fica em `messages` (texto, mídia, status e
-- `metadata.erro_envio` da falha de envio, que é o que a tela mostra); a fila é só o
-- trabalho a fazer. O que só a fila guarda: `context_data` do turno e o texto de
-- `error_message`. Efeitos conferidos:
--   - `send_queue.queue_item_id` aponta a fila da IA com ON DELETE SET NULL: item de envio
--     que ainda exista perde a referência ao turno de origem — nada lê esse campo depois
--     do envio;
--   - `platform_tenant_health` conta pendentes e falhas de envio das últimas 24 h: não muda;
--   - `ia_nao_respondeu` (20261111150000) lê as falhas da fila da IA: falha com mais de
--     7 dias sem resposta deixa de aparecer como "IA não respondeu".
--
-- Backup das linhas que a 1ª rodada apagaria em 11/11 (744 da fila da IA, 444 de envio,
-- 0 da message_processing_queue): fora do repo,
-- nexo-dumps\S8-133-135-NS-2026-11-11\filas-que-a-limpeza-apaga-antes.json.
--
-- Roda como postgres (dono do job), SQL puro, sem HTTP nem segredo. A função é INVOKER e
-- só postgres/service_role têm EXECUTE. 06:30Z, depois do cleanup_webhook_events (06:00Z)
-- e do cleanup_message_grouping_queue (06:15Z). Para voltar:
--   select cron.unschedule('cleanup_processed_queues');
select cron.unschedule('cleanup_processed_queues')
where exists (select 1 from cron.job where jobname = 'cleanup_processed_queues');

select cron.schedule(
  'cleanup_processed_queues',
  '30 6 * * *',
  $cmd$select public.cleanup_processed_queues()$cmd$
);
