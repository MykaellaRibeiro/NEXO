-- ============================================================================
-- B3.3 + B3.5 — a tabela `notes` e a RPC `get_lead_timeline`.
--
-- POR QUE UMA TABELA E NAO `deal_activities`: a reclamacao era exatamente "nota
-- vira atividade". Hoje ha 3 linhas com `type='note'` em `deal_activities`
-- (27/08 e 21/09) — elas ficam onde estao e seguem aparecendo na timeline como
-- `activity`. Divida registrada em docs/NEXO-2.0-PASSO-A-PASSO.md.
--
-- POR QUE NAO ENCOSTAR EM `contacts.notes` / `deals.notes`: sao colunas de texto
-- livre com 2 e 0 linhas preenchidas. Migrar e decisao propria, nao rodape deste
-- passo.
--
-- IMUTABILIDADE: `notes` nasce sem policy de UPDATE e sem policy de DELETE, e o
-- grant tambem nao os inclui. Nota de vendedor e registro do que ele pensou
-- naquele momento; poder reescrever depois transforma o historico em opiniao
-- atual. Duas barreiras, nao uma: sem grant e sem policy.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- (a) notes
--
-- `author_id` GUARDA `auth.uid()`, NAO `team_members.id` — e isso DIVERGE de
-- `conversations.assigned_user_id`, que guarda `team_members.id`. A divergencia
-- e deliberada e tem motivo: responsavel e um papel do time, atribuivel e
-- transferivel; autor de nota e quem estava logado quando escreveu, e isso nao
-- se transfere. O nome sai por `team_members.user_id = author_id`, resolvido na
-- leitura — se a pessoa sair do time, a nota continua dela e o nome some, que e
-- o desfecho certo.
--
-- `conversation_id` e `deal_id` ficam SEM foreign key, de proposito: a nota
-- sobrevive ao deal que a originou. Com `ON DELETE CASCADE` ela sumiria junto;
-- com `RESTRICT` ela impediria apagar o deal. As duas sao piores que um ponteiro
-- que pode envelhecer.
-- ----------------------------------------------------------------------------
create table if not exists public.notes (
  id              uuid        primary key default gen_random_uuid(),
  tenant_id       uuid        not null references public.tenants(id)  on delete cascade,
  contact_id      uuid        not null references public.contacts(id) on delete cascade,
  conversation_id uuid        null,
  deal_id         uuid        null,
  author_id       uuid        not null,
  body            text        not null,
  created_at      timestamptz not null default now(),
  constraint notes_body_length_check check (length(body) between 1 and 4000)
);

-- A ordem da timeline e (tenant, contato, mais recente primeiro) — o indice tem
-- a mesma forma da consulta, para a leitura do drawer nao varrer a tabela.
create index if not exists notes_tenant_contact_created_idx
  on public.notes (tenant_id, contact_id, created_at desc);

comment on table public.notes is
  'Nota do vendedor sobre um lead. Imutavel: sem policy de UPDATE ou DELETE. '
  'author_id guarda auth.uid() (auth.users), NAO team_members.id — diverge de '
  'conversations.assigned_user_id de proposito.';

comment on column public.notes.author_id is
  'auth.uid() de quem escreveu. O nome sai por team_members.user_id = author_id no tenant.';

alter table public.notes enable row level security;

-- LEITURA: qualquer membro do tenant. Nota e do time, como a meta.
create policy "Members read tenant notes"
  on public.notes
  for select
  using (public.is_tenant_member(tenant_id));

-- ESCRITA: membro do tenant, E SO EM NOME DE SI MESMO. O `author_id = auth.uid()`
-- no WITH CHECK e o que impede alguem de gravar uma nota assinada por outra
-- pessoa — sem ele, "membro do tenant" bastaria para forjar autoria dentro do
-- proprio time.
create policy "Members insert own tenant notes"
  on public.notes
  for insert
  with check (
    public.is_tenant_member(tenant_id)
    and author_id = auth.uid()
  );

-- NENHUMA POLICY DE UPDATE OU DELETE. A ausencia e a regra, nao um esquecimento:
-- com RLS ligada, o que nao tem policy e negado.

-- E o grant repete a regra no outro nivel. `revoke` primeiro porque o Supabase
-- concede por default privileges, entao sem ele `authenticated` chegaria aqui
-- com UPDATE e DELETE ja na mao.
revoke all on table public.notes from anon, authenticated;
grant select, insert on table public.notes to authenticated;


-- ----------------------------------------------------------------------------
-- (b) get_lead_timeline — as tres fontes numa lista so.
--
-- SECURITY DEFINER: ESTA FUNCAO BYPASSA A RLS de notes, deal_activities,
-- deal_stage_history, deals, pipeline_stages e team_members. O isolamento e o
-- `is_tenant_member` checado ANTES de ler qualquer linha do lead, mais o
-- `tenant_id` repetido em TODAS as tres fontes e em todos os joins de nome.
-- ----------------------------------------------------------------------------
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

  -- 2. AS TRES FONTES. Nenhuma coluna de credencial, nenhum campo alem dos seis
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
        ) u
       order by u.occurred_at desc
       limit v_limit
      ) t
  ), '[]'::json);
end;
$$;

comment on function public.get_lead_timeline(uuid, int) is
  'Timeline do lead: notes, deal_activities e deal_stage_history numa lista so, ordenada por '
  'occurred_at desc e limitada a p_limit (teto de 500). kind e note | activity | stage_move. '
  'occurred_at de activity e coalesce(completed_at, scheduled_at, created_at). actor_name e '
  'null em stage_move (a tabela nao tem actor_id) e hoje tambem em activity (created_by esta '
  'NULL em todas as linhas). SECURITY DEFINER: bypassa RLS; is_tenant_member e checado antes '
  'de qualquer leitura e tenant_id se repete nas tres fontes. '
  'Erros: 42501 insufficient_privilege, 22004 p_contact_id nulo, 22023 p_limit < 1.';

revoke all on function public.get_lead_timeline(uuid, int) from public;
grant execute on function public.get_lead_timeline(uuid, int) to authenticated;
