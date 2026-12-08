-- ============================================================================
-- 1ª resposta: o ciclo começa quando o lead está esperando, e só depois que a
-- resposta pelo celular passou a ser gravada (tech lead, 17/11)
-- ============================================================================
-- Achado na Cliente A (id-22): vendedora com "1ª resposta 17 d 15 h". A conta era
-- `human_first_reply_at - handoff_at`. Os handoffs foram carimbados em lote em
-- 22/10 e 27/10, e a mensagem enviada pelo celular da clínica só é gravada desde
-- 11/11 20:15 (1ª `metadata.origem = 'celular'`). A "1ª resposta" era a primeira
-- mensagem do celular GRAVADA, semanas depois da resposta de verdade.
--
-- Regra única, em `inicio_da_primeira_resposta(tenant, conversa)`:
--   início = handoff_at, se a última mensagem até o handoff é do lead (ele já
--            esperava); senão, a 1ª mensagem do lead depois do handoff e até a
--            resposta; sem nenhuma das duas, NULL (a equipe puxou a conversa:
--            não é tempo de resposta).
--   corte  = 1ª mensagem com metadata.origem = 'celular' do tenant; sem nenhuma,
--            tenants.onboarding_completed_at. Início antes do corte -> NULL
--            (a resposta pelo celular podia não estar gravada).
-- NULL = o ciclo não entra na média (avg ignora NULL).
--
-- Leitores que passam a usar a regra (troca só a expressão do tempo; o resto do
-- corpo, assinaturas, DEFINER e grants iguais):
--   relatorio_periodo  (antes: 20261112001000_relatorio_periodo_ticket_com_valor.sql,
--                       md5(prosrc) no banco em 17/11 c46f5113d163e6aae543bbcdd1576e75)
--   insight_metricas   (antes: 20261111230000_insights_conversa_pela_mensagem_do_cliente.sql:20-133,
--                       md5(prosrc) no banco em 17/11 588ae55b0faab9d52ea7db5eab821359)
-- Voltar = reaplicar os dois blocos de antes e `drop function inicio_da_primeira_resposta`.
--
-- A função nova é SECURITY INVOKER e sem grant para public/anon/authenticated:
-- só as duas DEFINER acima a chamam (rodam como o dono). Toda leitura filtra
-- tenant_id = p_tenant_id. Não alcança report_overview.avg_first_response_seconds
-- (fora do pedido).
-- ============================================================================

create or replace function public.inicio_da_primeira_resposta(p_tenant_id uuid, p_conversation_id uuid)
returns timestamptz
language sql
stable
set search_path = public
as $$
  select x.inicio
    from public.conversations c
   cross join lateral (
     select case
       when (select m.from_type::text from public.messages m
              where m.tenant_id = c.tenant_id and m.conversation_id = c.id and m.created_at <= c.handoff_at
              order by m.created_at desc limit 1) = 'user' then c.handoff_at
       else (select min(m.created_at) from public.messages m
              where m.tenant_id = c.tenant_id and m.conversation_id = c.id and m.from_type = 'user'
                and m.created_at > c.handoff_at and m.created_at <= c.human_first_reply_at)
     end as inicio) x
   where c.tenant_id = p_tenant_id and c.id = p_conversation_id
     and c.handoff_at is not null and c.human_first_reply_at is not null
     and x.inicio >= coalesce(
           (select min(m.created_at) from public.messages m
             where m.tenant_id = p_tenant_id and m.from_type = 'human' and m.metadata->>'origem' = 'celular'),
           (select t.onboarding_completed_at from public.tenants t where t.id = p_tenant_id));
$$;

revoke all on function public.inicio_da_primeira_resposta(uuid, uuid) from public, anon, authenticated;
grant execute on function public.inicio_da_primeira_resposta(uuid, uuid) to service_role;

comment on function public.inicio_da_primeira_resposta(uuid, uuid) is
  'Início do ciclo da 1ª resposta humana: handoff_at se o lead já esperava; senão a 1ª mensagem do lead entre o handoff e a resposta; NULL se nenhuma das duas ou se o início é anterior à 1ª mensagem do celular do tenant (sem ela, onboarding_completed_at). Fonte única de relatorio_periodo e insight_metricas.';

-- relatorio_periodo: igual a 20261112001000, só o tempo da 1ª resposta muda.
create or replace function public.relatorio_periodo(p_tenant_id uuid, p_from date default null, p_to date default null)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_ve_tudo boolean;
  v_ini timestamptz;
  v_fim timestamptz;
  v_tz text;
  v_hoje date;
  v_preset text;
  v_eu uuid;
  v_resumo jsonb;
  v_funil jsonb;
  v_trafego jsonb;
  v_vendedores jsonb;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  v_ve_tudo := public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'viewer']::tenant_role[]);
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;

  -- Vendedores (todos para quem vê tudo; o agent só a própria linha).
  select tm.id into v_eu from public.team_members tm where tm.tenant_id = p_tenant_id and tm.user_id = auth.uid();
  with mov as (
    select tm.id, tm.name, tm.status,
      (select count(*)::int from public.conversations cv
        where cv.tenant_id = p_tenant_id and cv.assigned_user_id = tm.id and cv.human_first_reply_at is not null
          and (v_ini is null or cv.human_first_reply_at >= v_ini) and (v_fim is null or cv.human_first_reply_at < v_fim)) conversas,
      (select round(avg(extract(epoch from (cv.human_first_reply_at - public.inicio_da_primeira_resposta(p_tenant_id, cv.id))) / 60.0)::numeric, 1)
         from public.conversations cv
        where cv.tenant_id = p_tenant_id and cv.assigned_user_id = tm.id
          and cv.human_first_reply_at is not null and cv.handoff_at is not null
          and (v_ini is null or cv.human_first_reply_at >= v_ini) and (v_fim is null or cv.human_first_reply_at < v_fim)) primeira_resposta_min,
      (select count(*)::int from public.deals d
        where d.tenant_id = p_tenant_id and d.owner_id = tm.id and d.won_at is not null
          and (v_ini is null or d.won_at >= v_ini) and (v_fim is null or d.won_at < v_fim)) vendas,
      (select coalesce(sum(d.value), 0) from public.deals d
        where d.tenant_id = p_tenant_id and d.owner_id = tm.id and d.won_at is not null
          and (v_ini is null or d.won_at >= v_ini) and (v_fim is null or d.won_at < v_fim)) receita,
      (select case when count(*) = 0 then 0::numeric else round(count(*) filter (where d.won_at is not null) * 100.0 / count(*), 2) end
         from public.deals d
        where d.tenant_id = p_tenant_id and d.owner_id = tm.id
          and (v_ini is null or d.created_at >= v_ini) and (v_fim is null or d.created_at < v_fim)) conversao
      from public.team_members tm
     where tm.tenant_id = p_tenant_id
       and (v_ve_tudo or tm.id = v_eu)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'team_member_id', m.id, 'nome', m.name, 'conversas', m.conversas, 'vendas', m.vendas,
           'receita', m.receita, 'conversao', m.conversao, 'primeira_resposta_min', m.primeira_resposta_min)
           order by m.receita desc, m.vendas desc, m.name), '[]'::jsonb)
    into v_vendedores
    from mov m
   where m.status::text <> 'disabled' or m.conversas > 0 or m.vendas > 0 or m.id = v_eu;

  if not v_ve_tudo then
    return jsonb_build_object('resumo', null, 'funil', null, 'trafego', null, 'vendedores', v_vendedores);
  end if;

  -- Resumo: report_overview + receita da dashboard_resumo + tempo médio no funil.
  select jsonb_build_object(
           'leads', o.new_leads, 'vendas', o.won, 'receita', dr.receita, 'perdas', o.lost,
           'conversao', o.conversion_rate,
           -- ticket = receita ÷ vendas COM valor (> 0; nulo ou 0 = sem valor, como `semValor` da tela),
           -- para fechar com os dois números que a tela mostra. Sem nenhuma venda com valor: null.
           'vendas_com_valor', vv.n,
           'ticket_medio', case when vv.n > 0 then round(dr.receita / vv.n, 2) end,
           'tempo_medio_funil_horas', (
             select round((avg(extract(epoch from (coalesce(d.won_at, d.lost_at) - d.created_at))) / 3600.0)::numeric, 2)
               from public.deals d
               left join public.deal_lost_reasons r on r.id = d.lost_reason_id and r.tenant_id = d.tenant_id
              where d.tenant_id = p_tenant_id
                and (d.won_at is not null or (d.lost_at is not null and coalesce(r.system_key, '') <> 'contato_apagado'))
                and (v_ini is null or coalesce(d.won_at, d.lost_at) >= v_ini)
                and (v_fim is null or coalesce(d.won_at, d.lost_at) < v_fim)))
    into v_resumo
    from public.report_overview(p_tenant_id, p_from, p_to) o
   cross join public.dashboard_resumo(p_tenant_id, p_from, p_to) dr
   cross join (select count(*)::int n from public.deals d
                where d.tenant_id = p_tenant_id and d.won_at is not null and d.value > 0
                  and (v_ini is null or d.won_at >= v_ini) and (v_fim is null or d.won_at < v_fim)) vv;

  -- Funil: report_funnel + a etapa com maior tempo médio.
  select jsonb_build_object(
           'etapas', coalesce(jsonb_agg(jsonb_build_object('etapa_id', f.stage_id, 'etapa', f.stage_name, 'posicao', f.position,
                       'negocios_agora', f.deals_now, 'entraram', f.entered, 'horas_media', f.avg_hours_in_stage) order by f.position), '[]'::jsonb),
           'maior_tempo', (select jsonb_build_object('etapa_id', g.stage_id, 'etapa', g.stage_name, 'horas', g.avg_hours_in_stage)
                             from public.report_funnel(p_tenant_id, p_from, p_to) g
                            where g.avg_hours_in_stage is not null
                            order by g.avg_hours_in_stage desc, g.position limit 1))
    into v_funil
    from public.report_funnel(p_tenant_id, p_from, p_to) f;

  -- Tráfego: a janela da Meta que cobre o período.
  select coalesce(ns.timezone, 'America/Sao_Paulo') into v_tz from public.nina_settings ns where ns.tenant_id = p_tenant_id;
  v_hoje := (now() at time zone coalesce(v_tz, 'America/Sao_Paulo'))::date;
  v_preset := case
    when p_from is null or p_to is null then 'maximum'
    when p_from = v_hoje and p_to = v_hoje then 'today'
    when p_to - p_from + 1 <= 7 then 'last_7d'
    when p_to - p_from + 1 <= 14 then 'last_14d'
    when p_to - p_from + 1 <= 30 then 'last_30d'
    when p_to - p_from + 1 <= 90 then 'last_90d'
    else 'maximum' end;

  with camp as (
    select w.campaign_id, coalesce(mc.name, w.campaign_id) nome, coalesce(w.spend, 0) investimento, w.leads,
           w.date_start, w.date_stop
      from public.meta_campaign_window_insights w
      join public.tenant_ad_accounts a on a.tenant_id = w.tenant_id and a.ad_account_id = w.ad_account_id and a.disconnected_at is null
      left join public.meta_campaigns mc on mc.tenant_id = w.tenant_id and mc.ad_account_id = w.ad_account_id and mc.campaign_id = w.campaign_id
     where w.tenant_id = p_tenant_id and w.date_preset = v_preset
  )
  select jsonb_build_object(
    'janela', jsonb_build_object('preset', v_preset, 'date_start', (select min(c.date_start) from camp c), 'date_stop', (select max(c.date_stop) from camp c)),
    'total', (select jsonb_build_object('investimento', coalesce(sum(c.investimento), 0), 'leads', coalesce(sum(c.leads), 0),
                       'custo_por_lead', case when coalesce(sum(c.leads), 0) > 0 then round(sum(c.investimento) / sum(c.leads), 2) end) from camp c),
    'campanhas', coalesce((select jsonb_agg(jsonb_build_object('campanha_id', c.campaign_id, 'campanha', c.nome, 'investimento', c.investimento,
                       'leads', c.leads, 'custo_por_lead', case when coalesce(c.leads, 0) > 0 then round(c.investimento / c.leads, 2) end)
                       order by c.investimento desc, c.nome) from camp c), '[]'::jsonb),
    'canais', coalesce((select jsonb_agg(jsonb_build_object('canal', ch.source, 'leads', ch.leads, 'vendas', ch.won, 'conversao', ch.conversion_rate)
                       order by ch.leads desc, ch.source) from public.report_leads_by_channel(p_tenant_id, p_from, p_to) ch), '[]'::jsonb),
    'links', coalesce((select jsonb_agg(jsonb_build_object('link_id', l.tracking_link_id, 'nome', l.name, 'canal', l.channel, 'campanha', l.campaign_name,
                       'cliques', l.clicks, 'contatos', l.contacts, 'vendas', l.deals_won, 'receita', l.revenue)
                       order by l.contacts desc, l.clicks desc, l.name) from public.tracking_links_report(p_tenant_id, p_from, p_to, null) l), '[]'::jsonb)
  ) into v_trafego;

  return jsonb_build_object('resumo', v_resumo, 'funil', v_funil, 'trafego', v_trafego, 'vendedores', v_vendedores);
end;
$function$;

revoke all on function public.relatorio_periodo(uuid, date, date) from public, anon;
grant execute on function public.relatorio_periodo(uuid, date, date) to authenticated, service_role;

-- insight_metricas: igual a 20261111230000:20-133, só o tempo da 1ª resposta muda.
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
           round(avg(extract(epoch from (c.human_first_reply_at - public.inicio_da_primeira_resposta(p_tenant_id, c.id))) / 60.0)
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
