-- relatorio_periodo: ticket médio = receita ÷ vendas COM valor (tech lead, 11/11) — o número tem
-- de fechar com o que a tela mostra (receita e vendas). Antes vinha da `report_overview.avg_ticket`
-- (média dos valores não nulos, contando valor 0), que não fechava com receita ÷ vendas quando há
-- venda sem valor. O resumo ganha `vendas_com_valor` (ganhos no período com value > 0; nulo ou 0 =
-- sem valor, a regra `semValor` da tela). `receita` continua a da `dashboard_resumo` (soma do valor
-- dos ganhos do período). Mesma assinatura e o resto igual.
--
-- Definição de antes: migration 20261112000000_relatorio_periodo.sql (md5 no banco em 11/11:
-- 2b36400cadac557c3964a5f573093629). Para voltar: reaplicar o `create or replace` de lá.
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
      (select round(avg(extract(epoch from (cv.human_first_reply_at - cv.handoff_at)) / 60.0)::numeric, 1)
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
