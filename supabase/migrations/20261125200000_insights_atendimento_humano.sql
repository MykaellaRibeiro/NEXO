-- Analise da IA dos Relatorios focada no atendimento HUMANO (pedido da Pessoa A, 24/11).
-- A analise nao avalia anuncio/trafego nem a IA de atendimento; os numeros de anuncio seguem no
-- relatorio como dado (relatorio_periodo/relatorio_anuncios nao mudam).
--   1. texto_de_insight_recusado(tenant, texto, siglas): a lista UNICA do que a analise nao pode
--      dizer (anuncio/campanha/CPC/trafego..., a IA/robo/pre-qualificacao e o nome do agente da
--      empresa; com `siglas`, sigla de 2+ maiusculas fora da lista de excecoes, como CP03).
--      Devolve o motivo ('anuncio' | 'ia' | 'agente' | 'sigla') ou NULL. Quem chama:
--      insights-generate (texto do modelo, antes dos numeros, siglas = true) e
--      compartilhar_relatorio (texto final, siglas = false). So service_role executa.
--   2. insight_metricas: bloco novo `atendimento` (clientes esperando a equipe agora, ha mais de
--      1 h, maior espera, sem retorno da equipe ha 24 h, primeira resposta da equipe no periodo).
--      Os demais blocos ficam (o insights-generate deixa de mandar anuncios/canais/ia ao modelo).
--   3. insight_amostra: o grupo 3 deixa de ser falha da IA e passa a ser "com a equipe e o
--      cliente esperando"; o 4 inclui conversa que passou pela equipe (handoff_at).
--   4. compartilhar_relatorio (e83): recusa card de pergunta antiga (ia, canais, perguntas,
--      produtos) e texto que a funcao 1 recusa — card antigo ja gravado nao vai para o link.
--   5. e94 (relatorio): relatorio_periodo e insight_metricas sem a equipe Wolf (platform_admins)
--      na lista de vendedores; relatorio_periodo lista em trafego.campanhas so campanha com gasto
--      ou lead na janela (total e janela iguais). relatorio_anuncios ja so lista campanha com
--      gasto ou negocio no periodo; o retrato do e83 le as duas e segue a regra sem mudar.
-- Corpos: copia das migrations vigentes (insight_metricas e relatorio_periodo 20261123150104,
-- insight_amostra 20261111230000, compartilhar_relatorio 20261123150000; prosrc no ar conferido
-- igual em 24/11), mudando so o marcado com "24/11". Teste: supabase/tests/insights_atendimento_humano.sql

create or replace function public.texto_de_insight_recusado(p_tenant_id uuid, p_texto text, p_siglas boolean default true)
 returns text
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
declare
  v_t text := coalesce(p_texto, '');
  v_agente text;
  v_sigla text;
  -- anuncio, trafego e midia paga (sem acento: o texto e comparado sem acento)
  c_anuncio constant text := '(\manuncio|\mcampanha|\mcpc\M|\mcpm\M|\mctr\M|\mroas\M|\mcliques?\M|\mimpulsion|\mtrafego|\mcriativos?\M'
    || '|\mmeta ads\M|\mfacebook ads\M|\minstagram ads\M|\mgoogle ads\M|\mads\M|\mverba de|\mmidia paga|\mpatrocinad'
    || '|\minvestimento (em|com|de) (anuncio|midia|trafego|marketing)|\mcusto por (clique|lead|mil))';
  -- a IA de atendimento e a pre-qualificacao
  c_ia constant text := '(inteligencia artificial|\mrobo\M|\mrobos\M|\mbots?\M|\mchatbot|assistente virtual|atendente virtual'
    || '|pre-?qualifica|atendimento automatic|atendimento automatizad|resposta automatic|mensagem automatic)';
  -- siglas comuns no varejo e em clinica que PODEM aparecer
  c_siglas_ok constant text[] := array['PIX','CPF','CNPJ','CEP','RG','SUS','SMS','SAC','VIP','PDF','MEI','DDD','NF','NFE',
    'OK','TV','PP','GG','XG','XGG','EG','EGG','XL','XXL','UF','UTI','RX','ECG'];
begin
  if v_t = '' then return null; end if;
  -- "IA" so em maiusculas ("ia" minusculo e verbo: "ele ia comprar")
  if v_t ~ '\mIA\M' or v_t ~ '\mI\.A\.' then return 'ia'; end if;
  if translate(lower(v_t), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') ~ c_anuncio then return 'anuncio'; end if;
  if translate(lower(v_t), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') ~ c_ia then return 'ia'; end if;
  select nullif(btrim(s.sdr_name), '') into v_agente from public.nina_settings s where s.tenant_id = p_tenant_id;
  -- palavra inteira, sem montar regex com o nome: o que nao e letra/numero vira espaco
  if v_agente is not null and length(v_agente) >= 3
     and strpos(' ' || regexp_replace(lower(v_t), '[^[:alnum:]]+', ' ', 'g') || ' ',
                ' ' || btrim(regexp_replace(lower(v_agente), '[^[:alnum:]]+', ' ', 'g')) || ' ') > 0 then
    return 'agente';
  end if;
  if p_siglas then
    for v_sigla in select (regexp_matches(v_t, '\m([A-Z][A-Z0-9]*[A-Z0-9])\M', 'g'))[1] loop
      if v_sigla ~ '[A-Z]' and length(v_sigla) >= 2 and not (v_sigla = any(c_siglas_ok)) then
        return 'sigla';
      end if;
    end loop;
  end if;
  return null;
end;
$function$;

revoke all on function public.texto_de_insight_recusado(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.texto_de_insight_recusado(uuid, text, boolean) to service_role;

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
        join public.team_members tm on tm.tenant_id = p_tenant_id and tm.id = v.uid
        -- e94 (24/11): a equipe Wolf (platform_admins) nao e vendedor do cliente
       where not exists (select 1 from public.platform_admins pa where pa.user_id = tm.user_id)), '[]'::jsonb),
    'catalogo', (
      select jsonb_build_object(
               'ativos', count(*) filter (where pr.active)::int,
               'ativos_sem_preco', count(*) filter (where pr.active and pr.price is null)::int,
               'ativos_sem_estoque', count(*) filter (where pr.active and pr.stock = 0)::int)
        from public.products pr where pr.tenant_id = p_tenant_id),
    'anuncios', v_anuncios,
    -- 24/11 (Pessoa A): o atendimento da EQUIPE do cliente, foco da analise. "agora" = foto do
    -- momento (conversas com a equipe, contato nao apagado, negocio mais recente nao fechado);
    -- primeira resposta = mesma conta dos vendedores, sem separar por vendedor.
    'atendimento', (
      with ult as (
        select cv.id,
               (select m.from_type::text from public.messages m
                 where m.tenant_id = p_tenant_id and m.conversation_id = cv.id
                 order by m.created_at desc, m.id desc limit 1) as quem,
               (select max(m.created_at) from public.messages m
                 where m.tenant_id = p_tenant_id and m.conversation_id = cv.id) as quando
          from public.conversations cv
          join public.contacts ct on ct.id = cv.contact_id and ct.tenant_id = cv.tenant_id and ct.deleted_at is null
          left join lateral (
            select d.won_at, d.lost_at from public.deals d
             where d.tenant_id = cv.tenant_id and d.contact_id = cv.contact_id
             order by d.created_at desc, d.id limit 1) d on true
         where cv.tenant_id = p_tenant_id and cv.status = 'human' and cv.is_active
           and d.won_at is null and d.lost_at is null
      )
      select jsonb_build_object(
               'com_a_equipe_agora', count(*)::int,
               'clientes_esperando_resposta_agora', (count(*) filter (where u.quem = 'user'))::int,
               'esperando_ha_mais_de_1h_agora', (count(*) filter (where u.quem = 'user' and u.quando < now() - interval '1 hour'))::int,
               'maior_espera_horas_agora', round(max(extract(epoch from (now() - u.quando)) / 3600.0) filter (where u.quem = 'user'))::int,
               'sem_retorno_da_equipe_24h_agora', (count(*) filter (where u.quem = 'human' and u.quando < now() - interval '24 hours'))::int,
               'primeira_resposta_equipe_min', (
                 select round(avg(extract(epoch from (c.human_first_reply_at - public.inicio_da_primeira_resposta(p_tenant_id, c.id, v_corte))) / 60.0)
                              filter (where c.handoff_at is not null and c.human_first_reply_at > c.handoff_at))::int
                   from public.conversations c
                  where c.tenant_id = p_tenant_id
                    and exists (
                      select 1 from public.messages m
                       where m.tenant_id = p_tenant_id and m.conversation_id = c.id and m.from_type = 'user'
                         and m.created_at >= v_ini and m.created_at < v_fim)))
        from ult u)
  ) into v_r;
  return v_r;
end;
$function$;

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
             -- 24/11: a analise e do atendimento da EQUIPE. 3 = com a equipe e o cliente esperando
             -- (a ultima mensagem e dele); 4 = passou pela equipe. Falha da IA nao e mais grupo.
             when c.status = 'human' and (
               select m.from_type from public.messages m
                where m.tenant_id = p_tenant_id and m.conversation_id = c.id
                order by m.created_at desc, m.id desc limit 1) = 'user' then 3
             when c.status = 'human' or c.handoff_at is not null then 4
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
           'grupo', case e.prioridade when 1 then 'perdida' when 2 then 'ganha' when 3 then 'esperando_equipe' when 4 then 'humano' else 'outra' end,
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
       -- e94 (24/11): a equipe Wolf (platform_admins) nao e vendedor do cliente
       and not exists (select 1 from public.platform_admins pa where pa.user_id = tm.user_id)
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
                       order by c.investimento desc, c.nome) from camp c
                    -- e94 (24/11): so campanha com gasto ou lead na janela (total e janela nao mudam)
                    where c.investimento > 0 or coalesce(c.leads, 0) > 0), '[]'::jsonb),
    'canais', coalesce((select jsonb_agg(jsonb_build_object('canal', ch.source, 'leads', ch.leads, 'vendas', ch.won, 'conversao', ch.conversion_rate)
                       order by ch.leads desc, ch.source) from public.report_leads_by_channel(p_tenant_id, p_from, p_to) ch), '[]'::jsonb),
    'links', coalesce((select jsonb_agg(jsonb_build_object('link_id', l.tracking_link_id, 'nome', l.name, 'canal', l.channel, 'campanha', l.campaign_name,
                       'cliques', l.clicks, 'contatos', l.contacts, 'vendas', l.deals_won, 'receita', l.revenue)
                       order by l.contacts desc, l.clicks desc, l.name) from public.tracking_links_report(p_tenant_id, p_from, p_to, null) l), '[]'::jsonb)
  ) into v_trafego;

  return jsonb_build_object('resumo', v_resumo, 'funil', v_funil, 'trafego', v_trafego, 'vendedores', v_vendedores);
end;
$function$;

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
      'total', public._relatorio_projetar(v_anu -> 'total', array['leads', 'leads_de_anuncio', 'ganhos', 'valor_ganho', 'gasto']),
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
