-- ============================================================================
-- O AGENDADOR DO FOLLOW-UP. (Passo 5 de 5.)
-- ============================================================================
-- Isto e a unica peca que faz alguma coisa acontecer sozinha. Ate aqui, a
-- varredura existia e ninguem a chamava.
--
-- ----------------------------------------------------------------------------
-- NENHUM SEGREDO NESTE ARQUIVO, E E POR ISSO QUE ELE LE O VAULT
-- ----------------------------------------------------------------------------
-- Migration e arquivo versionado. Segredo em arquivo versionado vaza com o
-- repositorio, e nao ha como despublicar. Os tres valores sao lidos de
-- `vault.decrypted_secrets` EM CADA EXECUCAO, nao no momento de agendar:
--
--   followup_cron_secret  — o `x-cron-secret` da porta
--   followup_sweeper_url  — o endpoint DESTE projeto
--   followup_gateway_key  — a chave publicavel, exigida pelo gateway
--
-- Ler a cada execucao tem uma consequencia boa: girar o segredo e um
-- `vault.update_secret`, sem tocar no agendamento.
--
-- A URL TAMBEM VEM DO VAULT, e isso nao e preciosismo. Producao e outro projeto
-- Supabase, montado a partir DESTAS migrations: uma URL fixa aqui faria o cron de
-- producao bater no projeto de construcao — e ninguem veria, porque a chamada
-- responderia 200.
--
-- A chave publicavel esta no Vault pelo mesmo motivo de ambiente, nao por sigilo:
-- ela e publica e ja viaja no bundle do front.
--
-- ----------------------------------------------------------------------------
-- DE HORA EM HORA, E POR QUE NAO MAIS NEM MENOS
-- ----------------------------------------------------------------------------
-- O atraso configurado e de 26 horas. O que a frequencia decide e so o ATRASO
-- MAXIMO entre vencer e sair: de hora em hora, um follow-up sai no maximo ~59
-- minutos depois de vencido — irrelevante contra 26 horas, e invisivel para o
-- lead.
--
-- Mais frequente nao adianta: os vencimentos estao horas uns dos outros, entao
-- varreduras de 5 em 5 minutos seriam 12x mais invocacoes para achar as mesmas
-- linhas. Menos frequente machuca onde importa: fora do expediente a varredura
-- reescreve o vencimento para o INICIO do proximo horario util, e um cron de 6 em
-- 6 horas transformaria "as 9h em ponto" em "em algum momento da manha".
--
-- MINUTO 7, e nao 0: o topo da hora e quando todo agendamento do mundo dispara.
-- Sete minutos depois nao muda nada para o lead e tira a varredura da fila.
--
-- ----------------------------------------------------------------------------
-- O QUE ACONTECE SE O VAULT ESTIVER VAZIO
-- ----------------------------------------------------------------------------
-- A execucao levanta WARNING e nao chama nada. NAO e silencio: aparece em
-- `cron.job_run_details` com a mensagem, que e onde alguem procura quando o
-- follow-up "nao esta rodando". Chamar com URL nula daria um erro de tipo, que
-- diz muito menos.
--
-- ----------------------------------------------------------------------------
-- LIGAR ISTO NAO LIGA FOLLOW-UP PARA NINGUEM
-- ----------------------------------------------------------------------------
-- `nina_settings.followup_enabled` nasce FALSE e a varredura pula todo tenant que
-- nao o tenha ligado. Conferido antes de aplicar esta migration: 0 de 8 tenants
-- com o toggle ligado. O cron passa a rodar de hora em hora e a nao fazer nada
-- ate alguem, explicitamente, ligar o recurso para um cliente.

-- Idempotente: aplicar duas vezes nao cria dois agendamentos.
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

    -- `net.http_post` e assincrono: devolve um id de requisicao e nao espera a
    -- resposta. E o que se quer num cron — a varredura pode levar dezenas de
    -- segundos e nao ha por que segurar o worker do agendador. O resultado fica
    -- em `net._http_response`, e o que interessa de verdade esta nos logs da
    -- propria function.
    perform net.http_post(
      url     := v_url,
      headers := jsonb_build_object(
        'Content-Type',   'application/json',
        'Authorization',  'Bearer ' || v_key,
        'x-cron-secret',  v_secret
      ),
      body    := '{}'::jsonb
    );
  end
  $blk$;
  $cmd$
);

comment on extension pg_cron is
  'Agendador no banco. Job followup-sweeper-hourly (20260916160000) dispara a varredura de follow-up de hora em hora, lendo endpoint e segredos do Vault a cada execucao.';
