-- Mídia · parte M (decisão do tech lead em 10/11).
--
-- 1. LIMPEZA DIÁRIA de `message_grouping_queue`: só linhas PROCESSADAS
--    (`processed = true`) criadas há mais de 7 dias. Pendentes nunca saem.
--    - Por quê: a fila nunca era limpa (linhas desde 19/08) e `message_data` guarda
--      uma segunda cópia do `base64` da mídia recebida (94 MB de TOAST em 10/11).
--    - Quem lê a fila só olha `processed = false`: o teto da janela e o `process_after`
--      nos 3 webhooks e no `gravar-lead`, o claim e o próximo disparo no
--      `message-grouper`. Nenhuma FK aponta para a fila (ela é que aponta para
--      `messages` e `tenants`).
--    - "Há mais de 7 dias" é por `created_at`: a fila não tem `processed_at`, e a linha
--      é processada segundos ou minutos depois de criada.
--    - SQL puro, sem HTTP nem segredo. Roda às 06:15Z, depois do `cleanup_webhook_events`
--      (06:00Z).
select cron.unschedule('cleanup_message_grouping_queue')
where exists (select 1 from cron.job where jobname = 'cleanup_message_grouping_queue');

select cron.schedule(
  'cleanup_message_grouping_queue',
  '15 6 * * *',
  $cmd$delete from public.message_grouping_queue where processed = true and created_at < now() - interval '7 days'$cmd$
);

-- 2. Bucket `audio-messages` PRIVADO. Estava público (20251203171251) e vazio (0 objetos
--    em 10/11). Nenhum código grava ou lê conteúdo nele desde a saída do ElevenLabs
--    (`nina-orchestrator/index.ts:436-446`).
--    - Só aparece na limpeza: `excluir-empresa.ts` lista e remove com service_role, e a
--      `purge_tenant` conta objetos. Bucket privado não muda nenhum dos dois.
--    - Com `public = true`, um objeto que entrasse seria servido pela URL pública sem
--      passar pelo RLS. As policies por empresa (`user_tenant_ids`) ficam como estão.
update storage.buckets set public = false where id = 'audio-messages';
