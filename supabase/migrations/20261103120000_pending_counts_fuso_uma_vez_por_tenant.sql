-- ============================================================================
-- H03.4b — get_my_pending_counts sem pg_timezone_names POR TAREFA
--
-- O DEFEITO (EXPLAIN em 03/11): a RPC levava ~790 ms com 8 tarefas. O CTE
-- `tarefa` de 20260923090000:328-344 resolvia o fuso numa subconsulta
-- correlacionada POR TAREFA, e cada uma fazia `exists` em pg_timezone_names —
-- uma função que lê o catálogo de fusos inteiro (1.196 linhas, ~55 ms) a cada
-- chamada. As tabelas são pequenas (904 buffers, tudo em cache): índice não
-- resolve, o custo é o catálogo.
--
-- O CONSERTO: o fuso é resolvido UMA VEZ por tenant distinto das tarefas
-- abertas do usuário (em geral 1), com a MESMA regra de hoje — o `timezone`
-- de nina_settings do tenant se o nome está EXATAMENTE em pg_timezone_names,
-- senão 'UTC' (também para tenant sem nina_settings e tarefa sem tenant).
-- A validação por `AT TIME ZONE` foi descartada de propósito: ela aceita
-- caixa diferente, abreviação e deslocamento que o catálogo recusa, e mudaria
-- `today_tasks` para esses tenants.
--
-- IGUAL A 20260923090000:313-355: assinatura (sem argumentos), retorno json,
-- STABLE, SECURITY DEFINER, search_path, os três campos do JSON e as fórmulas
-- de `unread_notifications`, `overdue_tasks` e `today_tasks`. Os grants
-- (:357-358) seguem valendo: create or replace preserva os privilégios.
-- ============================================================================
create or replace function public.get_my_pending_counts()
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_fusos jsonb := '{}'::jsonb;   -- tenant_id -> fuso resolvido
  r       record;
begin
  if v_uid is null then
    raise exception 'sem sessao' using errcode = '42501';
  end if;

  -- Dono da tarefa é deal_activities.user_id, que já é auth.users.id.
  -- Fuso vem do tenant da própria atividade (nina_settings.timezone), não do
  -- servidor; fuso ausente ou fora do catálogo cai para UTC. UMA consulta a
  -- pg_timezone_names por tenant, não por tarefa.
  for r in
    select distinct da.tenant_id, ns.timezone
      from public.deal_activities da
      left join public.nina_settings ns on ns.tenant_id = da.tenant_id
     where da.user_id = v_uid
       and da.completed_at is null
       and da.scheduled_at is not null
  loop
    v_fusos := v_fusos || jsonb_build_object(
      coalesce(r.tenant_id::text, ''),
      case when exists (select 1 from pg_timezone_names z where z.name = r.timezone)
           then r.timezone else 'UTC' end
    );
  end loop;

  return (
    with tarefa as (
      select da.scheduled_at,
             coalesce(v_fusos ->> coalesce(da.tenant_id::text, ''), 'UTC') as tz
        from public.deal_activities da
       where da.user_id = v_uid
         and da.completed_at is null
         and da.scheduled_at is not null
    )
    select json_build_object(
      'unread_notifications', (select count(*)::int from public.notifications n
                                where n.recipient_user_id = v_uid and n.read_at is null),
      'overdue_tasks',        (select count(*)::int from tarefa where scheduled_at <= now()),
      'today_tasks',          (select count(*)::int from tarefa
                                where (scheduled_at at time zone tz)::date
                                    = (now() at time zone tz)::date)
    )
  );
end;
$$;
