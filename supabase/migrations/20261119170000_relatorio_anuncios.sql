-- e73 (19/11): relatorio por CAMPANHA e por ANUNCIO, pedido da cliente.
--
-- Hoje relatorio_periodo usa source e o gasto da Meta (por campanha), mas nao o ad_id do
-- negocio; insight_metricas so usa source. Aqui:
--   - relatorio_anuncios_dados (INTERNA, sem EXECUTE para ninguem alem do dono): a regra
--     UNICA, usada pela RPC da tela e pelo insight_metricas (que roda com service_role e por
--     isso nao pode passar pela checagem de membro);
--   - relatorio_anuncios (tela): checagem de membro como relatorio_periodo; agent recebe null;
--   - insight_metricas: + `anuncios` { melhores, piores } (3 e 3) para a analise da IA citar.
--
-- Regras (decisao da usuaria em 19/11):
--   - leads = negocios CRIADOS no periodo (janela_do_tenant, fuso da empresa). Com ad_id =
--     de anuncio; sem ad_id = linha "Sem anuncio";
--   - passados para humano, ganhos e valor ganho sao do MESMO grupo (os leads do periodo):
--     humano = alguma conversa do contato com handoff_at >= criacao do negocio; ganho = won_at
--     preenchido; valor ganho = soma de value dos ganhos;
--   - nome do anuncio: a regra do anuncios_dos_negocios (meta_ads pelo par empresa + ad_id, a
--     sincronizacao mais recente que nao esteja vazia); sem nome = "Anúncio sem nome (…<ultimos
--     6 do ad_id>)";
--   - campanha: campaign_id do anuncio em meta_ads (sincronizacao mais recente com campanha) e
--     o nome em meta_campaigns; sem campaign_id, deals.ad_campaign_name (lead de formulario);
--     sem nenhum, "Sem campanha". Os leads da Evolution nao trazem campanha no negocio.
--   - gasto: SO POR CAMPANHA (nao ha gasto por anuncio sincronizado), na MESMA janela da Meta
--     que relatorio_periodo escolhe (today/last_7d/14d/30d/90d/maximum); contas desligadas
--     ficam de fora. `janela` vem preenchida sempre que houver linha de gasto;
--   - custo por lead = gasto / leads e retorno = valor ganho / gasto: NULL quando gasto = 0
--     ou leads = 0 (nunca divisao por zero);
--   - por campanha, `leads_sem_nome_de_anuncio` para a tela avisar "ligue a conta de anuncios".
-- SECURITY DEFINER ignora a RLS: toda leitura filtra tenant_id = p_tenant_id explicito.
-- Teste: supabase/tests/relatorio_anuncios.sql

create or replace function public.relatorio_anuncios_dados(p_tenant_id uuid, p_from date, p_to date)
 returns jsonb
 language plpgsql
 stable
 set search_path to 'public'
as $function$
declare
  v_ini timestamptz;
  v_fim timestamptz;
  v_tz text;
  v_hoje date;
  v_preset text;
  v_r jsonb;
begin
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;
  select coalesce(ns.timezone, 'America/Sao_Paulo') into v_tz from public.nina_settings ns where ns.tenant_id = p_tenant_id;
  v_hoje := (now() at time zone coalesce(v_tz, 'America/Sao_Paulo'))::date;
  -- A MESMA escolha de janela do relatorio_periodo.
  v_preset := case
    when p_from is null or p_to is null then 'maximum'
    when p_from = v_hoje and p_to = v_hoje then 'today'
    when p_to - p_from + 1 <= 7 then 'last_7d'
    when p_to - p_from + 1 <= 14 then 'last_14d'
    when p_to - p_from + 1 <= 30 then 'last_30d'
    when p_to - p_from + 1 <= 90 then 'last_90d'
    else 'maximum' end;

  with
  base as (
    select d.id, d.ad_id, d.won_at is not null as ganho, coalesce(d.value, 0) as valor,
           nullif(btrim(d.ad_campaign_name), '') as campanha_do_negocio,
           exists (select 1 from public.conversations c
                    where c.tenant_id = p_tenant_id and c.contact_id = d.contact_id
                      and c.handoff_at is not null and c.handoff_at >= d.created_at) as humano
      from public.deals d
     where d.tenant_id = p_tenant_id
       and (v_ini is null or d.created_at >= v_ini)
       and (v_fim is null or d.created_at < v_fim)
  ),
  com_ad as (
    select b.*,
           (select nullif(btrim(a.name), '') from public.meta_ads a
             where a.tenant_id = p_tenant_id and a.ad_id = b.ad_id and nullif(btrim(a.name), '') is not null
             order by a.synced_at desc, a.id limit 1) as anuncio_nome,
           (select a.campaign_id from public.meta_ads a
             where a.tenant_id = p_tenant_id and a.ad_id = b.ad_id and a.campaign_id is not null
             order by a.synced_at desc, a.id limit 1) as campanha_id
      from base b
     where b.ad_id is not null
  ),
  com_chave as (
    select c.*, coalesce('id:' || c.campanha_id, 'nome:' || c.campanha_do_negocio, 'sem') as chave from com_ad c
  ),
  gasto as (
    select w.campaign_id, sum(coalesce(w.spend, 0)) as gasto, min(w.date_start) as ds, max(w.date_stop) as de
      from public.meta_campaign_window_insights w
      join public.tenant_ad_accounts t
        on t.tenant_id = w.tenant_id and t.ad_account_id = w.ad_account_id and t.disconnected_at is null
     where w.tenant_id = p_tenant_id and w.date_preset = v_preset
     group by w.campaign_id
  ),
  por_anuncio as (
    select k.chave, k.ad_id, max(k.anuncio_nome) as anuncio_nome,
           count(*)::int as leads, count(*) filter (where k.humano)::int as humano,
           count(*) filter (where k.ganho)::int as ganhos,
           coalesce(sum(k.valor) filter (where k.ganho), 0) as valor_ganho
      from com_chave k
     group by k.chave, k.ad_id
  ),
  chaves as (
    select distinct k.chave, k.campanha_id, k.campanha_do_negocio from com_chave k
    union
    select 'id:' || g.campaign_id, g.campaign_id, null from gasto g where g.gasto > 0
  ),
  campanhas as (
    select ch.chave, ch.campanha_id,
           case
             when ch.campanha_id is not null then coalesce(
               (select nullif(btrim(mc.name), '') from public.meta_campaigns mc
                 where mc.tenant_id = p_tenant_id and mc.campaign_id = ch.campanha_id and nullif(btrim(mc.name), '') is not null
                 order by mc.synced_at desc, mc.id limit 1),
               (select max(k.campanha_do_negocio) from com_chave k where k.chave = ch.chave),
               'Campanha sem nome (…' || right(ch.campanha_id, 6) || ')')
             when ch.chave like 'nome:%' then substr(ch.chave, 6)
             else 'Sem campanha' end as nome,
           (select g.gasto from gasto g where g.campaign_id = ch.campanha_id) as gasto,
           coalesce((select sum(p.leads) from por_anuncio p where p.chave = ch.chave), 0)::int as leads,
           coalesce((select sum(p.humano) from por_anuncio p where p.chave = ch.chave), 0)::int as humano,
           coalesce((select sum(p.ganhos) from por_anuncio p where p.chave = ch.chave), 0)::int as ganhos,
           coalesce((select sum(p.valor_ganho) from por_anuncio p where p.chave = ch.chave), 0) as valor_ganho,
           coalesce((select sum(p.leads) from por_anuncio p where p.chave = ch.chave and p.anuncio_nome is null), 0)::int as sem_nome
      from (select distinct on (chave) chave, campanha_id from chaves order by chave, campanha_id nulls last) ch
  )
  select jsonb_build_object(
    'janela', case when exists (select 1 from gasto)
                   then jsonb_build_object('preset', v_preset, 'date_start', (select min(g.ds) from gasto g), 'date_stop', (select max(g.de) from gasto g))
              end,
    'campanhas', coalesce((
      select jsonb_agg(jsonb_build_object(
               'campanha_id', c.campanha_id, 'campanha', c.nome, 'gasto', c.gasto,
               'leads', c.leads, 'passados_para_humano', c.humano, 'ganhos', c.ganhos, 'valor_ganho', c.valor_ganho,
               'custo_por_lead', case when coalesce(c.gasto, 0) > 0 and c.leads > 0 then round(c.gasto / c.leads, 2) end,
               'retorno', case when coalesce(c.gasto, 0) > 0 and c.leads > 0 then round(c.valor_ganho / c.gasto, 2) end,
               'leads_sem_nome_de_anuncio', c.sem_nome,
               'anuncios', coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'ad_id', p.ad_id,
                          'anuncio', coalesce(p.anuncio_nome, 'Anúncio sem nome (…' || right(p.ad_id, 6) || ')'),
                          'tem_nome', p.anuncio_nome is not null,
                          'leads', p.leads, 'passados_para_humano', p.humano, 'ganhos', p.ganhos, 'valor_ganho', p.valor_ganho)
                        order by p.leads desc, p.ganhos desc, p.ad_id)
                   from por_anuncio p where p.chave = c.chave), '[]'::jsonb))
             order by c.leads desc, c.gasto desc nulls last, c.nome)
        from campanhas c), '[]'::jsonb),
    'sem_anuncio', (
      select jsonb_build_object('leads', count(*)::int, 'passados_para_humano', count(*) filter (where b.humano)::int,
                                'ganhos', count(*) filter (where b.ganho)::int,
                                'valor_ganho', coalesce(sum(b.valor) filter (where b.ganho), 0))
        from base b where b.ad_id is null),
    'total', (
      select jsonb_build_object('leads', count(*)::int,
                                'leads_de_anuncio', count(*) filter (where b.ad_id is not null)::int,
                                'passados_para_humano', count(*) filter (where b.humano)::int,
                                'ganhos', count(*) filter (where b.ganho)::int,
                                'valor_ganho', coalesce(sum(b.valor) filter (where b.ganho), 0),
                                'gasto', (select sum(g.gasto) from gasto g))
        from base b)
  ) into v_r;
  return v_r;
end;
$function$;

revoke all on function public.relatorio_anuncios_dados(uuid, date, date) from public, anon, authenticated, service_role;

-- RPC da tela: membro da empresa (como relatorio_periodo); agent recebe os blocos nulos.
create or replace function public.relatorio_anuncios(p_tenant_id uuid, p_from date default null, p_to date default null)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'viewer']::tenant_role[]) then
    return jsonb_build_object('janela', null, 'campanhas', null, 'sem_anuncio', null, 'total', null);
  end if;
  return public.relatorio_anuncios_dados(p_tenant_id, p_from, p_to);
end;
$function$;

revoke all on function public.relatorio_anuncios(uuid, date, date) from public, anon;
grant execute on function public.relatorio_anuncios(uuid, date, date) to authenticated;

-- insight_metricas: o mesmo de 20261117233300 + `anuncios` (3 melhores e 3 piores do periodo).
create or replace function public.insight_metricas(p_tenant_id uuid, p_from date, p_to date)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_ini timestamptz;
  v_fim timestamptz;
  v_r   jsonb;
  v_corte timestamptz;
  v_anuncios jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_tenant_id is null or p_from is null or p_to is null then
    raise exception 'invalid_input: informe empresa e período' using errcode = '22023';
  end if;
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;
  v_corte := public.corte_da_primeira_resposta(p_tenant_id);

  -- e73: os anuncios do periodo (mesma regra da tela), melhores e piores por ganhos, valor e leads.
  with a as (
    select an->>'anuncio' as anuncio, c->>'campanha' as campanha, (an->>'leads')::int as leads,
           (an->>'passados_para_humano')::int as humano, (an->>'ganhos')::int as ganhos, (an->>'valor_ganho')::numeric as valor_ganho
      from jsonb_array_elements(public.relatorio_anuncios_dados(p_tenant_id, p_from, p_to)->'campanhas') c,
           jsonb_array_elements(c->'anuncios') an
  ),
  melhores as (
    select * from a order by ganhos desc, valor_ganho desc, leads desc, anuncio limit 3
  ),
  piores as (
    select * from a where (anuncio, campanha) not in (select m.anuncio, m.campanha from melhores m)
     order by ganhos asc, valor_ganho asc, leads desc, anuncio limit 3
  )
  select jsonb_build_object(
           'melhores', coalesce((select jsonb_agg(jsonb_build_object('anuncio', m.anuncio, 'campanha', m.campanha, 'leads', m.leads,
                         'passados_para_humano', m.humano, 'ganhos', m.ganhos, 'valor_ganho', m.valor_ganho)
                         order by m.ganhos desc, m.valor_ganho desc, m.leads desc, m.anuncio) from melhores m), '[]'::jsonb),
           'piores', coalesce((select jsonb_agg(jsonb_build_object('anuncio', p.anuncio, 'campanha', p.campanha, 'leads', p.leads,
                         'passados_para_humano', p.humano, 'ganhos', p.ganhos, 'valor_ganho', p.valor_ganho)
                         order by p.ganhos asc, p.valor_ganho asc, p.leads desc, p.anuncio) from piores p), '[]'::jsonb))
    into v_anuncios;

  with
  conv as (
    select c.assigned_user_id as uid, count(*)::int as conversas,
           round(avg(extract(epoch from (c.human_first_reply_at - public.inicio_da_primeira_resposta(p_tenant_id, c.id, v_corte))) / 60.0)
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
               'id', v.uid, 'nome', coalesce(nullif(btrim(tm.name), ''), 'Sem nome'),
               'conversas', v.conversas, 'ganhos', v.ganhos, 'receita', v.receita,
               'primeira_resposta_min', v.primeira_resposta_min)
             order by v.ganhos desc, v.conversas desc, v.uid)
        from vend v
        join public.team_members tm on tm.tenant_id = p_tenant_id and tm.id = v.uid), '[]'::jsonb),
    'catalogo', (
      select jsonb_build_object(
               'ativos', count(*) filter (where pr.active)::int,
               'ativos_sem_preco', count(*) filter (where pr.active and pr.price is null)::int,
               'ativos_sem_estoque', count(*) filter (where pr.active and pr.stock = 0)::int)
        from public.products pr where pr.tenant_id = p_tenant_id),
    'anuncios', v_anuncios
  ) into v_r;
  return v_r;
end;
$function$;
