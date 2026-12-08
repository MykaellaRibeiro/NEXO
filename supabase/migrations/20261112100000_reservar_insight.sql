-- ============================================================================
-- reservar_insight · reserva atômica da geração de insights (Codex R5, item 10)
-- ============================================================================
-- Antes, a Edge insights-generate fazia "consulta e depois inserção": contava os
-- "Gerar agora" das últimas 24 h e o custo do mês e só então criava a linha. Duas
-- chamadas ao mesmo tempo passavam as duas. Agora uma RPC só faz tudo numa
-- transação, com trava por empresa (pg_advisory_xact_lock): a segunda chamada
-- espera a primeira terminar e já enxerga a linha que ela criou.
--
-- ADITIVA: função nova. Nada muda em ai_insights, insight_* nem report_*.
-- SÓ service_role (a Edge). DEFINER: lê/escreve ai_insights só do p_tenant_id.
--
-- Devolve jsonb:
--   {"id": "<uuid>"}                 linha criada (status 'pendente')
--   {"recusa": "limite_diario"}      manual: já houve um "Gerar agora" nas últimas 24 h
--   {"recusa": "ja_existe"}          semanal: o mesmo período já tem linha
--   {"recusa": "teto_custo"}         custo do mês (fuso da empresa) >= p_teto_usd
-- ============================================================================

create or replace function public.reservar_insight(
  p_tenant_id  uuid,
  p_from       date,
  p_to         date,
  p_trigger    text,
  p_created_by uuid,
  p_modelo     text,
  p_teto_usd   numeric
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_tz  text;
  v_mes timestamptz;
  v_id  uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_tenant_id is null or p_from is null or p_to is null or p_from > p_to
     or p_trigger not in ('manual', 'semanal') or p_teto_usd is null then
    raise exception 'invalid_input: reserva de insight inválida' using errcode = '22023';
  end if;

  -- uma reserva por empresa de cada vez (solta no fim da transação)
  perform pg_advisory_xact_lock(hashtextextended('ai_insights:' || p_tenant_id::text, 0));

  if p_trigger = 'manual' and exists (
       select 1 from public.ai_insights
        where tenant_id = p_tenant_id and trigger = 'manual' and created_at > now() - interval '24 hours') then
    return jsonb_build_object('recusa', 'limite_diario');
  end if;
  if p_trigger = 'semanal' and exists (
       select 1 from public.ai_insights
        where tenant_id = p_tenant_id and trigger = 'semanal' and period_from = p_from and period_to = p_to) then
    return jsonb_build_object('recusa', 'ja_existe');
  end if;

  -- mês corrente no fuso da EMPRESA (nunca o do servidor)
  select coalesce(ns.timezone, 'America/Sao_Paulo') into v_tz from public.nina_settings ns where ns.tenant_id = p_tenant_id;
  v_tz := coalesce(v_tz, 'America/Sao_Paulo');
  v_mes := date_trunc('month', now() at time zone v_tz) at time zone v_tz;
  if (select coalesce(sum(custo_usd), 0) from public.ai_insights
       where tenant_id = p_tenant_id and created_at >= v_mes) >= p_teto_usd then
    return jsonb_build_object('recusa', 'teto_custo');
  end if;

  insert into public.ai_insights (tenant_id, period_from, period_to, trigger, created_by, modelo)
  values (p_tenant_id, p_from, p_to, p_trigger, p_created_by, p_modelo)
  returning id into v_id;
  return jsonb_build_object('id', v_id);
end;
$$;

revoke all on function public.reservar_insight(uuid, date, date, text, uuid, text, numeric) from public, anon, authenticated;
grant execute on function public.reservar_insight(uuid, date, date, text, uuid, text, numeric) to service_role;

comment on function public.reservar_insight(uuid, date, date, text, uuid, text, numeric) is
  'Codex R5 item 10: reserva atomica de insight (trava por empresa). manual: 1 a cada 24 h; semanal: 1 por periodo; teto de custo do mes no fuso da empresa. Cria a linha pendente. So service_role.';
