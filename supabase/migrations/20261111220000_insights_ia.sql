-- ============================================================================
-- Insights com IA (decisão do tech lead, 11/11) · backend, Edge insights-generate
-- NÃO publicada
-- ============================================================================
-- NÃO É ADITIVA. Três partes:
-- 1. report_overview, report_leads_by_channel e report_funnel: troca SÓ a linha
--    da trava, que passa a aceitar também quem chama como service_role (a Edge
--    semanal não tem usuário). Motivo: insight_metricas REUSA os relatórios (fonte
--    única dos números; copiar a regra seria um segundo escritor da mesma métrica).
--    Ninguém novo ganha EXECUTE: continuam só authenticated (service_role chega
--    nelas só por dentro da insight_metricas, que é DEFINER). Corpo, colunas,
--    regras e grants iguais.
--    BACKUP (definições vivas, conferidas por md5(prosrc) no banco em 11/11):
--      report_overview         = 20261106234000_d22_relatorios_e_saude.sql:46-115
--                                (e3c7406f5ca3bc9dea379fb0f62c8db5)
--      report_leads_by_channel = 20261106234000_d22_relatorios_e_saude.sql:120-157
--                                (91de736aef5cb7befb6f718f2f28f267)
--      report_funnel           = 20261110040000_d22_codex_funil_sem_apagados_e_nome.sql:10-59
--                                (8499ecb57610bc19bbcc0afa80365126)
--    Voltar = reaplicar esses blocos.
-- 2. tabela ai_insights (só owner/admin leem; só service_role escreve).
-- 3. insight_metricas e insight_amostra: DEFINER, SÓ service_role (a Edge).
-- ============================================================================

-- 1a. report_overview (só a trava muda)
create or replace function public.report_overview(p_tenant_id uuid, p_from date default null, p_to date default null)
 returns table(
   new_leads int, won int, lost int, conversion_rate numeric, avg_ticket numeric,
   avg_first_response_seconds int, avg_time_to_won_hours numeric, open_human_conversations int)
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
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
       and coalesce(r.system_key, '') <> 'contato_apagado'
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

-- 1b. report_leads_by_channel (só a trava muda)
create or replace function public.report_leads_by_channel(p_tenant_id uuid, p_from date default null, p_to date default null)
 returns table(source text, leads int, won int, conversion_rate numeric)
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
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
  select x.canal, x.leads, x.ganhos,
         case when x.leads = 0 then 0::numeric else round(x.ganhos * 100.0 / x.leads, 2) end
    from (
      select coalesce(c.source, 'unknown') canal,
             count(*)::int leads,
             -- dos leads do periodo, quantos tem um deal ganho (em qualquer data)
             count(*) filter (where exists (
               select 1 from public.deals d
                where d.tenant_id = p_tenant_id and d.contact_id = c.id and d.won_at is not null))::int ganhos
        from public.contacts c
       where c.tenant_id = p_tenant_id and c.deleted_at is null
         and (v_ini is null or c.created_at >= v_ini) and (v_fim is null or c.created_at < v_fim)
       group by 1
    ) x
   order by x.leads desc, x.canal;
end;
$function$;

-- 1c. report_funnel (definição viva da 20261110040000; só a trava muda)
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
    -- Negócios perdidos por `contato_apagado` (D21): fora do funil inteiro, como no `deals_now`.
    select d.id from public.deals d
      join public.deal_lost_reasons r on r.id = d.lost_reason_id and r.tenant_id = d.tenant_id
     where d.tenant_id = p_tenant_id and r.system_key = 'contato_apagado'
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
             and coalesce(r.system_key, '') <> 'contato_apagado'),
         (select count(*)::int from no_periodo np where np.etapa = s.id),
         (select round((avg(extract(epoch from (np.saida - np.entered_at))) / 3600.0)::numeric, 2)
            from no_periodo np where np.etapa = s.id)
    from public.pipeline_stages s
   where s.tenant_id = p_tenant_id and s.is_active
   order by s.position;
end;
$function$;

-- ============================================================================
-- 2. ai_insights · um relatório de insights por empresa e período
-- ============================================================================
-- metricas  = foto do SQL (insight_metricas), com os nomes reais dos vendedores;
--             a IA nunca escreve número: os cards trazem os valores daqui.
-- conversas = ref da amostra (C1, C2, ...) -> conversation_id ("ver conversas").
-- insights  = cards já prontos para a tela (marcadores trocados pelos valores).
-- Escrita só pela Edge (service_role). Leitura: owner e admin da empresa.
create table public.ai_insights (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  period_from   date not null,
  period_to     date not null,
  trigger       text not null check (trigger in ('semanal', 'manual')),
  status        text not null default 'pendente' check (status in ('pendente', 'ok', 'sem_dados', 'erro')),
  metricas      jsonb not null default '{}'::jsonb,
  conversas     jsonb not null default '{}'::jsonb,
  insights      jsonb not null default '[]'::jsonb,
  amostra       int not null default 0,
  descartados   int not null default 0,
  modelo        text,
  batch_id      text,
  tokens_entrada int,
  tokens_saida  int,
  custo_usd     numeric(10,4) not null default 0,
  erro          text,
  created_by    uuid,
  created_at    timestamptz not null default now(),
  finished_at   timestamptz,
  check (period_from <= period_to)
);
create index ai_insights_tenant_criado on public.ai_insights (tenant_id, created_at desc);
create index ai_insights_pendentes on public.ai_insights (batch_id) where status = 'pendente';

alter table public.ai_insights enable row level security;
create policy "ai_insights: owner e admin leem" on public.ai_insights
  for select to authenticated
  using (public.has_tenant_role(tenant_id, array['owner', 'admin']::tenant_role[]));
revoke all on public.ai_insights from public, anon, authenticated;
grant select on public.ai_insights to authenticated;
grant all on public.ai_insights to service_role;

comment on table public.ai_insights is
  'Insights com IA (11/11). Números só do SQL (insight_metricas); a IA escreve marcadores. Escrita: Edge insights-generate (service_role). Leitura: owner/admin.';

-- ============================================================================
-- 3a. insight_metricas · todos os números do relatório (a IA só interpreta)
-- ============================================================================
-- Reusa report_overview/report_leads_by_channel/report_funnel (fonte única) e
-- acrescenta o que eles não têm: motivos de perda do período, IA, vendedores,
-- catálogo. Janela no fuso da empresa (janela_do_tenant). Toda leitura filtra
-- p_tenant_id. SÓ service_role (a Edge decide quem pode, antes).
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
       and c.last_message_at >= v_ini and c.last_message_at < v_fim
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
       where c.tenant_id = p_tenant_id and c.last_message_at >= v_ini and c.last_message_at < v_fim),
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

-- ============================================================================
-- 3b. insight_amostra · até 150 conversas do período, para a IA ler
-- ============================================================================
-- Prioridade: negócio perdido no período, ganho no período, com falha da IA,
-- em atendimento humano, o resto (mais recentes primeiro). Só conversa com
-- mensagem do CLIENTE no período e contato não apagado. Até 20 mensagens por
-- conversa (as últimas), texto cortado em 300 caracteres. `nome`, `apelido`,
-- `telefone` e `email` do contato vêm SÓ para a Edge mascarar o texto: nunca
-- vão para o prompt. SÓ service_role.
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
       and c.last_message_at >= v_ini and c.last_message_at < v_fim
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
