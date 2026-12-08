-- ============================================================================
-- insight_metricas.vendedores: o vendedor é team_members.id (tech lead, 17/11)
-- ============================================================================
-- `conversations.assigned_user_id` guarda `team_members.id` (no banco em 17/11:
-- 1.216 de 1.216 casam com team_members.id e 0 com tenant_members.user_id; é o
-- mesmo vínculo da relatorio_periodo, `cv.assigned_user_id = tm.id`). A
-- insight_metricas ligava o vendedor a `tenant_members.user_id`, então
-- `vendedores` saía SEMPRE vazio (achado do passo 1 da 1ª resposta, 17/11).
--
-- Muda só o vínculo e o nome (de `profiles.full_name` pelo user_id para
-- `team_members.name`, o mesmo nome da relatorio_periodo). `id` passa a ser o
-- team_members.id. O resto do corpo, assinatura, DEFINER e grants iguais.
-- A insights-generate tira `id` e `nome` antes do prompt (insights.ts:81-90).
--
-- NÃO É ADITIVA: SUBSTITUI insight_metricas.
-- BACKUP = 20261117210000_primeira_resposta_inicio_do_ciclo.sql:209-323
-- (md5(prosrc) no banco em 17/11 b94ce91bdde2bd2dbc59faabdedd3628). Voltar =
-- reaplicar esse bloco.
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
        from public.products pr where pr.tenant_id = p_tenant_id)
  ) into v_r;
  return v_r;
end;
$$;

revoke all on function public.insight_metricas(uuid, date, date) from public, anon, authenticated;
grant execute on function public.insight_metricas(uuid, date, date) to service_role;
