-- §8 194, ajuste da 20261123160000: procedure com cláusula SET (search_path) não pode dar COMMIT
-- (2D000 invalid transaction termination). Recriada sem o SET: todos os nomes já levam o schema
-- (public.message_grouping_queue). Mesma regra: só message.base64, processadas há mais de 1 h,
-- lotes de 200 com COMMIT próprio. O cron (limpar_base64_da_fila, '5 * * * *') não muda.
create or replace procedure public.limpar_base64_da_fila()
language plpgsql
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
          and f.created_at < pg_catalog.now() - interval '1 hour'
          and f.message_data -> 'message' ? 'base64'
        limit 200);
    get diagnostics n = row_count;
    commit;
    exit when n < 200;
  end loop;
end;
$$;

revoke all on procedure public.limpar_base64_da_fila() from public, anon, authenticated;
