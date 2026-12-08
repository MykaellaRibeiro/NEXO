-- ============================================================================
-- B4.2 — tenant_activity_feed: o feed da pagina Atividades.
--
-- Mesmas cinco fontes, mesmo item e mesma regra de dedupe do get_lead_timeline
-- (20260926220100), mas recortadas por TENANT e por `p_desde` em vez de por
-- contato. O item ganha `contact_id` e `contact_name`.
--
-- `p_tenant_id` e SELETOR, nao prova: a prova e `is_tenant_member`. Tenant nulo
-- e nao-membro dao a MESMA resposta (42501). Qualquer papel le (viewer
-- inclusive), porque `is_tenant_member` nao olha papel.
--
-- `p_desde` corta por `occurred_at` (o mesmo campo que ordena). Atividade
-- agendada para o futuro tem occurred_at no futuro e entra no topo, como na
-- timeline.
--
-- SECURITY DEFINER: ESTA FUNCAO BYPASSA A RLS de notes, deal_activities,
-- deal_stage_history, deal_events, conversation_transfers, conversations,
-- deals, contacts, pipeline_stages e team_members. O isolamento e o
-- `is_tenant_member` checado ANTES de qualquer leitura, mais o `tenant_id`
-- repetido em TODAS as cinco fontes e em todos os joins.
-- ============================================================================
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

  -- `order by` e `limit` dentro de `t`, antes do `json_agg` (mesma razao da
  -- timeline). O join com contacts fica FORA do recorte: resolve nome so dos
  -- itens que sobreviveram ao limite.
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

        union all

        -- EVENTOS DO NEGOCIO. Mesmo dedupe da timeline: o deal_event de
        -- owner_id com transferencia do mesmo contato e tenant no mesmo
        -- created_at sai; a transferencia representa a troca.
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
               on e.field      = 'owner_id'
              and fo.id        = (e.old_value #>> '{}')::uuid
              and fo.tenant_id = p_tenant_id
        left join public.team_members fn
               on e.field      = 'owner_id'
              and fn.id        = (e.new_value #>> '{}')::uuid
              and fn.tenant_id = p_tenant_id
        where e.tenant_id = p_tenant_id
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
  'Qualquer membro le (viewer inclusive). SECURITY DEFINER: bypassa RLS; is_tenant_member e checado antes de '
  'qualquer leitura e tenant_id se repete nas cinco fontes e nos joins. Erros: 42501 insufficient_privilege '
  '(tenant nulo ou nao-membro), 22004 p_desde nulo, 22023 p_limit < 1.';

revoke all on function public.tenant_activity_feed(uuid, timestamptz, int) from public;
grant execute on function public.tenant_activity_feed(uuid, timestamptz, int) to authenticated;
