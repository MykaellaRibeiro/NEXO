-- §8 194 (23/11): message_grouping_queue com ~150 MB, quase tudo em message_data.message.base64
-- (bytes do ÁUDIO da Evolution; imagem e vídeo já entram sem bytes desde a e63).
-- Os bytes só servem ao message-grouper, UMA vez, na execução que reivindica a linha
-- (processed = true no claim, message-grouper/index.ts:62-67) e transcreve o áudio. Ninguém
-- relê a linha depois. Então, de hora em hora, as linhas processadas há mais de 1 hora perdem
-- SÓ a chave message.base64; o resto do JSON e a limpeza de 7 dias (20261110201500) ficam.
-- Em lotes de 200, cada um com COMMIT próprio (procedure), para não segurar trava. Só nesta fila.
-- Sem VACUUM FULL: o espaço liberado é reaproveitado pelas linhas novas.

create or replace procedure public.limpar_base64_da_fila()
language plpgsql
set search_path to ''
as $$
declare
  n integer;
begin
  loop
    update public.message_grouping_queue q
       set message_data = q.message_data #- '{message,base64}'
     where q.id in (
       select f.id from public.message_grouping_queue f
        where f.processed = true
          and f.created_at < now() - interval '1 hour'
          and f.message_data -> 'message' ? 'base64'
        limit 200);
    get diagnostics n = row_count;
    commit;
    exit when n < 200;
  end loop;
end;
$$;

revoke all on procedure public.limpar_base64_da_fila() from public, anon, authenticated;

select cron.unschedule('limpar_base64_da_fila')
where exists (select 1 from cron.job where jobname = 'limpar_base64_da_fila');

select cron.schedule('limpar_base64_da_fila', '5 * * * *', $cmd$call public.limpar_base64_da_fila()$cmd$);
