-- e102 (25/11/2026): o relatorio vira uma visao geral Marketing x Comercial.
--
-- relatorio_anuncios_dados (a regra UNICA da tela e do insight_metricas) ganha no `total`:
--   Marketing, SO o que veio de anuncio (decisao da usuaria, 25/11):
--     investido = gasto da Meta (a mesma janela de hoje), custo_por_lead = investido / leads_de_anuncio,
--     custo_por_venda = investido / vendas_de_anuncio, retorno = faturamento / investido, onde
--     faturamento = valor das vendas que vieram de anuncio;
--   Comercial, todos os leads: conversas_atendidas, vendas, faturamento_total e
--     taxa_conversao = vendas / leads em %, 2 casas (como a `conversao` do resumo; null com 0 leads).
-- Base: os leads (negocios) CRIADOS no periodo, como ja era. Divisao por zero = null.
-- conversas_atendidas = conversa passada para a equipe (handoff depois da criacao do negocio) E
-- com resposta humana (human_first_reply_at), menos a que esta com a equipe Wolf (platform_admins,
-- regra do e94).
-- `campanhas` continua na resposta (insight_metricas le; a tela de hoje mostra) ate a tela nova
-- estar no ar; a remocao e item do §8. As chaves antigas do `total` tambem ficam.
-- compartilhar_relatorio: o corpo do #5 (20261125200000) com as chaves novas liberadas no
-- bloco `anuncios`; o resto igual. Links ja gerados (retrato congelado) nao mudam.
-- relatorio_anuncios (a RPC da tela) nao muda: chama a interna.
-- SECURITY DEFINER ignora a RLS: toda leitura filtra tenant_id = p_tenant_id explicito.
-- Teste: supabase/tests/relatorio_anuncios.sql (casos 6-8) e relatorio_compartilhado.sql (caso 5).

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
                      and c.handoff_at is not null and c.handoff_at >= d.created_at) as humano,
           -- e102: conversa atendida = a mesma passagem para a equipe, com resposta humana,
           -- menos a que esta com a equipe Wolf (platform_admins; assigned_user_id guarda
           -- team_members.id, regra do e94)
           exists (select 1 from public.conversations c
                    where c.tenant_id = p_tenant_id and c.contact_id = d.contact_id
                      and c.handoff_at is not null and c.handoff_at >= d.created_at
                      and c.human_first_reply_at is not null
                      and not exists (select 1 from public.team_members tm
                                        join public.platform_admins pa on pa.user_id = tm.user_id
                                       where tm.tenant_id = p_tenant_id and tm.id = c.assigned_user_id)) as atendida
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
    -- e102: `total` e a visao geral Marketing x Comercial. Base: os leads do periodo.
    -- Marketing (so o que veio de anuncio): investido, custo por lead, custo por venda e
    -- retorno = faturamento das vendas de anuncio / investido. Comercial: conversas
    -- atendidas, vendas e faturamento_total de todos os leads. Divisao por zero = null.
    -- passados_para_humano, ganhos, valor_ganho e gasto ficam (a tela de hoje le) ate a tela
    -- nova estar no ar (§8).
    'total', (
      select jsonb_build_object('leads', x.leads, 'leads_de_anuncio', x.leads_ad,
                                'passados_para_humano', x.humano, 'ganhos', x.vendas,
                                'valor_ganho', x.fat_total, 'gasto', x.gasto,
                                'investido', x.gasto,
                                'custo_por_lead', case when coalesce(x.gasto, 0) > 0 and x.leads_ad > 0 then round(x.gasto / x.leads_ad, 2) end,
                                'conversas_atendidas', x.atendidas,
                                'vendas', x.vendas, 'vendas_de_anuncio', x.vendas_ad,
                                'taxa_conversao', case when x.leads > 0 then round(x.vendas * 100.0 / x.leads, 2) end,
                                'faturamento', x.fat_ad, 'faturamento_total', x.fat_total,
                                'custo_por_venda', case when coalesce(x.gasto, 0) > 0 and x.vendas_ad > 0 then round(x.gasto / x.vendas_ad, 2) end,
                                'retorno', case when coalesce(x.gasto, 0) > 0 then round(x.fat_ad / x.gasto, 2) end)
        from (select count(*)::int as leads,
                     count(*) filter (where b.ad_id is not null)::int as leads_ad,
                     count(*) filter (where b.humano)::int as humano,
                     count(*) filter (where b.atendida)::int as atendidas,
                     count(*) filter (where b.ganho)::int as vendas,
                     count(*) filter (where b.ganho and b.ad_id is not null)::int as vendas_ad,
                     coalesce(sum(b.valor) filter (where b.ganho and b.ad_id is not null), 0) as fat_ad,
                     coalesce(sum(b.valor) filter (where b.ganho), 0) as fat_total,
                     (select sum(g.gasto) from gasto g) as gasto
                from base b) x)
  ) into v_r;
  return v_r;
end;
$function$;

revoke all on function public.relatorio_anuncios_dados(uuid, date, date) from public, anon, authenticated, service_role;

create or replace function public.compartilhar_relatorio(
  p_tenant_id uuid,
  p_from date,
  p_to date,
  p_blocos text[],
  p_insight_id uuid default null,
  p_cards int[] default null,
  p_validade_dias int default 30)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_blocos text[];
  v_validade int := coalesce(p_validade_dias, 30);
  v_nome text;
  v_rel jsonb;
  v_anu jsonb;
  v_retrato jsonb;
  v_ins record;
  v_itens jsonb := '[]'::jsonb;
  v_pos int;
  v_card jsonb;
  v_txt text;
  v_n int := 0;
  v_ativos int;
  v_token text;
  v_id uuid;
  v_exp timestamptz;
  c_proibidas constant text := '(limite|teto|cota|quota|franquia|token|cr[eé]dito|assinatura|plataforma)';
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501', hint = 'tenant_obrigatorio';
  end if;
  if v_uid is null or not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception 'papel_negado: só dono e administrador compartilham o relatório' using errcode = '42501', hint = 'papel_negado';
  end if;

  -- entradas
  select coalesce(array_agg(distinct b order by b), '{}'::text[]) into v_blocos from unnest(coalesce(p_blocos, '{}'::text[])) b;
  if cardinality(v_blocos) = 0 then
    raise exception 'sem_blocos: escolha ao menos um bloco para compartilhar' using errcode = '22023', hint = 'sem_blocos';
  end if;
  if not (v_blocos <@ array['resumo', 'funil', 'trafego', 'anuncios', 'recomendacoes']::text[]) then
    raise exception 'blocos_invalidos: use resumo, funil, trafego, anuncios ou recomendacoes' using errcode = '22023', hint = 'blocos_invalidos';
  end if;
  if (p_from is null) <> (p_to is null) or p_from > p_to then
    raise exception 'periodo_invalido: informe as duas datas, com o início antes do fim' using errcode = '22023', hint = 'periodo_invalido';
  end if;
  if v_validade < 1 or v_validade > 90 then
    raise exception 'validade_invalida: a validade vai de 1 a 90 dias' using errcode = '22023', hint = 'validade_invalida';
  end if;
  if ('recomendacoes' = any(v_blocos)) <> (p_insight_id is not null and coalesce(cardinality(p_cards), 0) > 0)
     or coalesce(cardinality(p_cards), 0) > 10 then
    raise exception 'recomendacoes_invalidas: escolha de 1 a 10 recomendações de um relatório de insights' using errcode = '22023', hint = 'recomendacoes_invalidas';
  end if;

  -- um por vez por empresa (o limite de 20 não pode ser furado por duas chamadas juntas)
  perform pg_advisory_xact_lock(pg_catalog.hashtextextended('relatorio_compartilhado:' || p_tenant_id::text, 0));
  select count(*) into v_ativos from public.relatorios_compartilhados r
   where r.tenant_id = p_tenant_id and r.desativado_em is null and r.expires_at > pg_catalog.now();
  if v_ativos >= 20 then
    raise exception 'limite_de_links: você já tem 20 links ativos; desative um para criar outro' using errcode = 'P0001', hint = 'limite_de_links';
  end if;

  select t.name into v_nome from public.tenants t where t.id = p_tenant_id and t.deleted_at is null;
  if v_nome is null then
    raise exception 'papel_negado: empresa indisponível' using errcode = '42501', hint = 'papel_negado';
  end if;

  -- recomendações: só titulo, achado e acao dos cards escolhidos
  if 'recomendacoes' = any(v_blocos) then
    select i.period_from, i.period_to, i.status, i.insights, coalesce(i.finished_at, i.created_at) as gerado_em
      into v_ins
      from public.ai_insights i where i.tenant_id = p_tenant_id and i.id = p_insight_id;
    if not found or v_ins.status <> 'ok' or jsonb_typeof(v_ins.insights) <> 'array' then
      raise exception 'insight_indisponivel: esse relatório de insights não está disponível' using errcode = 'P0002', hint = 'insight_indisponivel';
    end if;
    for v_pos in select distinct x from unnest(p_cards) x order by x loop
      v_n := v_n + 1;
      v_card := v_ins.insights -> v_pos;
      if v_pos < 0 or jsonb_typeof(v_card) is distinct from 'object'
         or (v_card ->> 'pergunta') = 'vendedores'
         -- 24/11: perguntas antigas (anuncio/canal, IA, perguntas, produtos) nao vao para o link
         or (v_card ->> 'pergunta') in ('ia', 'canais', 'perguntas', 'produtos')
         or coalesce(btrim(v_card ->> 'titulo'), '') = '' or coalesce(btrim(v_card ->> 'achado'), '') = ''
         or coalesce(btrim(v_card ->> 'acao'), '') = '' then
        raise exception 'recomendacao_invalida: a recomendação % não pode ser compartilhada', v_n using errcode = '22023', hint = 'recomendacao_invalida';
      end if;
      v_txt := (v_card ->> 'titulo') || ' ' || (v_card ->> 'achado') || ' ' || (v_card ->> 'acao');
      if v_txt ~* c_proibidas
         -- 24/11: anuncio/trafego e a IA nao sao assunto da analise (mesma lista da geracao)
         or public.texto_de_insight_recusado(p_tenant_id, v_txt, false) is not null
         or exists (select 1 from public.contacts c
                     where c.tenant_id = p_tenant_id and length(btrim(c.name)) >= 5
                       and strpos(lower(v_txt), lower(btrim(c.name))) > 0) then
        raise exception 'recomendacao_recusada: a recomendação % cita limite da plataforma ou o nome de um cliente', v_n using errcode = 'P0001', hint = 'recomendacao_recusada';
      end if;
      v_itens := v_itens || jsonb_build_array(jsonb_build_object(
        'titulo', btrim(v_card ->> 'titulo'), 'achado', btrim(v_card ->> 'achado'), 'acao', btrim(v_card ->> 'acao')));
    end loop;
  end if;

  -- os mesmos relatórios da aba Relatórios (uma regra só), com a sessão de quem chama
  if v_blocos && array['resumo', 'funil', 'trafego']::text[] then
    v_rel := public.relatorio_periodo(p_tenant_id, p_from, p_to);
  end if;
  if 'anuncios' = any(v_blocos) then
    v_anu := public.relatorio_anuncios(p_tenant_id, p_from, p_to);
  end if;

  v_retrato := jsonb_build_object(
    'versao', 1, 'empresa', v_nome,
    'periodo', jsonb_build_object('de', p_from, 'ate', p_to),
    'gerado_em', pg_catalog.now());
  if 'resumo' = any(v_blocos) then
    v_retrato := v_retrato || jsonb_build_object('resumo', public._relatorio_projetar(v_rel -> 'resumo',
      array['leads', 'vendas', 'perdas', 'conversao', 'receita', 'vendas_com_valor', 'ticket_medio', 'tempo_medio_funil_horas']));
  end if;
  if 'funil' = any(v_blocos) then
    v_retrato := v_retrato || jsonb_build_object('funil', jsonb_build_object(
      'etapas', public._relatorio_projetar(v_rel #> '{funil,etapas}', array['etapa', 'posicao', 'negocios_agora', 'entraram', 'horas_media']),
      'maior_tempo', public._relatorio_projetar(v_rel #> '{funil,maior_tempo}', array['etapa', 'horas'])));
  end if;
  if 'trafego' = any(v_blocos) then
    v_retrato := v_retrato || jsonb_build_object('trafego', jsonb_build_object(
      'janela', public._relatorio_projetar(v_rel #> '{trafego,janela}', array['preset', 'date_start', 'date_stop']),
      'total', public._relatorio_projetar(v_rel #> '{trafego,total}', array['investimento', 'leads', 'custo_por_lead']),
      'campanhas', public._relatorio_projetar(v_rel #> '{trafego,campanhas}', array['campanha', 'investimento', 'leads', 'custo_por_lead']),
      'canais', public._relatorio_projetar(v_rel #> '{trafego,canais}', array['canal', 'leads', 'vendas', 'conversao']),
      'links', public._relatorio_projetar(v_rel #> '{trafego,links}', array['nome', 'canal', 'campanha', 'cliques', 'contatos', 'vendas', 'receita'])));
  end if;
  if 'anuncios' = any(v_blocos) then
    v_retrato := v_retrato || jsonb_build_object('anuncios', jsonb_build_object(
      'janela', public._relatorio_projetar(v_anu -> 'janela', array['preset', 'date_start', 'date_stop']),
      -- e102: + as chaves da visao geral (a pagina publica segue abrindo o formato antigo)
      'total', public._relatorio_projetar(v_anu -> 'total', array['leads', 'leads_de_anuncio', 'ganhos', 'valor_ganho', 'gasto',
        'investido', 'custo_por_lead', 'conversas_atendidas', 'vendas', 'vendas_de_anuncio', 'faturamento', 'faturamento_total',
        'custo_por_venda', 'retorno', 'taxa_conversao']),
      'sem_anuncio', public._relatorio_projetar(v_anu -> 'sem_anuncio', array['leads', 'ganhos', 'valor_ganho']),
      'campanhas', coalesce((
        select jsonb_agg(
                 public._relatorio_projetar(c, array['campanha', 'gasto', 'leads', 'ganhos', 'valor_ganho', 'custo_por_lead', 'retorno', 'leads_sem_nome_de_anuncio'])
                 || jsonb_build_object('anuncios', public._relatorio_projetar(c -> 'anuncios', array['anuncio', 'tem_nome', 'leads', 'ganhos', 'valor_ganho']))
                 order by o)
          from jsonb_array_elements(case when jsonb_typeof(v_anu -> 'campanhas') = 'array' then v_anu -> 'campanhas' else '[]'::jsonb end)
               with ordinality t(c, o)
         where jsonb_typeof(c) = 'object'), '[]'::jsonb)));
  end if;
  if 'recomendacoes' = any(v_blocos) then
    v_retrato := v_retrato || jsonb_build_object('recomendacoes', jsonb_build_object(
      'periodo', jsonb_build_object('de', v_ins.period_from, 'ate', v_ins.period_to),
      'gerado_em', v_ins.gerado_em,
      'itens', v_itens));
  end if;

  -- 244 bits aleatórios; só o hash fica no banco
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_exp := pg_catalog.now() + pg_catalog.make_interval(days => v_validade);
  insert into public.relatorios_compartilhados
    (tenant_id, period_from, period_to, blocos, retrato, versao, tenant_nome, token_hash, expires_at, criado_por)
  values
    (p_tenant_id, p_from, p_to, v_blocos, v_retrato, 1, v_nome, sha256(convert_to(v_token, 'UTF8')), v_exp, v_uid)
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'token', v_token, 'expires_at', v_exp);
end;
$function$;
