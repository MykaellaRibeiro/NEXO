-- e87 (25/11) · CAIXA DE ENTRADA DO WHATSAPP (Evolution) — PR 1: entrada + nova tentativa.
--
-- Antes: o `evolution-webhook` processava tudo dentro da requisicao e o `webhook_events`
-- (D03) guardava so um resumo. Com o banco sem conexao na rajada, a falha virava 500 e,
-- quando a Evolution nao reenviava, a mensagem se perdia. Agora:
--   - `corpo`: o evento inteiro (sem a apikey; binario so ate 2 MB) guardado NA CHEGADA,
--     antes de processar; tem texto e telefone do lead (sem policy: so service_role);
--   - falha de banco no processamento agenda `proxima_tentativa` e o cron abaixo manda o
--     MESMO corpo de novo ao `evolution-webhook` (mesmo caminho, mesmo segredo da empresa);
--   - ONDE O CORPO E APAGADO: pelo webhook ao processar (`fecharEntrada`, processado ou
--     descartado, `_shared/webhook-events.ts`) e pelo cron `limpar_corpo_webhook_events`
--     (processado que ficou com corpo, ou qualquer um com mais de 15 dias — o pendente,
--     como o LID sem contato, some em ate 15 dias). A linha (so o resumo) segue os 30
--     dias de sempre (`cleanup_webhook_events`).
--
-- UM PASSO MANUAL NA APLICACAO (como os outros crons; URL nao e credencial):
--   select vault.create_secret('https://<REF>.supabase.co/functions/v1/evolution-webhook',
--     'evolution_webhook_url', 'e87: URL do evolution-webhook para a nova tentativa');
-- Sem ele, o cron so avisa (warning) e nada e reenviado.
--
-- O cron roda como postgres (bypassa RLS); le o segredo do webhook da empresa DA LINHA.

set lock_timeout = '3s';

alter table public.webhook_events
  add column if not exists corpo jsonb,
  add column if not exists tentativas integer not null default 0,
  add column if not exists proxima_tentativa timestamptz;

create index if not exists webhook_events_nova_tentativa_idx
  on public.webhook_events (proxima_tentativa)
  where processed_at is null and proxima_tentativa is not null;

comment on table public.webhook_events is
  'D03: 1 linha por mensagem recebida (evolution, zapi, cloud_api), gravada antes de processar; unico (tenant_id, provider, event_id). payload = resumo sem texto/telefone/midia/segredo. e87 (so evolution): corpo = evento inteiro, apagado ao processar ou em ate 15 dias (cron limpar_corpo_webhook_events); nova tentativa pelo cron reenviar_eventos_pendentes. Limpeza da linha: mais de 30 dias (cron cleanup_webhook_events). Sem policy: so service_role.';
comment on column public.webhook_events.corpo is
  'e87: o evento da Evolution como chegou, sem a apikey (binario so ate 2 MB). Tem texto e telefone do lead. Apagado ao processar (fecharEntrada) ou em ate 15 dias.';
comment on column public.webhook_events.tentativas is
  'e87: quantas vezes o cron reenviou o corpo ao webhook (no maximo 20).';
comment on column public.webhook_events.proxima_tentativa is
  'e87: quando o cron reenvia; nulo = nada agendado (processado, parado ou em processamento).';

-- Nova tentativa: escolhe o vencido (trava a linha, pula a que outro ja pegou), soma a
-- tentativa e ja agenda a seguinte (1, 2, ... 10 min, depois de 10 em 10) ANTES de enviar:
-- se o webhook nao responder, a linha volta sozinha. Processado ou parado zera o agendamento.
create or replace function public.reenviar_eventos_pendentes(p_limite integer default 50)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_url text;
  v_segredo text;
  v_enviados integer := 0;
  r record;
begin
  select decrypted_secret into v_url
    from vault.decrypted_secrets where name = 'evolution_webhook_url';
  if v_url is null then
    raise warning '[e87] segredo evolution_webhook_url ausente no Vault — nova tentativa NAO disparada';
    return 0;
  end if;

  for r in
    with escolhidos as (
      select e.id
        from public.webhook_events e
       where e.provider = 'evolution'
         and e.processed_at is null
         and e.proxima_tentativa is not null
         and e.proxima_tentativa <= now()
         and e.corpo is not null
         and e.tentativas < 20
       order by e.proxima_tentativa
       limit greatest(coalesce(p_limite, 50), 0)
       for update skip locked
    )
    update public.webhook_events e
       set tentativas = e.tentativas + 1,
           proxima_tentativa = now() + make_interval(mins => least(e.tentativas + 1, 10))
      from escolhidos s
     where e.id = s.id
    returning e.tenant_id, e.corpo
  loop
    -- O segredo da empresa DA LINHA; o webhook confere de novo pela instancia do corpo.
    select ns.evolution_webhook_secret into v_segredo
      from public.nina_settings ns
     where ns.tenant_id = r.tenant_id
       and ns.whatsapp_provider in ('evolution', 'stub')
     limit 1;
    continue when v_segredo is null;
    perform net.http_post(
      url := v_url,
      body := r.corpo,
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-nexo-secret', v_segredo),
      timeout_milliseconds := 60000
    );
    v_enviados := v_enviados + 1;
  end loop;
  return v_enviados;
end;
$$;

revoke all on function public.reenviar_eventos_pendentes(integer) from public, anon, authenticated;

select cron.unschedule('reenviar_eventos_pendentes')
where exists (select 1 from cron.job where jobname = 'reenviar_eventos_pendentes');
select cron.schedule(
  'reenviar_eventos_pendentes',
  '* * * * *',
  $cmd$select public.reenviar_eventos_pendentes(50)$cmd$
);

select cron.unschedule('limpar_corpo_webhook_events')
where exists (select 1 from cron.job where jobname = 'limpar_corpo_webhook_events');
select cron.schedule(
  'limpar_corpo_webhook_events',
  '17 * * * *',
  $cmd$update public.webhook_events set corpo = null, proxima_tentativa = null where corpo is not null and (processed_at is not null or received_at < now() - interval '15 days')$cmd$
);
