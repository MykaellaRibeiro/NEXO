-- Alerta da conexão do WhatsApp no sino da equipe Wolf (parte 2, 18/11).
--
-- 1. saude_whatsapp_dados(p_horas, p_agora): o CÁLCULO da saude_whatsapp (20261118141000), sem a
--    tranca, para o job (que roda sem usuário). Só o servidor executa. `p_agora` existe para o teste
--    simular horário comercial e a passagem do tempo. A regra não mudou: é o mesmo corpo.
--    saude_whatsapp(p_horas): mesma assinatura, mesma saída, mesma tranca (equipe Wolf, sem a conta
--    de QA; 1 a 720) — agora lê da _dados com now().
-- 2. whatsapp_alertas: uma linha por empresa e tipo ('atraso' | 'sem_mensagem'), a fonte única do
--    que está aberto (fechado_em null) e de quando foi o último aviso. Só o servidor lê e grava.
-- 3. avisar_saude_whatsapp(p_agora): a cada 10 min (pg_cron), com saude_whatsapp_dados(1, p_agora):
--      alerta novo        -> abre e avisa (fase 'abriu');
--      alerta que continua -> novo aviso só se o último tem 2 h ou mais (fase 'continua');
--      alerta que some    -> "voltou ao normal" SÓ COM EVIDÊNCIA (fase 'normalizou'):
--                             atraso: chegou mensagem na última hora e nenhuma acima de 10 min;
--                             sem_mensagem: chegou mensagem de cliente depois que o alerta abriu.
--                           Sem evidência: fica aberto em silêncio.
--      conexão deixou de estar 'connected' (ou a empresa saiu da lista: arquivada/QA) -> fecha SEM
--      aviso, mesmo com o atraso ainda na janela; alerta novo só abre com a conexão 'connected'.
--    Destinatários: platform_admins SEM a conta de QA (as empresas de QA já ficam fora da
--    saude_whatsapp). Aviso: kind 'whatsapp_saude', só nome da empresa e tipo; meta = {tipo, fase}.
--    Nunca telefone, nome de contato ou texto de mensagem.
--    Execuções sobrepostas: a segunda sai sem fazer nada (trava de sessão da transação).
--
-- Teste: supabase/tests/alerta_whatsapp_no_sino.sql (e supabase/tests/saude_whatsapp.sql de novo)

-- 1 · o cálculo, sem a tranca ------------------------------------------------------------------
create or replace function public.saude_whatsapp_dados(p_horas int, p_agora timestamptz default now())
 returns table (
   tenant_id         uuid,
   empresa           text,
   provedor          text,
   status_conexao    text,
   ultima_recebida   timestamptz,
   recebidas         int,
   atraso_mediano_s  int,
   atraso_maximo_s   int,
   acima_10_min      int,
   alerta            text)
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_agora timestamptz := coalesce(p_agora, now());
begin
  if p_horas is null or p_horas < 1 or p_horas > 720 then
    raise exception 'invalid_input: p_horas de 1 a 720' using errcode = '22023';
  end if;

  return query
  select t.id,
         t.name,
         ns.whatsapp_provider::text,
         ns.whatsapp_connection_status,
         u.ultima,
         coalesce(ag.n, 0)::int,
         round(ag.med)::int,
         round(ag.mx)::int,
         coalesce(ag.acima_10, 0)::int,
         case
           when coalesce(ag.atraso_2h, false) then 'atraso'
           when ns.whatsapp_connection_status = 'connected'
            and public.fuso_valido(ns.timezone)
            and extract(isodow from v_agora at time zone ns.timezone) between 1 and 6
            and (v_agora at time zone ns.timezone)::time >= time '08:00'
            and (v_agora at time zone ns.timezone)::time <  time '20:00'
            and (case when u.ultima is not null then u.ultima < v_agora - interval '3 hours'
                      else ns.whatsapp_connected_at < v_agora - interval '3 hours' end)
             then 'sem_mensagem'
         end
    from public.tenants t
    left join public.nina_settings ns on ns.tenant_id = t.id
    left join lateral (
      select max(x.created_at) as ultima_janela,
             count(*) filter (where x.created_at > v_agora - make_interval(hours => p_horas)) as n,
             percentile_cont(0.5) within group (order by x.atraso)
               filter (where x.created_at > v_agora - make_interval(hours => p_horas)) as med,
             max(x.atraso) filter (where x.created_at > v_agora - make_interval(hours => p_horas)) as mx,
             count(*) filter (where x.created_at > v_agora - make_interval(hours => p_horas)
                                and x.atraso > 600) as acima_10,
             bool_or(x.created_at > v_agora - interval '2 hours' and x.atraso > 600) as atraso_2h
        from (
          select m.created_at,
                 extract(epoch from m.created_at - coalesce(
                   case when m.metadata->'raw'->>'messageTimestamp' ~ '^\d{1,10}$'
                        then to_timestamp((m.metadata->'raw'->>'messageTimestamp')::bigint) end,
                   m.sent_at)) as atraso
            from public.messages m
           where m.tenant_id = t.id
             and m.from_type = 'user'
             and m.created_at > v_agora - make_interval(hours => greatest(p_horas, 3))
        ) x
    ) ag on true
    left join lateral (
      select m.created_at
        from public.messages m
       where m.tenant_id = t.id
         and m.from_type = 'user'
         and m.sent_at is not null
       order by m.sent_at desc
       limit 1
    ) fora on ag.ultima_janela is null
    cross join lateral (select coalesce(ag.ultima_janela, fora.created_at) as ultima) u
   where t.deleted_at is null
     and t.is_qa = false
   order by t.name;
end;
$function$;

revoke all on function public.saude_whatsapp_dados(int, timestamptz) from public, anon, authenticated;

-- A pública: mesma assinatura, mesma saída, mesma tranca.
create or replace function public.saude_whatsapp(p_horas int default 24)
 returns table (
   tenant_id         uuid,
   empresa           text,
   provedor          text,
   status_conexao    text,
   ultima_recebida   timestamptz,
   recebidas         int,
   atraso_mediano_s  int,
   atraso_maximo_s   int,
   acima_10_min      int,
   alerta            text)
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
begin
  if not public.is_platform_admin() or public.is_platform_admin_qa() then
    raise exception 'papel_negado: so a equipe Wolf ve a saude do WhatsApp' using errcode = '42501';
  end if;
  if p_horas is null or p_horas < 1 or p_horas > 720 then
    raise exception 'invalid_input: p_horas de 1 a 720' using errcode = '22023';
  end if;
  return query select * from public.saude_whatsapp_dados(p_horas, now());
end;
$function$;

-- 2 · estado dos alertas ----------------------------------------------------------------------
create table public.whatsapp_alertas (
  tenant_id       uuid        not null references public.tenants(id) on delete cascade,
  tipo            text        not null check (tipo in ('atraso', 'sem_mensagem')),
  aberto_em       timestamptz not null,
  ultimo_aviso_em timestamptz not null,
  fechado_em      timestamptz,
  primary key (tenant_id, tipo)
);
alter table public.whatsapp_alertas enable row level security;
revoke all on table public.whatsapp_alertas from public, anon, authenticated;

-- 3 · o aviso -------------------------------------------------------------------------------
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind = any (array[
  'stage_moved', 'conversation_assigned', 'note_created', 'task_created', 'stage_created', 'new_message',
  'whatsapp_disconnected', 'empresa_pronta_para_excluir', 'lead_sem_vendedor', 'whatsapp_saude']::text[]));

create or replace function public.avisar_saude_whatsapp(p_agora timestamptz default now())
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_agora timestamptz := coalesce(p_agora, now());
  v_n     integer := 0;
  v_k     integer;
  r       record;
  v_fase  text;
begin
  -- Execução sobreposta: a segunda não faz nada.
  if not pg_try_advisory_xact_lock(hashtext('avisar_saude_whatsapp')) then
    return 0;
  end if;

  for r in
    with saude as (
      select * from public.saude_whatsapp_dados(1, v_agora)
    ), pares as (
      select s.tenant_id, tp.tipo from saude s cross join (values ('atraso'), ('sem_mensagem')) tp(tipo)
      union
      select a.tenant_id, a.tipo from public.whatsapp_alertas a where a.fechado_em is null
    )
    select p.tenant_id, p.tipo,
           s.tenant_id is not null as na_lista,
           s.empresa, s.status_conexao, s.ultima_recebida, s.recebidas, s.acima_10_min,
           coalesce(s.alerta = p.tipo, false) as alertando,
           a.aberto_em, a.ultimo_aviso_em, (a.tenant_id is not null and a.fechado_em is null) as aberto
      from pares p
      left join saude s on s.tenant_id = p.tenant_id
      left join public.whatsapp_alertas a on a.tenant_id = p.tenant_id and a.tipo = p.tipo
  loop
    v_fase := null;
    if r.aberto and (not r.na_lista or r.status_conexao is distinct from 'connected') then
      -- saiu da lista (arquivada/QA) ou a conexão não está 'connected': fecha sem aviso
      -- (o atraso não depende da conexão; sem isto ele ficaria aberto)
      update public.whatsapp_alertas set fechado_em = v_agora where tenant_id = r.tenant_id and tipo = r.tipo;
    elsif r.alertando and not r.aberto then
      if r.status_conexao = 'connected' then
        insert into public.whatsapp_alertas (tenant_id, tipo, aberto_em, ultimo_aviso_em, fechado_em)
        values (r.tenant_id, r.tipo, v_agora, v_agora, null)
        on conflict (tenant_id, tipo) do update
          set aberto_em = excluded.aberto_em, ultimo_aviso_em = excluded.ultimo_aviso_em, fechado_em = null;
        v_fase := 'abriu';
      end if;
    elsif r.alertando and r.ultimo_aviso_em <= v_agora - interval '2 hours' then
      update public.whatsapp_alertas set ultimo_aviso_em = v_agora
       where tenant_id = r.tenant_id and tipo = r.tipo;
      v_fase := 'continua';
    elsif not r.alertando and r.aberto then
      if (r.tipo = 'atraso' and r.recebidas > 0 and r.acima_10_min = 0)
         or (r.tipo = 'sem_mensagem' and r.ultima_recebida > r.aberto_em) then
        update public.whatsapp_alertas set fechado_em = v_agora where tenant_id = r.tenant_id and tipo = r.tipo;
        v_fase := 'normalizou';
      end if;
      -- sem evidência: fica aberto em silêncio
    end if;

    if v_fase is not null then
      insert into public.notifications (tenant_id, recipient_user_id, kind, title, body, meta)
      select r.tenant_id, pa.user_id, 'whatsapp_saude',
             case v_fase
               when 'normalizou' then 'WhatsApp voltou ao normal: '
               when 'continua'   then case r.tipo when 'atraso' then 'WhatsApp ainda com atraso: ' else 'WhatsApp ainda sem mensagens: ' end
               else                   case r.tipo when 'atraso' then 'WhatsApp com atraso: ' else 'WhatsApp sem mensagens: ' end
             end || r.empresa,
             case
               when v_fase = 'normalizou' and r.tipo = 'atraso' then 'As mensagens dos clientes voltaram a chegar sem atraso.'
               when v_fase = 'normalizou' then 'Mensagens de clientes voltaram a chegar.'
               when r.tipo = 'atraso' then 'Mensagens dos clientes estão chegando com mais de 10 minutos de atraso.'
               else 'Conectado, mas nenhuma mensagem de cliente chegou nas últimas 3 horas em horário comercial.'
             end,
             jsonb_build_object('tipo', r.tipo, 'fase', v_fase)
        from public.platform_admins pa
       where not pa.is_qa;
      get diagnostics v_k = row_count;
      v_n := v_n + v_k;
    end if;
  end loop;

  return v_n;
end;
$function$;

revoke all on function public.avisar_saude_whatsapp(timestamptz) from public, anon, authenticated;

-- 4 · o job ---------------------------------------------------------------------------------
select cron.unschedule('avisar_saude_whatsapp')
 where exists (select 1 from cron.job where jobname = 'avisar_saude_whatsapp');

select cron.schedule('avisar_saude_whatsapp', '*/10 * * * *', 'select public.avisar_saude_whatsapp()');
