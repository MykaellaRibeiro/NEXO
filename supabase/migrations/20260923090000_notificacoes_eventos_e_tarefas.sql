-- Notificações in-app: eventos viram linha, tarefas viram query.
--
-- Destinatário é auth.users.id (recipient_user_id), NÃO team_members.id.
-- deals.owner_id e conversations.assigned_user_id guardam team_members.id; os dois
-- triggers resolvem team_members.id -> team_members.user_id antes de gravar, e NÃO gravam
-- quando essa ponte é nula. Tarefa não vira linha: sai de deal_activities, cujo dono é
-- deal_activities.user_id, que já é auth.users.id.
--
-- ATENÇÃO (service_role / SECURITY DEFINER): as duas funções de trigger e as três RPCs são
-- SECURITY DEFINER e portanto BYPASSAM RLS. É proposital — authenticated não tem INSERT em
-- notifications, então só trigger e service_role escrevem. Cada corpo filtra por
-- auth.uid() ou por tenant_id explícito; nenhum deles aceita id de destinatário vindo de fora.

-- ---------------------------------------------------------------------------
-- a) tabela
-- ---------------------------------------------------------------------------
create table if not exists public.notifications (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  recipient_user_id uuid not null,
  kind              text not null check (kind in ('stage_moved', 'conversation_assigned')),
  title             text not null,
  body              text,
  deal_id           uuid,
  conversation_id   uuid,
  contact_id        uuid,
  meta              jsonb,
  read_at           timestamptz,
  created_at        timestamptz not null default now()
);

comment on table public.notifications is
  'Notificação in-app. recipient_user_id é auth.users.id (não team_members.id). Escrita só por trigger/service_role.';
comment on column public.notifications.recipient_user_id is
  'auth.users.id do destinatário. Os triggers resolvem team_members.id -> team_members.user_id antes de gravar.';

create index if not exists notifications_destinatario_idx
  on public.notifications (tenant_id, recipient_user_id, read_at, created_at desc);

alter table public.notifications enable row level security;

-- Falha fechada: sem GRANT não há caminho, sem policy não há linha.
revoke all on table public.notifications from public, anon, authenticated;
grant select on table public.notifications to authenticated;
grant update (read_at) on table public.notifications to authenticated;

drop policy if exists notifications_select_proprias on public.notifications;
create policy notifications_select_proprias
  on public.notifications
  for select
  to authenticated
  using (recipient_user_id = auth.uid());

-- UPDATE só das próprias e só de read_at (a coluna é limitada pelo GRANT acima).
drop policy if exists notifications_update_proprias on public.notifications;
create policy notifications_update_proprias
  on public.notifications
  for update
  to authenticated
  using (recipient_user_id = auth.uid())
  with check (recipient_user_id = auth.uid());

-- Nenhuma policy de INSERT e nenhuma de DELETE para authenticated: é negado por ausência.

-- ---------------------------------------------------------------------------
-- b) trigger de mudança de etapa em deals
-- ---------------------------------------------------------------------------
create or replace function public.notificar_mudanca_de_etapa()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_destinatario uuid;
  v_tenant       uuid;
  v_de           text;
  v_para         text;
begin
  -- AFTER UPDATE OF dispara mesmo quando o SET repete o valor: só notifica se mudou mesmo.
  if new.stage_id is not distinct from old.stage_id then
    return null;
  end if;

  -- Sem dono não há destinatário. Não inventa nenhum.
  if new.owner_id is null then
    return null;
  end if;

  select m.user_id, m.tenant_id
    into v_destinatario, v_tenant
    from public.team_members m
   where m.id = new.owner_id;

  -- Dono sem ponte para auth.users: não há para quem endereçar.
  if v_destinatario is null then
    return null;
  end if;

  -- Não notifica quem fez a mudança de si mesmo.
  if auth.uid() is not null and auth.uid() = v_destinatario then
    return null;
  end if;

  v_tenant := coalesce(new.tenant_id, v_tenant);
  if v_tenant is null then
    return null;
  end if;

  select s.title into v_de   from public.pipeline_stages s where s.id = old.stage_id;
  select s.title into v_para from public.pipeline_stages s where s.id = new.stage_id;

  insert into public.notifications (
    tenant_id, recipient_user_id, kind, title, body, deal_id, contact_id, meta
  ) values (
    v_tenant,
    v_destinatario,
    'stage_moved',
    coalesce(nullif(btrim(new.title), ''), 'Negócio') || ': '
      || coalesce(v_de, 'sem etapa') || ' → ' || coalesce(v_para, 'sem etapa'),
    null,
    new.id,
    new.contact_id,
    jsonb_build_object(
      'from_stage_id',    old.stage_id,
      'to_stage_id',      new.stage_id,
      'from_stage_title', v_de,
      'to_stage_title',   v_para,
      'owner_member_id',  new.owner_id,
      'actor_user_id',    auth.uid()
    )
  );

  return null;
end;
$$;

revoke all on function public.notificar_mudanca_de_etapa() from public;

drop trigger if exists trg_deal_stage_notify on public.deals;
-- Nome escolhido para cair depois de trg_deal_stage_history e trg_deal_stage_ia_off na
-- ordem alfabética: a notificação é o último efeito da transição.
create trigger trg_deal_stage_notify
  after update of stage_id on public.deals
  for each row
  execute function public.notificar_mudanca_de_etapa();

-- ---------------------------------------------------------------------------
-- c) trigger de atribuição de conversa
-- ---------------------------------------------------------------------------
create or replace function public.notificar_atribuicao()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_destinatario uuid;
  v_tenant       uuid;
  v_contato      text;
begin
  if new.assigned_user_id is not distinct from old.assigned_user_id then
    return null;
  end if;

  if new.assigned_user_id is null then
    return null;
  end if;

  select m.user_id, m.tenant_id
    into v_destinatario, v_tenant
    from public.team_members m
   where m.id = new.assigned_user_id;

  if v_destinatario is null then
    return null;
  end if;

  if auth.uid() is not null and auth.uid() = v_destinatario then
    return null;
  end if;

  v_tenant := coalesce(new.tenant_id, v_tenant);
  if v_tenant is null then
    return null;
  end if;

  select c.name into v_contato from public.contacts c where c.id = new.contact_id;

  insert into public.notifications (
    tenant_id, recipient_user_id, kind, title, body, conversation_id, contact_id, meta
  ) values (
    v_tenant,
    v_destinatario,
    'conversation_assigned',
    'Conversa atribuída a você: ' || coalesce(nullif(btrim(v_contato), ''), 'contato sem nome'),
    null,
    new.id,
    new.contact_id,
    jsonb_build_object(
      'from_member_id', old.assigned_user_id,
      'to_member_id',   new.assigned_user_id,
      'actor_user_id',  auth.uid()
    )
  );

  return null;
end;
$$;

revoke all on function public.notificar_atribuicao() from public;

drop trigger if exists trg_conversation_assign_notify on public.conversations;
create trigger trg_conversation_assign_notify
  after update of assigned_user_id on public.conversations
  for each row
  execute function public.notificar_atribuicao();

-- ---------------------------------------------------------------------------
-- d) RPC get_my_notifications
-- ---------------------------------------------------------------------------
create or replace function public.get_my_notifications(
  p_limit       int     default 30,
  p_only_unread boolean default false
)
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_limit int;
  v_items json;
begin
  if v_uid is null then
    raise exception 'sem sessao' using errcode = '42501';
  end if;

  v_limit := least(greatest(coalesce(p_limit, 30), 1), 200);

  select coalesce(json_agg(t order by t.created_at desc), '[]'::json)
    into v_items
    from (
      select n.id, n.tenant_id, n.kind, n.title, n.body,
             n.deal_id, n.conversation_id, n.contact_id, n.meta,
             n.read_at, n.created_at
        from public.notifications n
       where n.recipient_user_id = v_uid
         and (not coalesce(p_only_unread, false) or n.read_at is null)
       order by n.created_at desc
       limit v_limit
    ) t;

  return json_build_object(
    'items',    v_items,
    'returned', json_array_length(v_items),
    'unread',   (select count(*) from public.notifications n
                  where n.recipient_user_id = v_uid and n.read_at is null),
    'limit',    v_limit
  );
end;
$$;

revoke all on function public.get_my_notifications(int, boolean) from public;
grant execute on function public.get_my_notifications(int, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- e) RPC mark_notifications_read
-- ---------------------------------------------------------------------------
create or replace function public.mark_notifications_read(
  p_ids uuid[] default null
)
returns json
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_updated int;
begin
  if v_uid is null then
    raise exception 'sem sessao' using errcode = '42501';
  end if;

  with alvo as (
    update public.notifications n
       set read_at = now()
     where n.recipient_user_id = v_uid          -- nunca marca de outra pessoa
       and n.read_at is null
       and (p_ids is null or n.id = any (p_ids))
    returning 1
  )
  select count(*)::int into v_updated from alvo;

  return json_build_object(
    'updated', v_updated,
    'unread',  (select count(*) from public.notifications n
                 where n.recipient_user_id = v_uid and n.read_at is null)
  );
end;
$$;

revoke all on function public.mark_notifications_read(uuid[]) from public;
grant execute on function public.mark_notifications_read(uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- f) RPC get_my_pending_counts — tarefa é query, não linha
-- ---------------------------------------------------------------------------
create or replace function public.get_my_pending_counts()
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'sem sessao' using errcode = '42501';
  end if;

  return (
    with tarefa as (
      -- Dono da tarefa é deal_activities.user_id, que já é auth.users.id.
      -- Fuso vem do tenant da própria atividade (nina_settings.timezone), não do servidor;
      -- fuso ausente ou inválido cai para UTC em vez de estourar a chamada.
      select da.scheduled_at,
             coalesce(
               (select ns.timezone
                  from public.nina_settings ns
                 where ns.tenant_id = da.tenant_id
                   and exists (select 1 from pg_timezone_names z where z.name = ns.timezone)),
               'UTC'
             ) as tz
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

revoke all on function public.get_my_pending_counts() from public;
grant execute on function public.get_my_pending_counts() to authenticated;
