-- Dashboard sem ler o pipeline inteiro (causa 2 da lentidão no celular, medição da sessão D
-- em docs/provas/LENTIDAO-CELULAR.md: 35 leituras, 11,8 s no 4G). RPC de LEITURA nova
-- (aditiva): os números que o Dashboard calculava no navegador a partir de `fetchPipeline`
-- (todos os negócios + conversas + atividades), mais a meta e os leads recuperados, numa
-- chamada. O funil por etapa (`funnel_stage_counts`) e o volume diário
-- (`atendimento_diario_ia`) já eram RPC e continuam como estão.
--
-- MESMA VISIBILIDADE DE HOJE: o Dashboard lia `deals` e `contacts` pela RLS de quem olha.
-- Aqui é SECURITY DEFINER (precisa da `janela_do_tenant`, que só o dono executa, para o fuso
-- da empresa) e repete as policies: owner/admin/viewer — a empresa toda; agent — só negócio
-- que vê (`agent_sees_deal`, "Agents manage own deals") e contato que vê
-- (`agent_sees_contact`, "Agents read own contacts"); meta — todo membro ("Members read
-- tenant goal"). Recorte `tenant_id = p_tenant_id` em toda tabela lida.
--
-- Período: p_from/p_to = datas locais inclusivas no fuso da empresa (`janela_do_tenant`,
-- a mesma do funil); nulos = sem limite. As fórmulas são as do Dashboard.tsx de antes:
--   receita / ganhos   negócios com won_at no período (soma de value; value nulo = 0)
--   perdidos           lost_at no período
--   leads              created_at no período
--   conversao          dos criados no período, % com won_at (em qualquer data); 0 se nenhum
--   tempo_medio_dias   média de (won_at − created_at) em dias, dos ganhos no período (>= 0)
--   em_andamento       criados no período sem won_at nem lost_at
--   sem_responsavel    os em andamento sem owner_id
--   motivos_perda      perdidos no período por rótulo (`lost_reason`; vazio = "Sem motivo
--                      informado"), os 10 maiores: [{motivo, n}]
--   receita_mes        won_at desde o 1º dia do mês corrente no fuso da empresa (meta é mensal)
--   meta_mensal        tenant_goals.monthly_target (null sem meta)
--   recuperados        contatos não apagados com followup_recovered_at no período
create or replace function public.dashboard_resumo(p_tenant_id uuid, p_from date default null, p_to date default null)
 returns table(
   receita numeric, ganhos integer, perdidos integer, leads integer, conversao numeric,
   tempo_medio_dias numeric, em_andamento integer, sem_responsavel integer, motivos_perda jsonb,
   receita_mes numeric, meta_mensal numeric, recuperados integer
 )
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_ve_tudo boolean;
  v_ini timestamptz;
  v_fim timestamptz;
  v_tz text;
  v_mes timestamptz;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  v_ve_tudo := public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'viewer']::tenant_role[]);
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;
  -- Início do mês corrente no fuso da empresa (o mesmo default da janela_do_tenant).
  select coalesce(ns.timezone, 'America/Sao_Paulo') into v_tz from public.nina_settings ns where ns.tenant_id = p_tenant_id;
  v_tz := coalesce(v_tz, 'America/Sao_Paulo');
  select j.ini into v_mes from public.janela_do_tenant(p_tenant_id, date_trunc('month', now() at time zone v_tz)::date, null) j;

  return query
  with vistos as (
    select d.value, d.won_at, d.lost_at, d.created_at, d.owner_id, d.lost_reason
      from public.deals d
     where d.tenant_id = p_tenant_id
       and (v_ve_tudo or public.agent_sees_deal(p_tenant_id, d.owner_id))
  ),
  no_periodo as (
    select v.*,
           (v.won_at  is not null and (v_ini is null or v.won_at  >= v_ini) and (v_fim is null or v.won_at  < v_fim)) ganho_no_periodo,
           (v.lost_at is not null and (v_ini is null or v.lost_at >= v_ini) and (v_fim is null or v.lost_at < v_fim)) perda_no_periodo,
           (v.created_at is not null and (v_ini is null or v.created_at >= v_ini) and (v_fim is null or v.created_at < v_fim)) criado_no_periodo
      from vistos v
  ),
  motivos as (
    select coalesce(nullif(btrim(np.lost_reason), ''), 'Sem motivo informado') motivo, count(*)::int n
      from no_periodo np where np.perda_no_periodo
     group by 1
     order by 2 desc, 1
     limit 10
  )
  select
    coalesce(sum(np.value) filter (where np.ganho_no_periodo), 0)::numeric,
    (count(*) filter (where np.ganho_no_periodo))::int,
    (count(*) filter (where np.perda_no_periodo))::int,
    (count(*) filter (where np.criado_no_periodo))::int,
    case when count(*) filter (where np.criado_no_periodo) = 0 then 0::numeric
         else round(100.0 * count(*) filter (where np.criado_no_periodo and np.won_at is not null)
                    / count(*) filter (where np.criado_no_periodo), 2) end,
    round(coalesce(avg(greatest(0, extract(epoch from (np.won_at - np.created_at)) / 86400.0))
                     filter (where np.ganho_no_periodo and np.created_at is not null), 0)::numeric, 2),
    (count(*) filter (where np.criado_no_periodo and np.won_at is null and np.lost_at is null))::int,
    (count(*) filter (where np.criado_no_periodo and np.won_at is null and np.lost_at is null and np.owner_id is null))::int,
    coalesce((select jsonb_agg(jsonb_build_object('motivo', m.motivo, 'n', m.n) order by m.n desc, m.motivo) from motivos m), '[]'::jsonb),
    coalesce(sum(np.value) filter (where np.won_at is not null and np.won_at >= v_mes), 0)::numeric,
    (select g.monthly_target from public.tenant_goals g where g.tenant_id = p_tenant_id),
    (select count(*)::int from public.contacts c
      where c.tenant_id = p_tenant_id
        and c.deleted_at is null
        and c.followup_recovered_at is not null
        and (v_ini is null or c.followup_recovered_at >= v_ini)
        and (v_fim is null or c.followup_recovered_at < v_fim)
        and (v_ve_tudo or public.agent_sees_contact(p_tenant_id, c.id)))
  from no_periodo np;
end;
$function$;

revoke all on function public.dashboard_resumo(uuid, date, date) from public, anon;
grant execute on function public.dashboard_resumo(uuid, date, date) to authenticated, service_role;
