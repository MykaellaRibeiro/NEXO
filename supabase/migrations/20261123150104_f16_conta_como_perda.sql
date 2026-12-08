-- F1.6 (Nexo Joias, frente F0): motivo de sistema que não conta como perda.
-- Autorizado pelo tech lead do Nexo em 19/11. MEXE EM COISA DO NEXO, nestes limites:
--   a) deal_lost_reasons.conta_como_perda boolean not null default true;
--   b) false SÓ onde system_key = 'contato_apagado' (sem isto as 19 linhas existentes passariam a
--      contar como perda e os relatórios do Nexo mudariam);
--   c) CHECKs: system_key aceita 'virou_candidata'; conta_como_perda é derivada da system_key
--      (false só para contato_apagado e virou_candidata). Proteção: authenticated tem UPDATE na
--      tabela e owner/admin editam motivo pela policy; sem a CHECK um dono mudaria os relatórios
--      da própria empresa. Coluna não dá para revogar com grant de tabela.
--   d) seed_tenant_defaults: só a linha do contato_apagado ganha conta_como_perda = false (as outras
--      duas recebem default = true, como hoje). Sem isto, empresa nexo nova nasceria com o
--      contato_apagado contando como perda (e a CHECK recusaria o seed).
--   e) set_tenant_edition (função do Joias, F1.2) cria o 'virou_candidata' (inativo, posição 98,
--      conta_como_perda = false) quando a edição vira 'joias'; backfill nas empresas joias que já
--      existem (as 2 de QA em 22/11). Nunca no seed das empresas nexo.
--   f) relatorio_periodo, insight_metricas, report_overview e report_funnel: a exclusão
--      `coalesce(r.system_key, '') <> 'contato_apagado'` vira `coalesce(r.conta_como_perda, true)`
--      (negócio sem motivo continua contando, pelo left join) e o `r.system_key = 'contato_apagado'`
--      do funil vira `r.conta_como_perda = false`. Corpo copiado da definição vigente em produção
--      (pg_get_functiondef, 22/11); nada mais muda neles. Não há 5º lugar: a dashboard_attention
--      perdeu o filtro em 20261119130000; delete_contact não muda.
--
-- Gatilhos de deal_lost_reasons: system_key_so_plataforma é BEFORE INSERT OR UPDATE OF system_key e
-- libera auth.uid() nulo (migration roda como postgres): (b) nem o dispara, (e) passa. set_updated_at
-- atualiza updated_at das linhas do (b).
-- deal_lost_reasons tinha 57 linhas em 22/11. lock_timeout de 5 s: se uma transação longa segurar a
-- tabela, a migration falha em vez de enfileirar as leituras dos clientes atrás dela.

set lock_timeout = '5s';

-- a) coluna (default constante: não regrava a tabela)
alter table public.deal_lost_reasons
  add column conta_como_perda boolean not null default true;

-- b) só o contato_apagado deixa de contar como perda
update public.deal_lost_reasons
   set conta_como_perda = false
 where system_key = 'contato_apagado';

-- c) CHECKs
alter table public.deal_lost_reasons drop constraint deal_lost_reasons_system_key_check;
alter table public.deal_lost_reasons add constraint deal_lost_reasons_system_key_check
  check (system_key is null or system_key = any (array['sem_resposta', 'sem_interesse', 'contato_apagado', 'virou_candidata']::text[]));

alter table public.deal_lost_reasons add constraint deal_lost_reasons_conta_como_perda_check
  check (conta_como_perda = (system_key is distinct from 'contato_apagado' and system_key is distinct from 'virou_candidata'));

-- d) seed: só a linha do contato_apagado muda
CREATE OR REPLACE FUNCTION public.seed_tenant_defaults(_tenant_id uuid, _user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF _tenant_id IS NULL THEN
    RETURN;
  END IF;

  IF _user_id IS NULL THEN
    RAISE NOTICE '[seed_tenant_defaults] tenant % PULADO: sem dono (created_by nulo e nenhum tenant_members). Confira docs/testes/verifica-seed.sql', _tenant_id;
    RETURN;
  END IF;

  -- 2.1 settings do tenant. F181 (17/11): IA DESLIGADA ate o activate_agent.
  IF NOT EXISTS (SELECT 1 FROM public.nina_settings WHERE tenant_id = _tenant_id) THEN
    INSERT INTO public.nina_settings (tenant_id, user_id, is_active, auto_response_enabled, whatsapp_verify_token)
    VALUES (_tenant_id, _user_id, false, false, encode(extensions.gen_random_bytes(24), 'hex'));
  END IF;

  -- 2.2 estagios do Kanban (D20: com `kind`)
  IF NOT EXISTS (
    SELECT 1 FROM public.pipeline_stages
     WHERE tenant_id = _tenant_id AND is_active = true
  ) THEN
    INSERT INTO public.pipeline_stages
      (tenant_id, user_id, title, color, position, is_system, is_active, is_ai_managed, ai_trigger_criteria, kind)
    VALUES
      (_tenant_id, _user_id, 'Novos Leads',     'border-blue-500',   0,   false, true, false,
       'Estágio inicial - todo novo contato começa aqui automaticamente', 'open'),
      (_tenant_id, _user_id, 'Em Qualificação', 'border-yellow-500', 1,   false, true, true,
       'Mover quando: lead responde mensagens, demonstra interesse inicial, faz perguntas sobre produto/serviço, ou menciona necessidade/problema que podemos resolver', 'open'),
      (_tenant_id, _user_id, 'Oportunidade',    'border-purple-500', 2,   false, true, true,
       'Mover quando: lead demonstra intenção de compra, pede preços/propostas/orçamentos, agenda reunião ou demonstração, ou confirma interesse em fechar negócio', 'open'),
      (_tenant_id, _user_id, 'Fechamento',      'border-orange-500', 3,   false, true, false,
       'Negociação final - requer intervenção humana para fechar o deal', 'open'),
      (_tenant_id, _user_id, 'Ganho',           'border-green-500',  100, true,  true, false,
       'Deal fechado com sucesso - cliente confirmou compra', 'won'),
      (_tenant_id, _user_id, 'Perdido',         'border-red-500',    101, true,  true, false,
       'Deal perdido - cliente desistiu ou escolheu concorrente', 'lost');
  END IF;

  -- 2.3 motivos de perda de fabrica (D21: + `contato_apagado`, inativo)
  INSERT INTO public.deal_lost_reasons (tenant_id, label, system_key, position, is_active, conta_como_perda)
  VALUES
    (_tenant_id, 'Sem resposta',    'sem_resposta',    0,  true,  default),
    (_tenant_id, 'Sem interesse',   'sem_interesse',   1,  true,  default),
    (_tenant_id, 'Contato apagado', 'contato_apagado', 99, false, false)
  ON CONFLICT (tenant_id, system_key) DO NOTHING;

  -- 2.4 horario por dia: os 7 dias sempre, seg-sex 09-18 aberto, sabado e
  -- domingo fechados.
  INSERT INTO public.nina_business_hours (tenant_id, weekday, opens_at, closes_at, is_closed)
  SELECT _tenant_id,
         d.weekday,
         CASE WHEN d.weekday BETWEEN 1 AND 5 THEN TIME '09:00' END,
         CASE WHEN d.weekday BETWEEN 1 AND 5 THEN TIME '18:00' END,
         NOT (d.weekday BETWEEN 1 AND 5)
  FROM generate_series(0, 6) AS d(weekday)
  ON CONFLICT (tenant_id, weekday) DO NOTHING;
END;
$function$;

-- e) set_tenant_edition cria o virou_candidata quando a edição vira joias
CREATE OR REPLACE FUNCTION public.set_tenant_edition(p_tenant_id uuid, p_edition text, p_has_resellers boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.plataforma_age_em(p_tenant_id) then
    raise exception 'forbidden: só a equipe Wolf marca a edição da empresa' using errcode = '42501';
  end if;
  if p_edition is null or p_edition not in ('nexo', 'joias') then
    raise exception 'invalid_input: edição tem de ser nexo ou joias' using errcode = '22023';
  end if;
  if p_has_resellers is null then
    raise exception 'invalid_input: informe se a empresa trabalha com revendedoras' using errcode = '22023';
  end if;
  update public.tenants
     set edition = p_edition,
         has_resellers = p_has_resellers,
         has_resellers_set_at = pg_catalog.now()
   where id = p_tenant_id;
  if not found then
    raise exception 'not_found: empresa não encontrada' using errcode = 'P0002';
  end if;
  -- F1.6: empresa joias tem o motivo de sistema `virou_candidata` (inativo: fora do modal de perda;
  -- não conta como perda). Só a REV5.3 (mark_as_candidate) usa. Empresa que volta a nexo fica com ele
  -- (motivo de fábrica não se apaga), inativo e sem uso.
  if p_edition = 'joias' then
    insert into public.deal_lost_reasons (tenant_id, label, system_key, position, is_active, conta_como_perda)
    values (p_tenant_id, 'Virou candidata', 'virou_candidata', 98, false, false)
    on conflict (tenant_id, system_key) do nothing;
  end if;
end;
$function$;

-- e) backfill: empresas joias que já existem
insert into public.deal_lost_reasons (tenant_id, label, system_key, position, is_active, conta_como_perda)
select t.id, 'Virou candidata', 'virou_candidata', 98, false, false
  from public.tenants t
 where t.edition = 'joias'
on conflict (tenant_id, system_key) do nothing;

do $$
declare
  v_sem int;
  v_fora int;
begin
  select count(*) into v_sem
    from public.tenants t
   where t.edition = 'joias'
     and not exists (select 1 from public.deal_lost_reasons r
                      where r.tenant_id = t.id and r.system_key = 'virou_candidata');
  if v_sem > 0 then
    raise exception 'F1.6: % empresa(s) joias sem o motivo virou_candidata; migration abortada', v_sem;
  end if;
  select count(*) into v_fora
    from public.deal_lost_reasons r
    join public.tenants t on t.id = r.tenant_id
   where r.system_key = 'virou_candidata' and t.edition <> 'joias';
  if v_fora > 0 then
    raise exception 'F1.6: % motivo(s) virou_candidata fora de empresa joias; migration abortada', v_fora;
  end if;
end $$;

-- f) os 4 relatórios: a exclusão passa a ser conta_como_perda = false
CREATE OR REPLACE FUNCTION public.relatorio_periodo(p_tenant_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  v_corte timestamptz;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  v_ve_tudo := public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'viewer']::tenant_role[]);
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;
  v_corte := public.corte_da_primeira_resposta(p_tenant_id);

  -- Vendedores (todos para quem vê tudo; o agent só a própria linha).
  select tm.id into v_eu from public.team_members tm where tm.tenant_id = p_tenant_id and tm.user_id = auth.uid();
  with mov as (
    select tm.id, tm.name, tm.status,
      (select count(*)::int from public.conversations cv
        where cv.tenant_id = p_tenant_id and cv.assigned_user_id = tm.id and cv.human_first_reply_at is not null
          and (v_ini is null or cv.human_first_reply_at >= v_ini) and (v_fim is null or cv.human_first_reply_at < v_fim)) conversas,
      (select round(avg(extract(epoch from (cv.human_first_reply_at - public.inicio_da_primeira_resposta(p_tenant_id, cv.id, v_corte))) / 60.0)::numeric, 1)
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
                and (d.won_at is not null or (d.lost_at is not null and coalesce(r.conta_como_perda, true)))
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

CREATE OR REPLACE FUNCTION public.insight_metricas(p_tenant_id uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
             and coalesce(r.conta_como_perda, true)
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

CREATE OR REPLACE FUNCTION public.report_overview(p_tenant_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(new_leads integer, won integer, lost integer, conversion_rate numeric, avg_ticket numeric, avg_first_response_seconds integer, avg_time_to_won_hours numeric, open_human_conversations integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_ini timestamptz;
  v_fim timestamptz;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not (coalesce(auth.role(), '') = 'service_role' or public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[])) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;

  return query
  with
  leads as (
    select count(*)::int n from public.contacts c
     where c.tenant_id = p_tenant_id and c.deleted_at is null
       and (v_ini is null or c.created_at >= v_ini) and (v_fim is null or c.created_at < v_fim)
  ),
  ganhos as (
    select d.value, d.won_at, d.created_at from public.deals d
     where d.tenant_id = p_tenant_id and d.won_at is not null
       and (v_ini is null or d.won_at >= v_ini) and (v_fim is null or d.won_at < v_fim)
  ),
  perdidos as (
    select count(*)::int n from public.deals d
      left join public.deal_lost_reasons r on r.id = d.lost_reason_id and r.tenant_id = d.tenant_id
     where d.tenant_id = p_tenant_id and d.lost_at is not null
       and coalesce(r.conta_como_perda, true)
       and (v_ini is null or d.lost_at >= v_ini) and (v_fim is null or d.lost_at < v_fim)
  ),
  coorte as (
    select count(*)::int total, count(*) filter (where d.won_at is not null)::int ganhos
      from public.deals d
     where d.tenant_id = p_tenant_id
       and (v_ini is null or d.created_at >= v_ini) and (v_fim is null or d.created_at < v_fim)
  ),
  resposta as (
    -- `nina_response_time` e em MILISSEGUNDOS (`api.ts` formatResponseTime);
    -- o mesmo recorte do "Tempo Medio" de hoje: mensagens `nina` por `sent_at`.
    select avg(m.nina_response_time) ms from public.messages m
     where m.tenant_id = p_tenant_id and m.from_type = 'nina' and m.nina_response_time > 0
       and (v_ini is null or m.sent_at >= v_ini) and (v_fim is null or m.sent_at < v_fim)
  ),
  humanas as (
    select count(*)::int n from public.conversations cv
      join public.contacts c on c.id = cv.contact_id and c.tenant_id = cv.tenant_id
     where cv.tenant_id = p_tenant_id and cv.status = 'human' and cv.is_active and c.deleted_at is null
  )
  select
    (select n from leads),
    (select count(*)::int from ganhos),
    (select n from perdidos),
    (select case when total = 0 then 0::numeric else round(ganhos * 100.0 / total, 2) end from coorte),
    (select round(avg(g.value), 2) from ganhos g),
    (select round(ms / 1000.0)::int from resposta),
    (select round((avg(extract(epoch from (g.won_at - g.created_at))) / 3600.0)::numeric, 2) from ganhos g),
    (select n from humanas);
end;
$function$;

CREATE OR REPLACE FUNCTION public.report_funnel(p_tenant_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(stage_id uuid, stage_name text, "position" integer, deals_now integer, entered integer, avg_hours_in_stage numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_ini timestamptz;
  v_fim timestamptz;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not (coalesce(auth.role(), '') = 'service_role' or public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[])) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;

  return query
  with apagados as (
    -- Negócios perdidos por motivo que não conta como perda (conta_como_perda = false; D21, F1.6): fora do funil inteiro, como no `deals_now`.
    select d.id from public.deals d
      join public.deal_lost_reasons r on r.id = d.lost_reason_id and r.tenant_id = d.tenant_id
     where d.tenant_id = p_tenant_id and r.conta_como_perda = false
  ),
  passagens as (
    select h.to_stage_id etapa, h.entered_at,
           coalesce(lead(h.entered_at) over (partition by h.deal_id order by h.entered_at, h.id), now()) saida
      from public.deal_stage_history h
     where h.tenant_id = p_tenant_id
       and not exists (select 1 from apagados a where a.id = h.deal_id)
  ),
  no_periodo as (
    select p.* from passagens p
     where (v_ini is null or p.entered_at >= v_ini) and (v_fim is null or p.entered_at < v_fim)
  )
  select s.id, s.title, s.position,
         (select count(*)::int from public.deals d
            left join public.deal_lost_reasons r on r.id = d.lost_reason_id and r.tenant_id = d.tenant_id
           where d.tenant_id = p_tenant_id and d.stage_id = s.id
             and coalesce(r.conta_como_perda, true)),
         (select count(*)::int from no_periodo np where np.etapa = s.id),
         (select round((avg(extract(epoch from (np.saida - np.entered_at))) / 3600.0)::numeric, 2)
            from no_periodo np where np.etapa = s.id)
    from public.pipeline_stages s
   where s.tenant_id = p_tenant_id and s.is_active
   order by s.position;
end;
$function$;

reset lock_timeout;
