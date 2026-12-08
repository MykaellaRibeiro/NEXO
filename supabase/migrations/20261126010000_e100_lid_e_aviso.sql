-- e100 (25/11) · e87 PR 2: LID sem contato e o aviso a equipe da mensagem que nao entrou.
--
-- Depende da 20261125235000 (e87 PR 1: `webhook_events.corpo`, cron de nova tentativa).
--   1. `reenviar_eventos_pendentes`: o evento `lid_sem_contato` volta ao webhook na hora
--      marcada pelo proprio webhook (10 min ate 1 h da mensagem, depois de hora em hora),
--      sem o teto de 20 tentativas, ate o corpo sumir (15 dias, `limpar_corpo_webhook_events`).
--      A cada volta o webhook busca o numero real pela findMessages, FORA da resposta
--      (`evolution-webhook/lid-busca.ts`).
--   2. Aviso `mensagem_parada` para owner/admin que podem receber aviso
--      (`pode_receber_aviso`), UMA vez por evento (`webhook_events.avisado_em`):
--        - na hora (cron de 1 min): mensagem atrasada que ficou parada (sem contato no
--          Nexo, numero em mais de um contato, contato sem conversa) — inclusive o LID cujo
--          numero so foi achado depois de 1 h;
--        - em 24 h: LID cujo numero nunca foi achado.
--      O aviso leva o nome do contato (pushName) e os 4 ultimos digitos do telefone,
--      NUNCA o texto da mensagem.
--   3. CHECK de `notifications.kind`: a lista da 20261125160000 (cliente_esperando, e91,
--      PR #8, aplicada 25/11 20h) + 'mensagem_parada'.
--
-- Roda como postgres (cron, bypassa RLS): o tenant de cada aviso e o da LINHA do evento.

set lock_timeout = '3s';

alter table public.webhook_events
  add column if not exists avisado_em timestamptz;
comment on column public.webhook_events.avisado_em is
  'e100: quando a equipe foi avisada (mensagem_parada) desta mensagem que nao entrou; nulo = ainda nao.';

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind = any (array[
  'stage_moved', 'conversation_assigned', 'note_created', 'task_created', 'stage_created', 'new_message',
  'whatsapp_disconnected', 'empresa_pronta_para_excluir', 'lead_sem_vendedor', 'whatsapp_saude',
  'cliente_esperando', 'mensagem_parada']::text[]));

-- Igual a da 20261125235000, menos o teto de 20 para o LID sem contato.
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
         and (e.tentativas < 20 or e.error = 'lid_sem_contato')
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

create or replace function public.avisar_mensagens_paradas()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  r record;
  v_nome text;
  v_jid text;
  v_final text;
  v_quem text;
  v_n integer := 0;
  v_k integer;
begin
  for r in
    select e.id, e.tenant_id, e.error, e.corpo
      from public.webhook_events e
     where e.provider = 'evolution'
       and e.processed_at is null
       and e.avisado_em is null
       and e.corpo is not null
       and (e.error in ('atrasada_sem_contato', 'atrasada_contato_ambiguo', 'atrasada_sem_conversa')
            or (e.error = 'lid_sem_contato' and e.received_at <= now() - interval '24 hours'))
     order by e.received_at
     limit 200
     for update skip locked
  loop
    v_nome := nullif(btrim(left(coalesce(r.corpo->'data'->>'pushName', ''), 80)), '');
    v_jid := case
      when r.corpo->'data'->'key'->>'remoteJidAlt' ~* '^\d+@s\.whatsapp\.net$' then r.corpo->'data'->'key'->>'remoteJidAlt'
      when r.corpo->'data'->'key'->>'remoteJid' ~* '^\d+@s\.whatsapp\.net$' then r.corpo->'data'->'key'->>'remoteJid'
    end;
    v_final := nullif(right(split_part(coalesce(v_jid, ''), '@', 1), 4), '');
    v_quem := coalesce(v_nome, 'Um contato sem nome') || coalesce(' (final ' || v_final || ')', '');

    insert into public.notifications (tenant_id, recipient_user_id, kind, title, body, meta)
    select r.tenant_id, m.user_id, 'mensagem_parada',
           'Mensagem que não entrou no Nexo',
           v_quem || case r.error
             when 'lid_sem_contato' then ' mandou mensagem há mais de 24 h, mas o WhatsApp não mostrou o número. Ela não entrou no Nexo: veja no celular.'
             when 'atrasada_contato_ambiguo' then ' mandou mensagem que chegou atrasada, e o número bate com mais de um contato. Ela não entrou no Nexo: veja no celular.'
             when 'atrasada_sem_conversa' then ' mandou mensagem que chegou atrasada, e o contato não tem conversa no Nexo. Ela não entrou: veja no celular.'
             else ' mandou mensagem que chegou atrasada e não está entre os contatos do Nexo. Ela não entrou no Nexo: veja no celular.'
           end,
           jsonb_build_object('motivo', r.error, 'webhook_event_id', r.id)
      from public.tenant_members m
     where m.tenant_id = r.tenant_id
       and m.role in ('owner', 'admin')
       and public.pode_receber_aviso(r.tenant_id, m.user_id);
    get diagnostics v_k = row_count;
    v_n := v_n + v_k;
    update public.webhook_events set avisado_em = now() where id = r.id;
  end loop;
  return v_n;
end;
$$;

revoke all on function public.avisar_mensagens_paradas() from public, anon, authenticated;

select cron.unschedule('avisar_mensagens_paradas')
where exists (select 1 from cron.job where jobname = 'avisar_mensagens_paradas');
select cron.schedule(
  'avisar_mensagens_paradas',
  '* * * * *',
  $cmd$select public.avisar_mensagens_paradas()$cmd$
);
