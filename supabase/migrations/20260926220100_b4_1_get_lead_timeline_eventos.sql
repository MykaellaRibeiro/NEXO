-- ============================================================================
-- B4.1 passo 2 — get_lead_timeline ganha duas fontes: `deal_events` (kind
-- 'deal_event') e `conversation_transfers` (kind 'transfer').
--
-- Assinatura e retorno NÃO mudam (uuid, int) -> json, então `create or replace`.
-- As três fontes antigas ficam como estavam em 20260923010000.
--
-- TRANSFERÊNCIA x TROCA DE DONO. `transfer_conversation` muda o owner_id de
-- todos os deals do contato E grava uma linha em conversation_transfers, na
-- mesma transação. O deal_event de owner_id que tem uma transferência do mesmo
-- contato e tenant com o MESMO created_at é descartado: as duas escritas usam
-- now(), que é o instante da transação — o empate é por construção. A
-- transferência fica sendo a única linha daquela troca; troca direta de dono
-- continua aparecendo como deal_event.
--
-- SECURITY DEFINER: ESTA FUNÇÃO BYPASSA A RLS de notes, deal_activities,
-- deal_stage_history, deal_events, conversation_transfers, conversations,
-- deals, pipeline_stages e team_members. O isolamento é o `is_tenant_member`
-- checado ANTES de ler qualquer linha do lead, mais o `tenant_id` repetido em
-- TODAS as cinco fontes e em todos os joins.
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
begin
  if p_contact_id is null then
    raise exception 'get_lead_timeline: p_contact_id e obrigatorio' using errcode = '22004';
  end if;

  if p_limit is null or p_limit < 1 then
    raise exception 'get_lead_timeline: p_limit tem que ser >= 1' using errcode = '22023';
  end if;

  -- Teto de 500 para que um `p_limit` grande nao vire varredura. Nao e silencio:
  -- esta no COMMENT e no contrato do front.
  v_limit := least(p_limit, 500);

  -- 1. DE QUEM E O CONTATO. Contato inexistente e contato de outro tenant dao a
  -- MESMA resposta, para a mensagem de erro nao virar sonda de ids.
  select c.tenant_id into v_tenant_id
    from public.contacts c
   where c.id = p_contact_id;

  if v_tenant_id is null or not public.is_tenant_member(v_tenant_id) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  -- 2. AS CINCO FONTES. Nenhuma coluna de credencial, nenhum campo alem dos seis
  -- do contrato.
  --
  -- O `order by` e o `limit` ficam DENTRO da subconsulta `t`, antes do
  -- `json_agg`. Do lado de fora eles nao funcionam: a consulta externa e uma
  -- agregacao sem GROUP BY, entao `order by t.occurred_at` levanta 42803 — e o
  -- `limit` ali cortaria o ARRAY (deixando 1 elemento), nao os itens. Os dois
  -- erros sao o mesmo descuido, e e por isso que o recorte mora no lugar onde as
  -- linhas ainda sao linhas.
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
        -- NOTAS. `actor_name` sai de team_members pelo `user_id`, porque
        -- `author_id` e um `auth.uid()`.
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

        -- ATIVIDADES. `occurred_at` conta o que ACONTECEU: concluida vale pela
        -- conclusao, marcada vale pela marcacao, e so entao cai em quando foi
        -- digitada. As tres datas cruas vao em `meta` para o front rotular
        -- "agendado para" e "concluido em" sem uma segunda consulta.
        --
        -- `actor_name` vai ser null em tudo hoje: `created_by` esta NULL em 12 de
        -- 12 linhas. O join fica pronto para o dia em que alguem gravar a coluna.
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

        union all

        -- MUDANCAS DE ETAPA. `actor_name` e NULL porque a tabela nao tem
        -- `actor_id` — divida ja registrada. `source` ('usuario', 'automacao',
        -- 'criacao', 'desconhecido') vai em `meta`: e o mais fino que o banco
        -- sabe hoje sobre quem moveu.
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

        union all

        -- EVENTOS DO NEGOCIO. `title` e o campo com antes -> depois ja
        -- legivel (dono resolvido para nome); os valores crus vao em `meta`.
        -- `meta.actor` e 'sistema' quando o UPDATE nao tinha auth.uid().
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
               on e.field      = 'owner_id'
              and fo.id        = (e.old_value #>> '{}')::uuid
              and fo.tenant_id = v_tenant_id
        left join public.team_members fn
               on e.field      = 'owner_id'
              and fn.id        = (e.new_value #>> '{}')::uuid
              and fn.tenant_id = v_tenant_id
        where e.tenant_id  = v_tenant_id
          and d.contact_id = p_contact_id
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

        -- TRANSFERENCIAS. `actor_name` e quem transferiu; `title` e de quem
        -- -> para quem; `body` e o motivo.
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
  'SECURITY DEFINER: bypassa RLS; is_tenant_member e checado antes de qualquer leitura e tenant_id se '
  'repete nas cinco fontes. Erros: 42501 insufficient_privilege, 22004 p_contact_id nulo, 22023 p_limit < 1.';

revoke all on function public.get_lead_timeline(uuid, int) from public;
grant execute on function public.get_lead_timeline(uuid, int) to authenticated;
