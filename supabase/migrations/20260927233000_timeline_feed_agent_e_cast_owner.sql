-- ============================================================================
-- Revisao final (27/09) — get_lead_timeline e tenant_activity_feed.
--
-- (1) AGENT VE SO O QUE A RLS DELE MOSTRA. As duas funcoes sao SECURITY
-- DEFINER e checavam so `is_tenant_member`: o agent recebia atividades, etapas,
-- eventos, notas e transferencias de deals e contatos de outros vendedores, que
-- a RLS de deals/contacts esconde dele (SEC03 do B4.1). Agora, quando o papel e
-- `agent`, cada fonte passa pelo mesmo helper da policy da tabela:
--   atividade, etapa, deal_event -> agent_sees_deal(tenant, deals.owner_id)
--   nota, transferencia          -> agent_sees_contact(tenant, contact_id)
-- A timeline recusa (42501, a mesma resposta de contato inexistente) contato
-- que o agent nao enxerga. owner, admin e viewer continuam vendo tudo.
--
-- (2) CAST DE UUID SO EM owner_id. `fo.id = (e.old_value #>> '{}')::uuid` no
-- ON do left join nao impede o cast em linha de title/value/priority/tags: se
-- o planner escolher hash join, 'Deal X'::uuid levanta 22P02 e derruba a
-- timeline e o feed inteiros. O cast vai dentro de `case when e.field =
-- 'owner_id'`, que so avalia o ramo quando a condicao e verdadeira.
--
-- Assinaturas e retornos NAO mudam: `create or replace`, grants mantidos.
-- SECURITY DEFINER: as duas BYPASSAM a RLS; o isolamento e o is_tenant_member
-- checado antes de qualquer leitura, o tenant_id repetido em todas as fontes e
-- joins, e o filtro de agent acima.
-- ============================================================================
create or replace function public.get_lead_timeline(
  p_contact_id uuid,
  p_limit      int default 50
)
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tenant_id uuid;
  v_limit     int;
  v_agent     boolean;
begin
  if p_contact_id is null then
    raise exception 'get_lead_timeline: p_contact_id e obrigatorio' using errcode = '22004';
  end if;

  if p_limit is null or p_limit < 1 then
    raise exception 'get_lead_timeline: p_limit tem que ser >= 1' using errcode = '22023';
  end if;

  v_limit := least(p_limit, 500);

  select c.tenant_id into v_tenant_id
    from public.contacts c
   where c.id = p_contact_id;

  if v_tenant_id is null or not public.is_tenant_member(v_tenant_id) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  v_agent := public.has_tenant_role(v_tenant_id, array['agent'::tenant_role]);

  -- Contato que a RLS de contacts esconde do agent: mesma resposta de contato
  -- inexistente, para o erro nao virar sonda.
  if v_agent and not public.agent_sees_contact(v_tenant_id, p_contact_id) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  return coalesce((
    select json_agg(
             json_build_object(
               'kind',        t.kind,
               'occurred_at', t.occurred_at,
               'actor_name',  t.actor_name,
               'title',       t.title,
               'body',        t.body,
               'meta',        t.meta
             )
             order by t.occurred_at desc
           )
      from (
      select u.*
        from (
        -- NOTAS. O contato ja passou pelo filtro de agent acima.
        select
          'note'::text                         as kind,
          n.created_at                         as occurred_at,
          tm.name                              as actor_name,
          null::text                           as title,
          n.body                               as body,
          jsonb_build_object(
            'note_id',         n.id,
            'conversation_id', n.conversation_id,
            'deal_id',         n.deal_id
          )                                    as meta
        from public.notes n
        left join public.team_members tm
               on tm.user_id   = n.author_id
              and tm.tenant_id = n.tenant_id
        where n.tenant_id  = v_tenant_id
          and n.contact_id = p_contact_id

        union all

        -- ATIVIDADES. Contato com dois deals de donos diferentes: o agent ve
        -- so as do deal que a RLS de deals mostra.
        select
          'activity'::text,
          coalesce(a.completed_at, a.scheduled_at, a.created_at),
          tm.name,
          a.title,
          a.description,
          jsonb_build_object(
            'type',         a.type,
            'completed_at', a.completed_at,
            'scheduled_at', a.scheduled_at,
            'created_at',   a.created_at
          )
        from public.deal_activities a
        join public.deals d
          on d.id        = a.deal_id
         and d.tenant_id = v_tenant_id
        left join public.team_members tm
               on tm.id        = a.created_by
              and tm.tenant_id = v_tenant_id
        where a.tenant_id  = v_tenant_id
          and d.contact_id = p_contact_id
          and (not v_agent or public.agent_sees_deal(v_tenant_id, d.owner_id))

        union all

        -- MUDANCAS DE ETAPA
        select
          'stage_move'::text,
          h.entered_at,
          null::text,
          case
            when h.from_stage_id is null then coalesce(ts.title, '(etapa removida)')
            else coalesce(fs.title, '(etapa removida)') || ' -> ' || coalesce(ts.title, '(etapa removida)')
          end,
          null::text,
          jsonb_build_object(
            'source',        h.source,
            'from_stage_id', h.from_stage_id,
            'to_stage_id',   h.to_stage_id
          )
        from public.deal_stage_history h
        join public.deals d
          on d.id        = h.deal_id
         and d.tenant_id = v_tenant_id
        left join public.pipeline_stages fs
               on fs.id        = h.from_stage_id
              and fs.tenant_id = v_tenant_id
        left join public.pipeline_stages ts
               on ts.id        = h.to_stage_id
              and ts.tenant_id = v_tenant_id
        where h.tenant_id  = v_tenant_id
          and d.contact_id = p_contact_id
          and (not v_agent or public.agent_sees_deal(v_tenant_id, d.owner_id))

        union all

        -- EVENTOS DO NEGOCIO
        select
          'deal_event'::text,
          e.created_at,
          tm.name,
          case e.field
            when 'owner_id' then 'Responsavel'
            when 'title'    then 'Titulo'
            when 'value'    then 'Valor'
            when 'priority' then 'Prioridade'
            when 'tags'     then 'Tags'
          end
          || ': '
          || case when e.field = 'owner_id' then coalesce(fo.name, '(sem responsavel)')
                  when e.field = 'tags'     then coalesce((select string_agg(x, ', ') from jsonb_array_elements_text(e.old_value) x), '(vazio)')
                  else coalesce(e.old_value #>> '{}', '(vazio)')
             end
          || ' -> '
          || case when e.field = 'owner_id' then coalesce(fn.name, '(sem responsavel)')
                  when e.field = 'tags'     then coalesce((select string_agg(x, ', ') from jsonb_array_elements_text(e.new_value) x), '(vazio)')
                  else coalesce(e.new_value #>> '{}', '(vazio)')
             end,
          null::text,
          jsonb_build_object(
            'deal_id',       e.deal_id,
            'field',         e.field,
            'old_value',     e.old_value,
            'new_value',     e.new_value,
            'actor_user_id', e.actor_user_id,
            'actor',         case when e.actor_user_id is null then 'sistema' else 'usuario' end
          )
        from public.deal_events e
        join public.deals d
          on d.id        = e.deal_id
         and d.tenant_id = v_tenant_id
        left join public.team_members tm
               on tm.user_id   = e.actor_user_id
              and tm.tenant_id = v_tenant_id
        left join public.team_members fo
               on fo.id        = case when e.field = 'owner_id' then (e.old_value #>> '{}')::uuid end
              and fo.tenant_id = v_tenant_id
        left join public.team_members fn
               on fn.id        = case when e.field = 'owner_id' then (e.new_value #>> '{}')::uuid end
              and fn.tenant_id = v_tenant_id
        where e.tenant_id  = v_tenant_id
          and d.contact_id = p_contact_id
          and (not v_agent or public.agent_sees_deal(v_tenant_id, d.owner_id))
          and not (
            e.field = 'owner_id'
            and exists (
              select 1
                from public.conversation_transfers ct
                join public.conversations c
                  on c.id        = ct.conversation_id
                 and c.tenant_id = v_tenant_id
               where ct.tenant_id  = v_tenant_id
                 and c.contact_id  = p_contact_id
                 and ct.created_at = e.created_at
            )
          )

        union all

        -- TRANSFERENCIAS. O contato ja passou pelo filtro de agent acima.
        select
          'transfer'::text,
          ct.created_at,
          tm.name,
          coalesce(fm.name, '(sem responsavel)') || ' -> ' || coalesce(tom.name, '(sem responsavel)'),
          ct.reason,
          jsonb_build_object(
            'conversation_id', ct.conversation_id,
            'deal_id',         ct.deal_id,
            'from_member_id',  ct.from_member_id,
            'to_member_id',    ct.to_member_id,
            'reason',          ct.reason
          )
        from public.conversation_transfers ct
        join public.conversations c
          on c.id        = ct.conversation_id
         and c.tenant_id = v_tenant_id
        left join public.team_members tm
               on tm.user_id   = ct.actor_user_id
              and tm.tenant_id = v_tenant_id
        left join public.team_members fm
               on fm.id        = ct.from_member_id
              and fm.tenant_id = v_tenant_id
        left join public.team_members tom
               on tom.id        = ct.to_member_id
              and tom.tenant_id = v_tenant_id
        where ct.tenant_id = v_tenant_id
          and c.contact_id = p_contact_id
        ) u
       order by u.occurred_at desc
       limit v_limit
      ) t
  ), '[]'::json);
end;
$$;

comment on function public.get_lead_timeline(uuid, int) is
  'Timeline do lead: notes, deal_activities, deal_stage_history, deal_events e conversation_transfers '
  'numa lista so, ordenada por occurred_at desc e limitada a p_limit (teto de 500). kind e '
  'note | activity | stage_move | deal_event | transfer. occurred_at de activity e '
  'coalesce(completed_at, scheduled_at, created_at). deal_event de owner_id com transferencia do mesmo '
  'contato no mesmo created_at e omitido (a transferencia representa a troca). actor_name e null em '
  'stage_move e quando o ator nao e membro; em deal_event, meta.actor = sistema quando nao havia auth.uid(). '
  'Agent: so contato que agent_sees_contact mostra, e so itens de deal que agent_sees_deal mostra. '
  'SECURITY DEFINER: bypassa RLS; is_tenant_member e checado antes de qualquer leitura e tenant_id se '
  'repete nas cinco fontes. Erros: 42501 insufficient_privilege, 22004 p_contact_id nulo, 22023 p_limit < 1.';

revoke all on function public.get_lead_timeline(uuid, int) from public;
grant execute on function public.get_lead_timeline(uuid, int) to authenticated;


create or replace function public.tenant_activity_feed(
  p_tenant_id uuid,
  p_desde     timestamptz,
  p_limit     int default 200
)
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_limit int;
  v_agent boolean;
begin
  if p_tenant_id is null or not public.is_tenant_member(p_tenant_id) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_desde is null then
    raise exception 'tenant_activity_feed: p_desde e obrigatorio' using errcode = '22004';
  end if;

  if p_limit is null or p_limit < 1 then
    raise exception 'tenant_activity_feed: p_limit tem que ser >= 1' using errcode = '22023';
  end if;

  v_limit := least(p_limit, 500);
  v_agent := public.has_tenant_role(p_tenant_id, array['agent'::tenant_role]);

  return coalesce((
    select json_agg(
             json_build_object(
               'kind',         t.kind,
               'occurred_at',  t.occurred_at,
               'actor_name',   t.actor_name,
               'title',        t.title,
               'body',         t.body,
               'meta',         t.meta,
               'contact_id',   t.contact_id,
               'contact_name', co.name
             )
             order by t.occurred_at desc
           )
      from (
      select u.*
        from (
        -- NOTAS
        select
          'note'::text                         as kind,
          n.created_at                         as occurred_at,
          tm.name                              as actor_name,
          null::text                           as title,
          n.body                               as body,
          jsonb_build_object(
            'note_id',         n.id,
            'conversation_id', n.conversation_id,
            'deal_id',         n.deal_id
          )                                    as meta,
          n.contact_id                         as contact_id
        from public.notes n
        left join public.team_members tm
               on tm.user_id   = n.author_id
              and tm.tenant_id = n.tenant_id
        where n.tenant_id = p_tenant_id
          and (not v_agent or public.agent_sees_contact(p_tenant_id, n.contact_id))

        union all

        -- ATIVIDADES
        select
          'activity'::text,
          coalesce(a.completed_at, a.scheduled_at, a.created_at),
          tm.name,
          a.title,
          a.description,
          jsonb_build_object(
            'type',         a.type,
            'completed_at', a.completed_at,
            'scheduled_at', a.scheduled_at,
            'created_at',   a.created_at
          ),
          d.contact_id
        from public.deal_activities a
        join public.deals d
          on d.id        = a.deal_id
         and d.tenant_id = p_tenant_id
        left join public.team_members tm
               on tm.id        = a.created_by
              and tm.tenant_id = p_tenant_id
        where a.tenant_id = p_tenant_id
          and (not v_agent or public.agent_sees_deal(p_tenant_id, d.owner_id))

        union all

        -- MUDANCAS DE ETAPA
        select
          'stage_move'::text,
          h.entered_at,
          null::text,
          case
            when h.from_stage_id is null then coalesce(ts.title, '(etapa removida)')
            else coalesce(fs.title, '(etapa removida)') || ' -> ' || coalesce(ts.title, '(etapa removida)')
          end,
          null::text,
          jsonb_build_object(
            'source',        h.source,
            'from_stage_id', h.from_stage_id,
            'to_stage_id',   h.to_stage_id
          ),
          d.contact_id
        from public.deal_stage_history h
        join public.deals d
          on d.id        = h.deal_id
         and d.tenant_id = p_tenant_id
        left join public.pipeline_stages fs
               on fs.id        = h.from_stage_id
              and fs.tenant_id = p_tenant_id
        left join public.pipeline_stages ts
               on ts.id        = h.to_stage_id
              and ts.tenant_id = p_tenant_id
        where h.tenant_id = p_tenant_id
          and (not v_agent or public.agent_sees_deal(p_tenant_id, d.owner_id))

        union all

        -- EVENTOS DO NEGOCIO. Mesmo dedupe da timeline.
        select
          'deal_event'::text,
          e.created_at,
          tm.name,
          case e.field
            when 'owner_id' then 'Responsavel'
            when 'title'    then 'Titulo'
            when 'value'    then 'Valor'
            when 'priority' then 'Prioridade'
            when 'tags'     then 'Tags'
          end
          || ': '
          || case when e.field = 'owner_id' then coalesce(fo.name, '(sem responsavel)')
                  when e.field = 'tags'     then coalesce((select string_agg(x, ', ') from jsonb_array_elements_text(e.old_value) x), '(vazio)')
                  else coalesce(e.old_value #>> '{}', '(vazio)')
             end
          || ' -> '
          || case when e.field = 'owner_id' then coalesce(fn.name, '(sem responsavel)')
                  when e.field = 'tags'     then coalesce((select string_agg(x, ', ') from jsonb_array_elements_text(e.new_value) x), '(vazio)')
                  else coalesce(e.new_value #>> '{}', '(vazio)')
             end,
          null::text,
          jsonb_build_object(
            'deal_id',       e.deal_id,
            'field',         e.field,
            'old_value',     e.old_value,
            'new_value',     e.new_value,
            'actor_user_id', e.actor_user_id,
            'actor',         case when e.actor_user_id is null then 'sistema' else 'usuario' end
          ),
          d.contact_id
        from public.deal_events e
        join public.deals d
          on d.id        = e.deal_id
         and d.tenant_id = p_tenant_id
        left join public.team_members tm
               on tm.user_id   = e.actor_user_id
              and tm.tenant_id = p_tenant_id
        left join public.team_members fo
               on fo.id        = case when e.field = 'owner_id' then (e.old_value #>> '{}')::uuid end
              and fo.tenant_id = p_tenant_id
        left join public.team_members fn
               on fn.id        = case when e.field = 'owner_id' then (e.new_value #>> '{}')::uuid end
              and fn.tenant_id = p_tenant_id
        where e.tenant_id = p_tenant_id
          and (not v_agent or public.agent_sees_deal(p_tenant_id, d.owner_id))
          and not (
            e.field = 'owner_id'
            and exists (
              select 1
                from public.conversation_transfers ct
                join public.conversations c
                  on c.id        = ct.conversation_id
                 and c.tenant_id = p_tenant_id
               where ct.tenant_id  = p_tenant_id
                 and c.contact_id  = d.contact_id
                 and ct.created_at = e.created_at
            )
          )

        union all

        -- TRANSFERENCIAS
        select
          'transfer'::text,
          ct.created_at,
          tm.name,
          coalesce(fm.name, '(sem responsavel)') || ' -> ' || coalesce(tom.name, '(sem responsavel)'),
          ct.reason,
          jsonb_build_object(
            'conversation_id', ct.conversation_id,
            'deal_id',         ct.deal_id,
            'from_member_id',  ct.from_member_id,
            'to_member_id',    ct.to_member_id,
            'reason',          ct.reason
          ),
          c.contact_id
        from public.conversation_transfers ct
        join public.conversations c
          on c.id        = ct.conversation_id
         and c.tenant_id = p_tenant_id
        left join public.team_members tm
               on tm.user_id   = ct.actor_user_id
              and tm.tenant_id = p_tenant_id
        left join public.team_members fm
               on fm.id        = ct.from_member_id
              and fm.tenant_id = p_tenant_id
        left join public.team_members tom
               on tom.id        = ct.to_member_id
              and tom.tenant_id = p_tenant_id
        where ct.tenant_id = p_tenant_id
          and (not v_agent or public.agent_sees_contact(p_tenant_id, c.contact_id))
        ) u
       where u.occurred_at >= p_desde
       order by u.occurred_at desc
       limit v_limit
      ) t
      left join public.contacts co
             on co.id        = t.contact_id
            and co.tenant_id = p_tenant_id
  ), '[]'::json);
end;
$$;

comment on function public.tenant_activity_feed(uuid, timestamptz, int) is
  'Feed de atividades do tenant: notes, deal_activities, deal_stage_history, deal_events e conversation_transfers '
  'com occurred_at >= p_desde, ordenado por occurred_at desc e limitado a p_limit (default 200, teto de 500). '
  'Item igual ao de get_lead_timeline (kind, occurred_at, actor_name, title, body, meta) + contact_id e contact_name. '
  'Mesmo dedupe: deal_event de owner_id com transferencia do mesmo contato no mesmo created_at e omitido. '
  'owner, admin e viewer leem tudo do tenant; agent so o que agent_sees_deal/agent_sees_contact mostram. '
  'SECURITY DEFINER: bypassa RLS; is_tenant_member e checado antes de qualquer leitura e tenant_id se repete '
  'nas cinco fontes e nos joins. Erros: 42501 insufficient_privilege (tenant nulo ou nao-membro), 22004 p_desde '
  'nulo, 22023 p_limit < 1.';

revoke all on function public.tenant_activity_feed(uuid, timestamptz, int) from public;
grant execute on function public.tenant_activity_feed(uuid, timestamptz, int) to authenticated;
