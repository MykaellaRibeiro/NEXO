-- saude_whatsapp(p_horas): saúde do WhatsApp por empresa, só leitura, para a equipe Wolf (18/11).
--
-- Uma linha por empresa ativa e não QA (tenants.deleted_at null, is_qa false): provedor e status
-- da conexão (nina_settings), hora da última mensagem recebida de contato (from_type 'user'),
-- quantas chegaram nas últimas p_horas e o atraso de chegada (created_at menos a hora do
-- WhatsApp): mediano, máximo e quantas acima de 10 min.
--   Hora do WhatsApp = metadata->'raw'->>'messageTimestamp' (segundos; só até 10 dígitos) e,
--   sem ele, sent_at.
--   alerta = 'atraso'       houve mensagem com atraso > 10 min nas últimas 2 h (fixo, não p_horas);
--            'sem_mensagem' conexão connected, seg a sáb das 8h às 19h59 no fuso da empresa
--                           (nina_settings.timezone) e nenhuma mensagem de contato há mais de 3 h;
--                           empresa que nunca recebeu só se whatsapp_connected_at tem mais de 3 h.
--   Se valem os dois, sai 'atraso'.
-- Nunca devolve telefone, nome de contato, texto de mensagem, token ou chave.
--
-- Acesso: SECURITY DEFINER (lê todas as empresas), então a tranca é a 1a linha: só
-- is_platform_admin(), e a conta de QA da Wolf (is_platform_admin_qa) também leva 42501, como na
-- platform_tenant_health (D22), porque aqui só aparecem empresas que não são de QA.
-- p_horas nulo, < 1 ou > 720: 22023.
--
-- Plano (EXPLAIN ANALYZE 18/11, sem índice novo): 73 ms com 24 h, 100 ms com 72 h. A última
-- mensagem sai da própria janela (no mínimo 3 h, a do 'sem_mensagem'); sem mensagem na janela,
-- vem da mais recente por sent_at (messages_tenant_from_type_sent_at_idx). max(created_at) sem
-- janela percorria idx_messages_created_at inteiro para empresa sem mensagem (1,17 s).
-- Limitação aceita: fora da janela, a hora é a da mensagem com o sent_at mais recente.
--
-- Teste: supabase/tests/saude_whatsapp.sql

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
#variable_conflict use_column
declare
  v_agora timestamptz := now();
begin
  if not public.is_platform_admin() or public.is_platform_admin_qa() then
    raise exception 'papel_negado: so a equipe Wolf ve a saude do WhatsApp' using errcode = '42501';
  end if;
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

revoke all on function public.saude_whatsapp(int) from public, anon;
grant execute on function public.saude_whatsapp(int) to authenticated;
