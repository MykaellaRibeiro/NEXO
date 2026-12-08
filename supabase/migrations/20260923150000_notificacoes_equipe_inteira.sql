-- ============================================================================
-- Notificação passa a avisar a EQUIPE INTEIRA do tenant, menos quem agiu.
--
-- REGRA NOVA, para os 6 kinds: destinatário deixa de ser "o responsável" e passa
-- a ser TODO `team_members` do tenant com `user_id` não nulo, EXCETO quem
-- executou a ação. Uma linha de `notifications` por pessoa.
--
-- O QUE SAI: as escadas de fallback (`deal_owner → conversation_assignee →
-- tenant_owner`), o teto de 3 membros que as governava, e o campo `meta.via`.
-- Elas existiam para escolher UM destinatário; com "todos", não há o que
-- escolher. Registrado em docs/NEXO-2.0-PASSO-A-PASSO.md, "fora do escopo".
--
-- O QUE FICA: os portões de CADA evento, que dizem se o evento é notificável —
-- não quem recebe. Mensagem tem de ser do lead; tarefa tem de ser futura e não
-- concluída; etapa não notifica no seed do tenant; atribuição só quando muda
-- para não-nulo. Um único portão saiu: `new_message` não exige mais
-- `assigned_user_id`, porque exigir dono contradiz a regra de avisar todos — e
-- com ele o kind avisava ninguém (0 mensagens em 7 dias passavam por lá).
--
-- SEM TRIGGER NOVO, SEM KIND NOVO, SEM MEXER NO CHECK. São 6 CREATE OR REPLACE
-- das funções que os 6 triggers já chamam.
-- ============================================================================


-- ---------------------------------------------------------------------------
-- a) destinatarios_do_tenant — o único lugar onde "quem recebe" é decidido
--
-- POR QUE UM HELPER: a mesma regra vale para seis funções. Escrita seis vezes,
-- ela vira seis escritores divergentes da mesma coisa no primeiro ajuste — que é
-- um padrão que este repo já tem histórico de produzir. Teto e exclusão do ator
-- moram aqui, e só aqui.
--
-- p_actor_user_id NULO É CASO NORMAL, não erro: no `new_message` quem age é o
-- lead, e no `stage_created` e nos caminhos de service_role não há `auth.uid()`.
-- Nesses casos ninguém é excluído e TODOS os membros recebem.
--
-- O TETO DE 10: acima de 10 membros, avisar todo mundo de tudo deixa de ser
-- aviso e vira ruído — 30 vendedores recebendo cada movimento de cada card é o
-- fim da utilidade do sino. Passando de 10, a função devolve SÓ
-- p_fallback_user_id, que é o responsável que a função chamadora resolveu do
-- jeito antigo. Hoje nenhum tenant chega perto: o maior tem 3.
--
-- POR QUE O TERCEIRO PARÂMETRO: o teto precisa morar num lugar só, mas "quem é o
-- responsável" é diferente em cada kind (dono do card, dono da tarefa, owner do
-- tenant...). Quem sabe disso é a função chamadora; quem sabe do teto é esta. O
-- parâmetro é a costura entre as duas.
--
-- ATENÇÃO (SECURITY DEFINER / bypassa RLS): esta função devolve `user_id` de um
-- tenant a partir de um id recebido por parâmetro. Por isso ela NÃO é concedida
-- a `authenticated` — se fosse, qualquer cliente logado enumeraria os usuários
-- de qualquer outro passando o tenant_id dele. Só as funções de trigger, que
-- rodam como dono, a chamam, e todas derivam p_tenant_id da linha que estão
-- gravando.
-- ---------------------------------------------------------------------------
create or replace function public.destinatarios_do_tenant(
  p_tenant_id        uuid,
  p_actor_user_id    uuid,
  p_fallback_user_id uuid default null
)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  with membros as (
    select distinct m.user_id
      from public.team_members m
     where m.tenant_id = p_tenant_id
       and m.user_id is not null
  ),
  quantos as (select count(*)::int as n from membros)
  -- Até 10 membros: a equipe inteira, menos quem agiu.
  select m.user_id
    from membros m, quantos q
   where q.n <= 10
     and (p_actor_user_id is null or m.user_id <> p_actor_user_id)
  union
  -- Acima de 10: só o responsável que a chamadora resolveu.
  select p_fallback_user_id
    from quantos q
   where q.n > 10
     and p_fallback_user_id is not null
     and (p_actor_user_id is null or p_fallback_user_id <> p_actor_user_id);
$$;

revoke all on function public.destinatarios_do_tenant(uuid, uuid, uuid) from public, anon, authenticated;

comment on function public.destinatarios_do_tenant(uuid, uuid, uuid) is
  'Quem recebe notificacao no tenant: todos os team_members com user_id, menos o ator. '
  'Acima de 10 membros devolve so p_fallback_user_id (o responsavel). p_actor_user_id NULL '
  '(lead, service_role) e caso normal: nao exclui ninguem. NAO conceder a authenticated.';


-- ---------------------------------------------------------------------------
-- b) stage_moved
-- ---------------------------------------------------------------------------
create or replace function public.notificar_mudanca_de_etapa()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant      uuid;
  v_responsavel uuid;
  v_de          text;
  v_para        text;
begin
  if new.stage_id is not distinct from old.stage_id then
    return null;
  end if;

  v_tenant := new.tenant_id;

  -- O dono do card deixa de decidir QUEM recebe; ele sobra só como responsável
  -- para o caso de teto estourado (acima de 10 membros).
  if new.owner_id is not null then
    select m.user_id into v_responsavel
      from public.team_members m
     where m.id = new.owner_id
       and (v_tenant is null or m.tenant_id = v_tenant);
    if v_tenant is null then
      select m.tenant_id into v_tenant from public.team_members m where m.id = new.owner_id;
    end if;
  end if;

  if v_tenant is null then
    return null;
  end if;

  select s.title into v_de   from public.pipeline_stages s where s.id = old.stage_id;
  select s.title into v_para from public.pipeline_stages s where s.id = new.stage_id;

  insert into public.notifications (
    tenant_id, recipient_user_id, kind, title, body, deal_id, contact_id, meta
  )
  select
    v_tenant,
    r.user_id,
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
    from public.destinatarios_do_tenant(v_tenant, auth.uid(), v_responsavel) as r(user_id);

  return null;
end;
$$;

revoke all on function public.notificar_mudanca_de_etapa() from public;


-- ---------------------------------------------------------------------------
-- c) conversation_assigned
--
-- TÍTULO MUDOU, e precisava: "Conversa atribuída a você" era verdade quando o
-- único destinatário era o próprio atribuído. Mandando para a equipe inteira,
-- "a você" seria falso para todo mundo menos uma pessoa. Agora o título nomeia
-- quem recebeu a conversa.
-- ---------------------------------------------------------------------------
create or replace function public.notificar_atribuicao()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant      uuid;
  v_responsavel uuid;
  v_nome_membro text;
  v_contato     text;
begin
  if new.assigned_user_id is not distinct from old.assigned_user_id then
    return null;
  end if;

  if new.assigned_user_id is null then
    return null;
  end if;

  select m.user_id, m.tenant_id, m.name
    into v_responsavel, v_tenant, v_nome_membro
    from public.team_members m
   where m.id = new.assigned_user_id;

  v_tenant := coalesce(new.tenant_id, v_tenant);
  if v_tenant is null then
    return null;
  end if;

  select c.name into v_contato from public.contacts c where c.id = new.contact_id;

  insert into public.notifications (
    tenant_id, recipient_user_id, kind, title, body, conversation_id, contact_id, meta
  )
  select
    v_tenant,
    r.user_id,
    'conversation_assigned',
    'Conversa de ' || coalesce(nullif(btrim(v_contato), ''), 'contato sem nome')
      || ' atribuída a ' || coalesce(nullif(btrim(v_nome_membro), ''), 'um membro da equipe'),
    null,
    new.id,
    new.contact_id,
    jsonb_build_object(
      'from_member_id',    old.assigned_user_id,
      'to_member_id',      new.assigned_user_id,
      'to_member_name',    v_nome_membro,
      'to_member_user_id', v_responsavel,
      'actor_user_id',     auth.uid()
    )
    from public.destinatarios_do_tenant(v_tenant, auth.uid(), v_responsavel) as r(user_id);

  return null;
end;
$$;

revoke all on function public.notificar_atribuicao() from public;


-- ---------------------------------------------------------------------------
-- d) note_created
-- ---------------------------------------------------------------------------
create or replace function public.notificar_nota()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant      uuid := new.tenant_id;
  v_deal        uuid;
  v_owner_membro uuid;
  v_responsavel uuid;
  v_contato     text;
begin
  if v_tenant is null then
    return null;
  end if;

  -- Continua resolvendo o deal para preencher notifications.deal_id e para ter
  -- um responsável caso o teto de 10 seja estourado.
  if new.deal_id is not null then
    select d.id, d.owner_id into v_deal, v_owner_membro
      from public.deals d where d.id = new.deal_id and d.tenant_id = v_tenant;
  end if;

  if v_deal is null then
    select d.id, d.owner_id into v_deal, v_owner_membro
      from public.deals d
     where d.contact_id = new.contact_id and d.tenant_id = v_tenant
     order by d.created_at desc limit 1;
  end if;

  if v_owner_membro is not null then
    select m.user_id into v_responsavel
      from public.team_members m where m.id = v_owner_membro and m.tenant_id = v_tenant;
  end if;

  if v_responsavel is null then
    select m.user_id into v_responsavel
      from public.conversations c
      join public.team_members m on m.id = c.assigned_user_id and m.tenant_id = v_tenant
     where c.contact_id = new.contact_id and c.tenant_id = v_tenant
       and c.assigned_user_id is not null
     order by coalesce(c.updated_at, c.created_at) desc
     limit 1;
  end if;

  select c.name into v_contato from public.contacts c where c.id = new.contact_id;

  insert into public.notifications (
    tenant_id, recipient_user_id, kind, title, body,
    deal_id, conversation_id, contact_id, meta
  )
  select
    v_tenant,
    r.user_id,
    'note_created',
    'Nova nota em ' || coalesce(nullif(btrim(v_contato), ''), 'contato sem nome'),
    left(new.body, 140),
    v_deal,
    new.conversation_id,
    new.contact_id,
    jsonb_build_object(
      'note_id',        new.id,
      'author_user_id', new.author_id,
      'actor_user_id',  auth.uid(),
      'deal_id',        v_deal,
      'contact_id',     new.contact_id
    )
    from public.destinatarios_do_tenant(v_tenant, coalesce(auth.uid(), new.author_id), v_responsavel) as r(user_id);

  return null;
end;
$$;

revoke all on function public.notificar_nota() from public;


-- ---------------------------------------------------------------------------
-- e) task_created
--
-- TÍTULO MUDOU, pelo mesmo motivo do conversation_assigned: a tarefa é de uma
-- pessoa, e agora o aviso vai para todas. O título passa a dizer de quem é.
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
  v_nome    text;
begin
  if new.scheduled_at is null or new.completed_at is not null then
    return null;
  end if;

  if v_tenant is null then
    return null;
  end if;

  select d.contact_id into v_contato
    from public.deals d where d.id = new.deal_id and d.tenant_id = v_tenant;

  select m.name into v_nome
    from public.team_members m
   where m.tenant_id = v_tenant and m.user_id = new.user_id
   order by m.created_at asc, m.id asc
   limit 1;

  insert into public.notifications (
    tenant_id, recipient_user_id, kind, title, body, deal_id, contact_id, meta
  )
  select
    v_tenant,
    r.user_id,
    'task_created',
    'Nova tarefa para ' || coalesce(nullif(btrim(v_nome), ''), 'a equipe') || ': '
      || coalesce(nullif(btrim(new.title), ''), 'sem título'),
    left(coalesce(new.description, ''), 140),
    new.deal_id,
    v_contato,
    jsonb_build_object(
      'activity_id',   new.id,
      'deal_id',       new.deal_id,
      'type',          new.type,
      'scheduled_at',  new.scheduled_at,
      'owner_user_id', new.user_id,
      'owner_name',    v_nome,
      'actor_user_id', auth.uid()
    )
    from public.destinatarios_do_tenant(v_tenant, auth.uid(), new.user_id) as r(user_id);

  return null;
end;
$$;

revoke all on function public.notificar_tarefa() from public;


-- ---------------------------------------------------------------------------
-- f) stage_created
--
-- O ator aqui é o platform_admin, que NÃO é membro do tenant do cliente: o
-- `auth.uid()` dele não casa com ninguém em team_members, então ninguém é
-- excluído e a equipe inteira do cliente é avisada. É o desfecho certo — é a
-- Wolf mexendo no funil deles.
-- ---------------------------------------------------------------------------
create or replace function public.notificar_etapa_criada()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant      uuid := new.tenant_id;
  v_responsavel uuid;
begin
  if v_tenant is null then
    return null;
  end if;

  -- Etapa nascida do seed do tenant não é mudança no funil: é o funil nascendo.
  if pg_trigger_depth() > 1 then
    return null;
  end if;

  select tm.user_id into v_responsavel
    from public.tenant_members tm
   where tm.tenant_id = v_tenant and tm.role = 'owner'
   order by tm.created_at asc, tm.id asc
   limit 1;

  insert into public.notifications (
    tenant_id, recipient_user_id, kind, title, body, meta
  )
  select
    v_tenant,
    r.user_id,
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
    from public.destinatarios_do_tenant(v_tenant, auth.uid(), v_responsavel) as r(user_id);

  return null;
end;
$$;

revoke all on function public.notificar_etapa_criada() from public;


-- ---------------------------------------------------------------------------
-- g) new_message
--
-- PORTÃO REMOVIDO: `assigned_user_id is not null` saiu. Exigir dono era o
-- pré-requisito da regra antiga (avisar O responsável) e contradiz a nova
-- (avisar todos). Medido em 23/09: com o portão, 0 mensagens em 7 dias
-- passavam; sem ele, 91 em 7 conversas. `status = 'human'` FICA — o portão que
-- continua fazendo sentido é "já é atendimento humano", não "já tem dono".
--
-- ANTI-INUNDAÇÃO AGORA É POR PESSOA: o `not exists` está dentro do
-- INSERT … SELECT, avaliado por destinatário. Quem já tem aviso não lido daquela
-- conversa não recebe outro; quem leu (ou nunca recebeu) recebe. Duas pessoas na
-- mesma conversa podem estar em estados diferentes, e é isso que se quer.
--
-- O ATOR É O LEAD, que não tem auth.uid(): no caminho real do webhook
-- `auth.uid()` é nulo e ninguém é excluído.
-- ---------------------------------------------------------------------------
create or replace function public.notificar_mensagem_nova()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_conv        record;
  v_responsavel uuid;
  v_contato     text;
begin
  -- Filtro mais barato primeiro: só a mensagem VINDA DO LEAD.
  if new.from_type::text <> 'user' then
    return null;
  end if;

  select c.tenant_id, c.contact_id, c.assigned_user_id, c.status
    into v_conv
    from public.conversations c
   where c.id = new.conversation_id;

  if not found or v_conv.tenant_id is null then
    return null;
  end if;

  if v_conv.status::text <> 'human' then
    return null;
  end if;

  -- Responsável só para o caso de teto estourado; pode ser nulo.
  if v_conv.assigned_user_id is not null then
    select m.user_id into v_responsavel
      from public.team_members m
     where m.id = v_conv.assigned_user_id and m.tenant_id = v_conv.tenant_id;
  end if;

  select ct.name into v_contato from public.contacts ct where ct.id = v_conv.contact_id;

  insert into public.notifications (
    tenant_id, recipient_user_id, kind, title, body, conversation_id, contact_id, meta
  )
  select
    v_conv.tenant_id,
    r.user_id,
    'new_message',
    'Nova mensagem de ' || coalesce(nullif(btrim(v_contato), ''), 'contato sem nome'),
    left(coalesce(new.content, ''), 140),
    new.conversation_id,
    v_conv.contact_id,
    jsonb_build_object(
      'message_id',         new.id,
      'conversation_id',    new.conversation_id,
      'contact_id',         v_conv.contact_id,
      'from_type',          new.from_type,
      'message_type',       new.type,
      'assigned_member_id', v_conv.assigned_user_id,
      'actor_user_id',      auth.uid(),
      'sent_at',            new.sent_at
    )
    from public.destinatarios_do_tenant(v_conv.tenant_id, auth.uid(), v_responsavel) as r(user_id)
   where not exists (
           select 1 from public.notifications n
            where n.kind              = 'new_message'
              and n.conversation_id   = new.conversation_id
              and n.recipient_user_id = r.user_id
              and n.read_at is null
         );

  return null;
end;
$$;

revoke all on function public.notificar_mensagem_nova() from public;

comment on function public.notificar_mensagem_nova() is
  'AFTER INSERT em messages. Só from_type=''user'' (o LEAD) em conversa status=''human''. '
  'Avisa a equipe inteira do tenant, menos quem agiu, com anti-inundacao POR PESSOA.';
