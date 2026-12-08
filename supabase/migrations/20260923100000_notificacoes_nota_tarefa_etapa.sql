-- ============================================================================
-- Notificações in-app, parte 2: nota criada, tarefa criada e etapa criada.
--
-- Continua o desenho de 20260923090000: destinatário é SEMPRE auth.users.id em
-- notifications.recipient_user_id, nunca team_members.id. Quem resolve a ponte
-- team_members.id -> team_members.user_id é o trigger, antes de gravar.
--
-- REGRA QUE VALE PARA OS TRÊS: nunca notifica quem fez a ação, e quando não há
-- destinatário CLARO não grava nada. Não existe "manda para o tenant inteiro".
--
-- ATENÇÃO (SECURITY DEFINER / bypassa RLS): as três funções abaixo são SECURITY
-- DEFINER, como as duas que já existem — é o que permite gravar em notifications,
-- onde authenticated não tem INSERT. Por isso NENHUMA delas aceita destinatário
-- vindo de fora: o id é sempre derivado de new.tenant_id, e cada consulta que o
-- resolve filtra por esse mesmo tenant_id. É aqui que um vazamento entre
-- clientes aconteceria se o filtro saísse; ele não sai.
-- ============================================================================


-- ---------------------------------------------------------------------------
-- a) CHECK de notifications.kind — de 2 para 5 valores
-- ---------------------------------------------------------------------------
alter table public.notifications
  drop constraint if exists notifications_kind_check;

alter table public.notifications
  add constraint notifications_kind_check
  check (kind in (
    'stage_moved',
    'conversation_assigned',
    'note_created',
    'task_created',
    'stage_created'
  ));


-- ---------------------------------------------------------------------------
-- b) nota criada — AFTER INSERT em notes
--
-- ESCADA DE DESTINATÁRIO, nesta ordem, parando no primeiro que resolver:
--   1. dono do deal          (deals.owner_id -> team_members.user_id)
--   2. responsável da conversa mais recente do contato
--                            (conversations.assigned_user_id -> team_members.user_id)
--   3. owner do tenant       (tenant_members.role='owner', o mais antigo)
--      SOMENTE se o tenant tiver <= 3 membros em tenant_members.
--   4. nada — return sem gravar.
--
-- POR QUE O TETO DE 3 no degrau 3: em equipe pequena "a nota chegou ao dono" é
-- razoável, porque ele conhece todos os leads. Acima disso vira ruído para quem
-- não tem nada a ver com aquele lead, e notificação que é ruído deixa de ser
-- lida. Em 23/09 os 9 tenants têm <= 3 membros (o maior tem 3), então o teto
-- não corta ninguém hoje; ele existe para o dia em que cortar.
--
-- O AUTOR NUNCA É NOTIFICADO e isso NÃO cai para o degrau seguinte: se a escada
-- resolveu no próprio autor, o desfecho é não gravar. Notificar o owner porque
-- o dono do deal era o autor seria endereçar a notificação a quem a escada não
-- escolheu. notes.author_id já é auth.users.id (ver 20260923010000), então a
-- comparação é direta, sem passar por team_members.
-- ---------------------------------------------------------------------------
create or replace function public.notificar_nota()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant       uuid := new.tenant_id;
  v_deal         uuid;
  v_owner_member uuid;
  v_destinatario uuid;
  v_via          text;
  v_membros      int;
  v_contato      text;
begin
  if v_tenant is null then
    return null;
  end if;

  -- Degrau 1: o deal da própria nota quando houver; senão o mais recente do
  -- contato. Os dois SELECTs filtram por tenant — a nota não enxerga deal de
  -- outro cliente nem que o ponteiro deal_id (que não tem FK) aponte para lá.
  if new.deal_id is not null then
    select d.id, d.owner_id
      into v_deal, v_owner_member
      from public.deals d
     where d.id = new.deal_id
       and d.tenant_id = v_tenant;
  end if;

  if v_deal is null then
    select d.id, d.owner_id
      into v_deal, v_owner_member
      from public.deals d
     where d.contact_id = new.contact_id
       and d.tenant_id = v_tenant
     order by d.created_at desc
     limit 1;
  end if;

  if v_owner_member is not null then
    select m.user_id
      into v_destinatario
      from public.team_members m
     where m.id = v_owner_member
       and m.tenant_id = v_tenant;

    if v_destinatario is not null then
      v_via := 'deal_owner';
    end if;
  end if;

  -- Degrau 2: a conversa mais recente do contato QUE TENHA responsável. Uma
  -- conversa nova sem atribuição não deve apagar o responsável de uma anterior
  -- — o que se procura aqui é quem está cuidando do contato, não a última linha.
  if v_destinatario is null then
    select m.user_id
      into v_destinatario
      from public.conversations c
      join public.team_members m
        on m.id = c.assigned_user_id
       and m.tenant_id = v_tenant
     where c.contact_id = new.contact_id
       and c.tenant_id = v_tenant
       and c.assigned_user_id is not null
     order by coalesce(c.updated_at, c.created_at) desc
     limit 1;

    if v_destinatario is not null then
      v_via := 'conversation_assignee';
    end if;
  end if;

  -- Degrau 3: owner do tenant, só em equipe de até 3 pessoas.
  if v_destinatario is null then
    select count(*)
      into v_membros
      from public.tenant_members tm
     where tm.tenant_id = v_tenant;

    if v_membros <= 3 then
      select tm.user_id
        into v_destinatario
        from public.tenant_members tm
       where tm.tenant_id = v_tenant
         and tm.role = 'owner'
       order by tm.created_at asc, tm.id asc
       limit 1;

      if v_destinatario is not null then
        v_via := 'tenant_owner';
      end if;
    end if;
  end if;

  if v_destinatario is null then
    return null;
  end if;

  -- Quem escreveu não é avisado do que escreveu. Sem cair para o degrau seguinte.
  if v_destinatario = new.author_id then
    return null;
  end if;

  select c.name into v_contato from public.contacts c where c.id = new.contact_id;

  insert into public.notifications (
    tenant_id, recipient_user_id, kind, title, body,
    deal_id, conversation_id, contact_id, meta
  ) values (
    v_tenant,
    v_destinatario,
    'note_created',
    'Nova nota em ' || coalesce(nullif(btrim(v_contato), ''), 'contato sem nome'),
    left(new.body, 140),
    v_deal,
    new.conversation_id,
    new.contact_id,
    jsonb_build_object(
      'note_id',        new.id,
      'author_user_id', new.author_id,
      'via',            v_via,          -- deal_owner | conversation_assignee | tenant_owner
      'deal_id',        v_deal,
      'contact_id',     new.contact_id
    )
  );

  return null;
end;
$$;

revoke all on function public.notificar_nota() from public;

comment on function public.notificar_nota() is
  'AFTER INSERT em notes. Destinatário: dono do deal -> responsável da conversa mais '
  'recente -> owner do tenant (só se tenant_members <= 3). Nunca o autor. Sem '
  'destinatário, não grava.';

drop trigger if exists trg_note_notify on public.notes;
create trigger trg_note_notify
  after insert on public.notes
  for each row
  execute function public.notificar_nota();


-- ---------------------------------------------------------------------------
-- c) tarefa criada — AFTER INSERT em deal_activities
--
-- O QUE É TAREFA E O QUE É REGISTRO DO PASSADO: deal_activities guarda os dois.
-- Medido em 23/09 nas 12 linhas existentes — os 3 type='note' não têm
-- scheduled_at (2 deles têm completed_at) e são registro do que já aconteceu;
-- os 9 type='call' têm scheduled_at, 1 já concluído. O corte é
-- `scheduled_at IS NOT NULL AND completed_at IS NULL`: isola as 8 tarefas
-- futuras e descarta os 3 registros e a chamada já concluída. Notificar
-- histórico seria avisar a pessoa de algo que ela já fez.
--
-- created_by está NULL em 12 de 12 e NÃO é usado aqui para nada. O dono da
-- tarefa é deal_activities.user_id, que já é auth.users.id.
-- ---------------------------------------------------------------------------
create or replace function public.notificar_tarefa()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant  uuid := new.tenant_id;
  v_contato uuid;
begin
  -- Só tarefa futura. Registro do passado não notifica.
  if new.scheduled_at is null or new.completed_at is not null then
    return null;
  end if;

  if new.user_id is null or v_tenant is null then
    return null;
  end if;

  -- Tarefa que a pessoa criou para si mesma não vira aviso.
  if auth.uid() is not null and auth.uid() = new.user_id then
    return null;
  end if;

  -- Cinto de segurança do multi-tenant: como esta função bypassa RLS, o dono da
  -- tarefa precisa ser comprovadamente gente deste tenant antes de virar
  -- destinatário. Sem isto, um user_id qualquer gravado na linha entregaria uma
  -- notificação do tenant A para alguém de B.
  if not exists (
        select 1 from public.tenant_members tm
         where tm.tenant_id = v_tenant and tm.user_id = new.user_id
      )
     and not exists (
        select 1 from public.team_members m
         where m.tenant_id = v_tenant and m.user_id = new.user_id
      )
  then
    return null;
  end if;

  select d.contact_id
    into v_contato
    from public.deals d
   where d.id = new.deal_id
     and d.tenant_id = v_tenant;

  insert into public.notifications (
    tenant_id, recipient_user_id, kind, title, body,
    deal_id, contact_id, meta
  ) values (
    v_tenant,
    new.user_id,
    'task_created',
    'Nova tarefa: ' || coalesce(nullif(btrim(new.title), ''), 'sem título'),
    left(coalesce(new.description, ''), 140),
    new.deal_id,
    v_contato,
    jsonb_build_object(
      'activity_id',   new.id,
      'deal_id',       new.deal_id,
      'type',          new.type,
      'scheduled_at',  new.scheduled_at,
      'owner_user_id', new.user_id,
      'actor_user_id', auth.uid()
    )
  );

  return null;
end;
$$;

revoke all on function public.notificar_tarefa() from public;

comment on function public.notificar_tarefa() is
  'AFTER INSERT em deal_activities, só quando scheduled_at IS NOT NULL e completed_at '
  'IS NULL (tarefa futura, não registro do passado). Destinatário é user_id, que já é '
  'auth.users.id. Não notifica quem criou a tarefa para si mesmo.';

drop trigger if exists trg_task_notify on public.deal_activities;
create trigger trg_task_notify
  after insert on public.deal_activities
  for each row
  execute function public.notificar_tarefa();


-- ---------------------------------------------------------------------------
-- d) etapa criada — AFTER INSERT em pipeline_stages
--
-- Desde 20260923040000 criar etapa é só da plataforma: é a Wolf mexendo no
-- funil do cliente, e o cliente precisa saber. Destinatário é o owner do tenant
-- (tenant_members.role='owner', o mais antigo se houver mais de um).
--
-- POR QUE O GUARD DE pg_trigger_depth(): trg_seed_tenant_defaults é AFTER INSERT
-- em tenants e chama seed_tenant_defaults, que insere as 6 etapas de fábrica
-- (20260820140000:218-240 e a versão vigente em 20260917120000). Sem este guard,
-- todo cliente novo receberia 6 "Nova etapa no seu funil" no minuto em que a
-- conta nasce — e nenhuma delas é alguém mexendo no funil dele. Profundidade > 1
-- significa que o INSERT veio de dentro de outro trigger, que é exatamente o
-- caminho do seed; a criação pela tela da plataforma é um INSERT direto,
-- profundidade 1.
-- ---------------------------------------------------------------------------
create or replace function public.notificar_etapa_criada()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant       uuid := new.tenant_id;
  v_destinatario uuid;
begin
  if v_tenant is null then
    return null;
  end if;

  -- Etapa nascida do seed do tenant não é mudança no funil: é o funil nascendo.
  if pg_trigger_depth() > 1 then
    return null;
  end if;

  select tm.user_id
    into v_destinatario
    from public.tenant_members tm
   where tm.tenant_id = v_tenant
     and tm.role = 'owner'
   order by tm.created_at asc, tm.id asc
   limit 1;

  -- Tenant sem owner não tem a quem avisar.
  if v_destinatario is null then
    return null;
  end if;

  -- Se o próprio owner criou a etapa, ele não precisa ser avisado dela.
  if auth.uid() is not null and auth.uid() = v_destinatario then
    return null;
  end if;

  insert into public.notifications (
    tenant_id, recipient_user_id, kind, title, body, meta
  ) values (
    v_tenant,
    v_destinatario,
    'stage_created',
    'Nova etapa no seu funil: ' || coalesce(nullif(btrim(new.title), ''), 'sem título'),
    null,
    jsonb_build_object(
      'stage_id',      new.id,
      'stage_title',   new.title,
      'position',      new.position,
      'is_ai_managed', new.is_ai_managed,
      'ia_atende',     new.ia_atende,
      'actor_user_id', auth.uid()
    )
  );

  return null;
end;
$$;

revoke all on function public.notificar_etapa_criada() from public;

comment on function public.notificar_etapa_criada() is
  'AFTER INSERT em pipeline_stages. Destinatário é o owner do tenant (o mais antigo). '
  'Não grava no seed do tenant (pg_trigger_depth() > 1) nem quando o próprio owner criou.';

drop trigger if exists trg_stage_created_notify on public.pipeline_stages;
create trigger trg_stage_created_notify
  after insert on public.pipeline_stages
  for each row
  execute function public.notificar_etapa_criada();
