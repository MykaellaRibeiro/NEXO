-- E97-C1 (27/11, decisão da Pessoa A) · followup-sweeper de 15 em 15 min (antes `7 * * * *`).
-- ORDEM: logo depois da 20261127150000 (follow-up com a vendedora: 1º em 1 h, que de hora em hora
-- sairia entre 1 h e 2 h).
--
-- Só o HORÁRIO muda: `cron.alter_job` mantém o comando do job (endpoint e segredos lidos do
-- Vault, timeout de 60 s, 20260927200300), sem copiá-lo para cá. O nome continua
-- `followup-sweeper-hourly` (renomear exigiria unschedule + schedule com o comando inteiro).
-- Minutos 07/22/37/52: o mesmo :07 de antes, fora do :00 dos outros jobs.
--
-- Follow-up da IA: tudo é decidido por vencimento gravado (`followup_next_at`), e o claim zera
-- o vencimento na mesma escrita, então a mesma conversa não sai duas vezes; com a varredura mais
-- frequente ele só fica mais pontual (o vencimento sai até 15 min depois, em vez de até 60).
-- Volta: select cron.alter_job(job_id := <id>, schedule := '7 * * * *');

do $$
declare
  v_job bigint := (select jobid from cron.job where jobname = 'followup-sweeper-hourly');
begin
  if v_job is null then
    raise exception 'followup-sweeper-hourly nao existe (20260927200300)';
  end if;
  perform cron.alter_job(job_id := v_job, schedule := '7,22,37,52 * * * *');
end $$;
