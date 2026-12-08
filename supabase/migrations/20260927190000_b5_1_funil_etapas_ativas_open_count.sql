-- ============================================================================
-- B5.1 — funnel_stage_counts: só etapas ativas + `open_count` (foto do agora).
--
-- MUDA:
--   1. `where s.is_active`: etapa desativada some do funil. Antes o Dashboard
--      mostrava coluna que o Pipeline já não mostra.
--   2. `open_count`: deals da etapa com won_at e lost_at nulos, SEM o recorte
--      p_from/p_to. É o "Em aberto" do Dashboard: quantos estão parados na
--      etapa agora, não quantos nasceram no período. Deal aberto antigo conta.
--
-- NÃO MUDA: assinatura (p_tenant_id uuid, p_from date, p_to date) -> json;
-- deals_count, deals_value, avg_days_in_stage e won_count com a mesma fórmula
-- e o mesmo recorte por created_at no fuso de nina_settings; papel
-- owner/admin/agent/viewer com 42501 legível; 22023 para período invertido.
-- Retorno continua json, então create or replace (sem drop).
-- Corpo de partida: pg_get_functiondef vivo em 27/09 (20260926190000).
-- ============================================================================
create or replace function public.funnel_stage_counts(p_tenant_id uuid, p_from date default null::date, p_to date default null::date)
 returns json
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_timezone text;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;

  if p_from is not null and p_to is not null and p_from > p_to then
    raise exception 'funnel_stage_counts: p_from nao pode ser depois de p_to'
      using errcode = '22023';
  end if;

  select coalesce(ns.timezone, 'America/Sao_Paulo')
    into v_timezone
    from public.nina_settings ns
   where ns.tenant_id = p_tenant_id;

  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');

  return coalesce((
    select json_agg(
             json_build_object(
               'stage_id',          s.id,
               'stage_name',        s.title,
               'position',          s.position,
               'is_system',         s.is_system,
               'color',             s.color,
               'deals_count',       agg.deals_count,
               'deals_value',       agg.deals_value,
               'avg_days_in_stage', agg.avg_days_in_stage,
               'won_count',         agg.won_count,
               'open_count',        aberto.open_count
             )
             order by s.position
           )
      from public.pipeline_stages s
      left join lateral (
        select
          count(*)::int                                   as deals_count,
          coalesce(sum(d.value), 0)::numeric              as deals_value,
          round(
            avg(extract(epoch from (now() - d.stage_entered_at)) / 86400.0)::numeric,
            2
          )                                               as avg_days_in_stage,
          count(*) filter (where d.won_at is not null)::int as won_count
        from public.deals d
       where d.stage_id  = s.id
         and d.tenant_id = p_tenant_id
         and (p_from is null or (d.created_at at time zone v_timezone)::date >= p_from)
         and (p_to   is null or (d.created_at at time zone v_timezone)::date <= p_to)
      ) agg on true
      -- Foto do agora: sem p_from/p_to de propósito.
      left join lateral (
        select count(*)::int as open_count
          from public.deals d
         where d.stage_id  = s.id
           and d.tenant_id = p_tenant_id
           and d.won_at  is null
           and d.lost_at is null
      ) aberto on true
     where s.tenant_id = p_tenant_id
       and s.is_active
  ), '[]'::json);
end;
$function$;
