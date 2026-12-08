-- ============================================================================
-- Insights · conversa do período = conversa com mensagem do CLIENTE no período
-- ============================================================================
-- Achado na fumaça da insights-generate v1 (11/11): insight_metricas e
-- insight_amostra só contavam conversa com last_message_at DENTRO do período.
-- O trigger update_conversation_last_message grava last_message_at = now() a
-- cada mensagem, e o período termina ontem: conversa que teve mensagem do
-- cliente no período mas seguiu até hoje ficava de fora (as mais ativas). A
-- amostra já exigia mensagem do cliente no período; agora é SÓ isso que decide,
-- nos três lugares: insight_amostra (candidatas), insight_metricas
-- (conversas_no_periodo e as conversas de cada vendedor).
--
-- NÃO É ADITIVA: SUBSTITUI insight_metricas e insight_amostra.
-- BACKUP = 20261111220000_insights_ia.sql:241-347 (insight_metricas, md5(prosrc)
-- bcc46e74…) e :358-438 (insight_amostra, e7fc0255…), conferidos no banco em
-- 11/11. Voltar = reaplicar esses blocos. Assinaturas, DEFINER, só service_role,
-- grants e o resto do corpo iguais. Os report_* não mudam.
-- ============================================================================

create or replace function public.insight_metricas(p_tenant_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ini timestamptz;
  v_fim timestamptz;
  v_r   jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_tenant_id is null or p_from is null or p_to is null then
    raise exception 'invalid_input: informe empresa e período' using errcode = '22023';
  end if;
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;

  with
  conv as (
    select c.assigned_user_id as uid, count(*)::int as conversas,
           round(avg(extract(epoch from (c.human_first_reply_at - c.handoff_at)) / 60.0)
                 filter (where c.handoff_at is not null and c.human_first_reply_at > c.handoff_at))::int as primeira_resposta_min
      from public.conversations c
     where c.tenant_id = p_tenant_id and c.assigned_user_id is not null
       and exists (
         select 1 from public.messages m
          where m.tenant_id = p_tenant_id and m.conversation_id = c.id and m.from_type = 'user'
            and m.created_at >= v_ini and m.created_at < v_fim)
     group by 1
  ),
  gan as (
    select x.uid, count(*)::int as ganhos, coalesce(sum(x.value), 0) as receita
      from (
        select distinct on (d.id) c.assigned_user_id as uid, d.id, d.value
          from public.deals d
          join public.conversations c on c.contact_id = d.contact_id and c.tenant_id = d.tenant_id
         where d.tenant_id = p_tenant_id and d.won_at >= v_ini and d.won_at < v_fim
           and c.assigned_user_id is not null
         order by d.id, c.last_message_at desc nulls last
      ) x
     group by 1
  ),
  vend as (
    select coalesce(conv.uid, gan.uid) as uid, coalesce(conv.conversas, 0) as conversas,
           coalesce(gan.ganhos, 0) as ganhos, coalesce(gan.receita, 0) as receita, conv.primeira_resposta_min
      from conv full join gan on gan.uid = conv.uid
  )
  select jsonb_build_object(
    'periodo', jsonb_build_object('de', p_from, 'ate', p_to),
    'geral', (select to_jsonb(o) from public.report_overview(p_tenant_id, p_from, p_to) o),
    'conversas_no_periodo', (
      select count(*)::int from public.conversations c
       where c.tenant_id = p_tenant_id
         and exists (
           select 1 from public.messages m
            where m.tenant_id = p_tenant_id and m.conversation_id = c.id and m.from_type = 'user'
              and m.created_at >= v_ini and m.created_at < v_fim)),
    'canais', coalesce((
      select jsonb_agg(jsonb_build_object('canal', coalesce(c.source, 'sem canal'), 'leads', c.leads, 'ganhos', c.won, 'conversao', c.conversion_rate) order by c.leads desc)
        from public.report_leads_by_channel(p_tenant_id, p_from, p_to) c), '[]'::jsonb),
    'funil', coalesce((
      select jsonb_agg(jsonb_build_object('etapa', f.stage_name, 'negocios_agora', f.deals_now, 'entraram', f.entered, 'horas_media', f.avg_hours_in_stage) order by f.position)
        from public.report_funnel(p_tenant_id, p_from, p_to) f), '[]'::jsonb),
    'motivos_perda', coalesce((
      select jsonb_agg(jsonb_build_object('motivo', x.label, 'perdidos', x.n) order by x.n desc, x.label)
        from (
          select coalesce(r.label, 'sem motivo') as label, count(*)::int as n
            from public.deals d
            left join public.deal_lost_reasons r on r.id = d.lost_reason_id and r.tenant_id = d.tenant_id
           where d.tenant_id = p_tenant_id and d.lost_at >= v_ini and d.lost_at < v_fim
             and coalesce(r.system_key, '') <> 'contato_apagado'
           group by 1
        ) x), '[]'::jsonb),
    'ia', jsonb_build_object(
      'conversas_com_falha', (
        select count(distinct q.conversation_id)::int from public.nina_processing_queue q
         where q.tenant_id = p_tenant_id and q.status = 'failed' and q.updated_at >= v_ini and q.updated_at < v_fim),
      'transferidas_para_humano', (
        select count(*)::int from public.conversations c
         where c.tenant_id = p_tenant_id and c.handoff_at >= v_ini and c.handoff_at < v_fim),
      'decisoes_de_etapa', (
        select count(*)::int from public.nina_stage_decision_log l
         where l.tenant_id = p_tenant_id and l.created_at >= v_ini and l.created_at < v_fim),
      'etapas_movidas', (
        select count(*)::int from public.nina_stage_decision_log l
         where l.tenant_id = p_tenant_id and l.created_at >= v_ini and l.created_at < v_fim and l.moved),
      'confianca_media', (
        select round(avg(l.confidence))::int from public.nina_stage_decision_log l
         where l.tenant_id = p_tenant_id and l.created_at >= v_ini and l.created_at < v_fim)),
    'vendedores', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', v.uid, 'nome', coalesce(nullif(btrim(p.full_name), ''), 'Sem nome'),
               'conversas', v.conversas, 'ganhos', v.ganhos, 'receita', v.receita,
               'primeira_resposta_min', v.primeira_resposta_min)
             order by v.ganhos desc, v.conversas desc, v.uid)
        from vend v
        join public.tenant_members tm on tm.tenant_id = p_tenant_id and tm.user_id = v.uid
        left join public.profiles p on p.user_id = v.uid), '[]'::jsonb),
    'catalogo', (
      select jsonb_build_object(
               'ativos', count(*) filter (where pr.active)::int,
               'ativos_sem_preco', count(*) filter (where pr.active and pr.price is null)::int,
               'ativos_sem_estoque', count(*) filter (where pr.active and pr.stock = 0)::int)
        from public.products pr where pr.tenant_id = p_tenant_id)
  ) into v_r;
  return v_r;
end;
$$;

revoke all on function public.insight_metricas(uuid, date, date) from public, anon, authenticated;
grant execute on function public.insight_metricas(uuid, date, date) to service_role;

create or replace function public.insight_amostra(p_tenant_id uuid, p_from date, p_to date, p_limite int default 150)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ini timestamptz;
  v_fim timestamptz;
  v_r   jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_tenant_id is null or p_from is null or p_to is null then
    raise exception 'invalid_input: informe empresa e período' using errcode = '22023';
  end if;
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;

  with cand as (
    select c.id, c.last_message_at, ct.name, ct.call_name, ct.phone_number, ct.email,
           s.title as etapa, r.label as motivo,
           case
             when d.lost_at >= v_ini and d.lost_at < v_fim then 1
             when d.won_at >= v_ini and d.won_at < v_fim then 2
             when exists (
               select 1 from public.nina_processing_queue q
                where q.tenant_id = p_tenant_id and q.conversation_id = c.id and q.status = 'failed'
                  and q.updated_at >= v_ini and q.updated_at < v_fim) then 3
             when c.status = 'human' then 4
             else 5
           end as prioridade
      from public.conversations c
      join public.contacts ct on ct.id = c.contact_id and ct.tenant_id = c.tenant_id and ct.deleted_at is null
      -- o negócio que explica a conversa: perdido no período, senão ganho no período,
      -- senão o mais recente (o contato pode ter mais de um)
      left join lateral (
        select d.* from public.deals d
         where d.tenant_id = c.tenant_id and d.contact_id = c.contact_id
         order by (d.lost_at >= v_ini and d.lost_at < v_fim) desc nulls last,
                  (d.won_at >= v_ini and d.won_at < v_fim) desc nulls last,
                  d.created_at desc, d.id
         limit 1) d on true
      left join public.deal_lost_reasons r on r.id = d.lost_reason_id and r.tenant_id = d.tenant_id
      left join public.pipeline_stages s on s.id = d.stage_id and s.tenant_id = d.tenant_id
     where c.tenant_id = p_tenant_id
       and exists (
         select 1 from public.messages m
          where m.tenant_id = p_tenant_id and m.conversation_id = c.id and m.from_type = 'user'
            and m.created_at >= v_ini and m.created_at < v_fim)
  ),
  escolhidas as (
    select * from cand
     order by prioridade, last_message_at desc, id
     limit least(greatest(coalesce(p_limite, 150), 1), 150)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'conversation_id', e.id,
           'grupo', case e.prioridade when 1 then 'perdida' when 2 then 'ganha' when 3 then 'falha_ia' when 4 then 'humano' else 'outra' end,
           'etapa', e.etapa,
           'motivo_perda', e.motivo,
           'nome', e.name, 'apelido', e.call_name, 'telefone', e.phone_number, 'email', e.email,
           'mensagens', coalesce((
             select jsonb_agg(jsonb_build_object('de', m.from_type, 'texto', left(m.content, 300)) order by m.created_at)
               from (
                 select m.from_type, m.content, m.created_at from public.messages m
                  where m.tenant_id = p_tenant_id and m.conversation_id = e.id
                    and coalesce(btrim(m.content), '') <> '' and m.created_at < v_fim
                  order by m.created_at desc limit 20
               ) m), '[]'::jsonb))
         order by e.prioridade, e.last_message_at desc, e.id), '[]'::jsonb)
    into v_r
    from escolhidas e;
  return v_r;
end;
$$;

revoke all on function public.insight_amostra(uuid, date, date, int) from public, anon, authenticated;
grant execute on function public.insight_amostra(uuid, date, date, int) to service_role;
