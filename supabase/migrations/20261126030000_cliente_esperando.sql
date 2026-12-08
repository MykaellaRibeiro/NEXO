set lock_timeout = '3s';

-- ORDEM (E91-C1, decisão do tech lead em 27/11): esta migration SÓ entra DEPOIS da
-- 20261126020000_e87_recuperacao_historico (frente D). As duas recriam
-- update_conversation_last_message: a de cá é a da 20261126020000 (com a guarda
-- `nexo.recuperacao`) + a coluna esperando_desde. Aplicada antes, a 20261126020000 apagaria a
-- coluna do gatilho. A check de notifications daqui já leva os 12 kinds (inclusive
-- 'mensagem_parada' da 20261126010000), para não tirar kind de ninguém em nenhuma ordem.

-- e91 + e96 (24/11): "cliente esperando a equipe" — cor na lista do Atendimento e no card do
-- Pipeline (e91) e aviso de 12 h no sino + tarefa no negócio (e96). Regras da Pessoa A / tech lead:
--
--   ESPERANDO = a última mensagem da conversa é do cliente, a conversa está com a equipe
--   (status 'human') e ninguém respondeu depois. Conta do MAIS TARDE entre a primeira mensagem
--   sem resposta (`esperando_desde`) e a passagem para a equipe (`handoff_at`): antes da passagem
--   quem atende é a IA. Só o tempo DENTRO do horário de atendimento da empresa
--   (`nina_business_hours`, no fuso de `nina_settings.timezone`). Negócio mais recente do contato
--   PERDIDO (`lost_at`) = não espera (cliente já tratado); ganho continua contando (pós-venda).
--   Cor: amarelo a partir de 30 min, vermelho a partir de 60 min. Aviso: 12 h (720 min), um só por
--   espera, para o responsável (sem responsável: owner/admin), mais uma tarefa no negócio.
--
-- Peças (sem gatilho novo e sem caminho paralelo):
--   1. conversations.esperando_desde: mantida pelo gatilho que JÁ roda a cada mensagem
--      (update_conversation_last_message), no MESMO UPDATE — só entra a coluna (o teste compara o
--      corpo antes x depois). Mensagem do cliente guarda a primeira sem resposta; SÓ mensagem da
--      equipe limpa (decisão do tech lead, 25/11: a da IA, inclusive a de passagem, não mexe). conversations.espera_avisada_desde = a espera que já gerou aviso.
--   2. minutos_no_horario / instante_no_horario (internas): minutos dentro do expediente entre
--      dois instantes, e o instante em que se completam N minutos de expediente.
--   3. inicio_da_espera(conversations) (interna): a regra única de "está esperando desde quando"
--      (status, perdido, handoff) — usada pela cor e pelo aviso.
--   4. espera(conversations) → jsonb {cor, minutos, desde, muda_em}: CAMPO CALCULADO do PostgREST
--      (entra no select das consultas que já existem). DEFINER, mas só responde a membro da empresa
--      da linha (ou plataforma_age_em); senão null — uma linha forjada de outra empresa não lê nada.
--   5. avisar_clientes_esperando(p_tenant_id default null): cron a cada 10 min. RODA COMO postgres
--      (pg_cron) e IGNORA A RLS, como service_role: toda escrita leva o tenant_id da conversa.
--      A tarefa nasce com scheduled_at NULL de propósito: com data, o gatilho notificar_tarefa
--      avisaria a equipe inteira ("Nova tarefa"), duplicando o aviso.
--   6. notifications entra na publicação supabase_realtime (a RLS de leitura já é só do próprio
--      usuário), para o popup ao vivo.
--   7. Preenchimento inicial: UM UPDATE em conversations (as que terminam com mensagem do
--      cliente). Espera que JÁ passou de 12 h de expediente entra como avisada
--      (espera_avisada_desde = o início da espera), só nas que estão com a equipe (status 'human'):
--      nada de avalanche de avisos antigos; as cores
--      valem para todas. Aplicar FORA DO HORÁRIO COMERCIAL (conversations está no realtime).
-- Teste: supabase/tests/cliente_esperando.sql

alter table public.conversations
  add column esperando_desde timestamptz,
  add column espera_avisada_desde timestamptz;

comment on column public.conversations.esperando_desde is
  'e91: primeira mensagem do cliente ainda sem resposta da equipe (mensagem da IA, inclusive a de passagem, nao limpa). Mantida so pelo gatilho update_conversation_last_message. A espera conta de greatest(esperando_desde, handoff_at), so no horario de atendimento (espera()).';
comment on column public.conversations.espera_avisada_desde is
  'e96: INICIO da espera (greatest(esperando_desde, handoff_at), o mesmo de inicio_da_espera) que ja gerou o aviso de 12 h (um aviso por espera; nova passagem para a equipe = espera nova). Escritor: avisar_clientes_esperando (e o preenchimento inicial da 20261126030000).';

create index conversations_esperando_desde_idx on public.conversations (esperando_desde)
  where esperando_desde is not null;

-- 1 · gatilho de mensagens: o corpo da 20261126020000 (com a guarda do e87) + a coluna nova no
--     MESMO UPDATE. Mensagem recuperada como histórico (marca `nexo.recuperacao`) sai antes e não
--     abre espera, como decidido no e87 (sem efeito colateral).
CREATE OR REPLACE FUNCTION public.update_conversation_last_message()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- e87 PR 3 (20261126020000): mensagem gravada como HISTORICO pela
  -- gravar_mensagens_recuperadas (marca local da transacao) nao mexe em nada.
  IF current_setting('nexo.recuperacao', true) = 'on' THEN
    RETURN NEW;
  END IF;
  UPDATE public.conversations
    SET last_message_at = NOW(), updated_at = NOW(),
        esperando_desde = CASE WHEN NEW.from_type = 'user' THEN COALESCE(esperando_desde, NEW.created_at) WHEN NEW.from_type = 'human' THEN NULL ELSE esperando_desde END
    WHERE id = NEW.conversation_id;
  UPDATE public.contacts
    SET last_activity = NOW(), updated_at = NOW()
    WHERE id = (SELECT contact_id FROM public.conversations WHERE id = NEW.conversation_id);
  RETURN NEW;
END;
$function$;

-- 2 · horário de atendimento ----------------------------------------------------------------------
-- Janelas de expediente da empresa por dia (nina_business_hours, 0 = domingo, fuso da empresa).
-- (a trava da tabela garante fechamento > abertura; o ramo <= fica só por defesa). Empresa sem fuso
-- = nenhuma janela (0 minuto).
create function public.minutos_no_horario(p_tenant_id uuid, p_desde timestamptz, p_ate timestamptz)
 returns integer
 language sql
 stable
 set search_path to 'public'
as $function$
  with fuso as (
    select s.timezone as tz from public.nina_settings s
     where s.tenant_id = p_tenant_id and s.timezone is not null limit 1
  ),
  janelas as (
    select ((d::date + h.opens_at) at time zone f.tz) as ini,
           ((case when h.closes_at <= h.opens_at then (d::date + 1)::timestamp
                  else d::date + h.closes_at end) at time zone f.tz) as fim
      from fuso f
     cross join generate_series((p_desde at time zone f.tz)::date, (p_ate at time zone f.tz)::date, interval '1 day') d
      join public.nina_business_hours h
        on h.tenant_id = p_tenant_id and h.weekday = extract(dow from d)::int and not h.is_closed
       and h.opens_at is not null and h.closes_at is not null
  )
  select coalesce(floor(sum(extract(epoch from least(j.fim, p_ate) - greatest(j.ini, p_desde))) / 60)::int, 0)
    from janelas j
   where p_ate > p_desde and j.fim > p_desde and j.ini < p_ate;
$function$;

-- Instante em que se completam p_minutos de expediente a partir de p_desde (até 31 dias à frente;
-- além disso, null).
create function public.instante_no_horario(p_tenant_id uuid, p_desde timestamptz, p_minutos integer)
 returns timestamptz
 language sql
 stable
 set search_path to 'public'
as $function$
  with fuso as (
    select s.timezone as tz from public.nina_settings s
     where s.tenant_id = p_tenant_id and s.timezone is not null limit 1
  ),
  janelas as (
    select greatest(((d::date + h.opens_at) at time zone f.tz), p_desde) as ini,
           ((case when h.closes_at <= h.opens_at then (d::date + 1)::timestamp
                  else d::date + h.closes_at end) at time zone f.tz) as fim
      from fuso f
     cross join generate_series((p_desde at time zone f.tz)::date, (p_desde at time zone f.tz)::date + 31, interval '1 day') d
      join public.nina_business_hours h
        on h.tenant_id = p_tenant_id and h.weekday = extract(dow from d)::int and not h.is_closed
       and h.opens_at is not null and h.closes_at is not null
  ),
  acumulado as (
    select j.ini, j.fim,
           coalesce(sum(extract(epoch from j.fim - j.ini) / 60) over (order by j.ini rows between unbounded preceding and 1 preceding), 0) as antes
      from janelas j
     where j.fim > j.ini
  )
  select a.ini + make_interval(secs => (p_minutos - a.antes) * 60)
    from acumulado a
   where a.antes < p_minutos and a.antes + extract(epoch from a.fim - a.ini) / 60 >= p_minutos
   order by a.ini
   limit 1;
$function$;

-- 3 · regra única: esperando desde quando (null = não está esperando) -----------------------------
create function public.inicio_da_espera(c public.conversations)
 returns timestamptz
 language sql
 stable
 set search_path to 'public'
as $function$
  select greatest(c.esperando_desde, coalesce(c.handoff_at, c.esperando_desde))
   where c.esperando_desde is not null
     and c.status = 'human'
     and c.tenant_id is not null
     and not coalesce((select d.lost_at is not null from public.deals d
                        where d.tenant_id = c.tenant_id and d.contact_id = c.contact_id
                        order by d.created_at desc, d.id desc limit 1), false);
$function$;

-- 4 · campo calculado da tela --------------------------------------------------------------------
create function public.espera(c public.conversations)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
declare
  v_inicio timestamptz;
  v_min    integer;
begin
  if c.tenant_id is null
     or not (public.has_tenant_role(c.tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[])
             or public.plataforma_age_em(c.tenant_id)) then
    return null;
  end if;
  v_inicio := public.inicio_da_espera(c);
  if v_inicio is null then
    return null;
  end if;
  v_min := public.minutos_no_horario(c.tenant_id, v_inicio, now());
  return jsonb_build_object(
    'cor', case when v_min >= 60 then 'vermelho' when v_min >= 30 then 'amarelo' end,
    'minutos', v_min,
    'desde', v_inicio,
    'muda_em', case when v_min < 30 then public.instante_no_horario(c.tenant_id, v_inicio, 30)
                    when v_min < 60 then public.instante_no_horario(c.tenant_id, v_inicio, 60) end);
end;
$function$;

-- 5 · aviso de 12 h (cron) -----------------------------------------------------------------------
-- Devolve quantas esperas avisou. p_tenant_id nulo = todas as empresas (o cron); preenchido = só
-- ela (o teste, no QA).
create function public.avisar_clientes_esperando(p_tenant_id uuid default null)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  r       public.conversations%rowtype;
  v_inicio timestamptz;
  v_dest   uuid[];
  v_resp   uuid;
  v_deal_id   uuid;
  v_deal_user uuid;
  v_nome   text;
  n_notif  integer;
  v_gravou boolean;
  n        integer := 0;
begin
  -- execução sobreposta sai sem fazer nada (como avisar_saude_whatsapp)
  if not pg_try_advisory_xact_lock(hashtextextended('avisar_clientes_esperando', 0)) then
    return 0;
  end if;
  for r in
    select c.* from public.conversations c
     where c.esperando_desde is not null
       and c.status = 'human'
       -- a marca é o INÍCIO da espera (não esperando_desde): nova passagem para a equipe sem
       -- resposta no meio é espera nova (a mensagem da IA não limpa esperando_desde). A regra é
       -- UMA SÓ, inicio_da_espera(c) (status, negócio perdido, handoff); null = não espera.
       and public.inicio_da_espera(c) is distinct from c.espera_avisada_desde
       and public.inicio_da_espera(c) <= now() - interval '12 hours'
       and (p_tenant_id is null or c.tenant_id = p_tenant_id)
  loop
    v_inicio := public.inicio_da_espera(r);
    continue when v_inicio is null or public.minutos_no_horario(r.tenant_id, v_inicio, now()) < 720;

    -- marca primeiro (uma vez por espera; se a espera mudou no meio, não marca e não avisa). A marca
    -- só FICA se algum aviso ou a tarefa for gravado; sem destinatário e sem negócio ela é desfeita
    -- abaixo e a espera é tentada de novo na próxima rodada.
    update public.conversations
       set espera_avisada_desde = v_inicio
     where id = r.id and tenant_id = r.tenant_id and esperando_desde = r.esperando_desde
       and handoff_at is not distinct from r.handoff_at
       and espera_avisada_desde is distinct from v_inicio;
    continue when not found;

    v_resp := null;
    select tm.user_id into v_resp
      from public.team_members tm
     where tm.id = r.assigned_user_id and tm.tenant_id = r.tenant_id
       and public.pode_receber_aviso(r.tenant_id, tm.user_id);
    if v_resp is not null then
      v_dest := array[v_resp];
    else
      select array_agg(distinct m.user_id) into v_dest
        from public.tenant_members m
       where m.tenant_id = r.tenant_id and m.role in ('owner', 'admin')
         and public.pode_receber_aviso(r.tenant_id, m.user_id);
    end if;

    v_deal_id := null; v_deal_user := null;
    select d.id, d.user_id into v_deal_id, v_deal_user
      from public.deals d
     where d.tenant_id = r.tenant_id and d.contact_id = r.contact_id
     order by d.created_at desc, d.id desc limit 1;
    select nullif(btrim(ct.name), '') into v_nome
      from public.contacts ct where ct.id = r.contact_id and ct.tenant_id = r.tenant_id;

    v_gravou := false;
    insert into public.notifications (tenant_id, recipient_user_id, kind, title, body, deal_id, conversation_id, contact_id, meta)
    select r.tenant_id, u, 'cliente_esperando', 'Cliente esperando resposta há 12 h',
           coalesce(v_nome, 'Contato sem nome'), v_deal_id, r.id, r.contact_id,
           jsonb_build_object('esperando_desde', v_inicio, 'conversation_id', r.id, 'contact_id', r.contact_id, 'deal_id', v_deal_id)
      from unnest(coalesce(v_dest, '{}'::uuid[])) as u;
    get diagnostics n_notif = row_count;
    v_gravou := n_notif > 0;

    if v_deal_id is not null then
      insert into public.deal_activities (tenant_id, deal_id, user_id, type, title, scheduled_at, is_completed)
      values (r.tenant_id, v_deal_id, coalesce(v_resp, v_deal_user), 'task', 'Cliente esperando resposta há 12 h', null, false);
      v_gravou := true;
    end if;

    if not v_gravou then
      update public.conversations
         set espera_avisada_desde = r.espera_avisada_desde
       where id = r.id and tenant_id = r.tenant_id and espera_avisada_desde is not distinct from v_inicio;
      continue;
    end if;
    n := n + 1;
  end loop;
  return n;
end;
$function$;

-- Grants ---------------------------------------------------------------------------------------
revoke all on function public.minutos_no_horario(uuid, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.instante_no_horario(uuid, timestamptz, integer) from public, anon, authenticated;
revoke all on function public.inicio_da_espera(public.conversations) from public, anon, authenticated;
revoke all on function public.avisar_clientes_esperando(uuid) from public, anon, authenticated;
grant execute on function public.minutos_no_horario(uuid, timestamptz, timestamptz) to service_role;
grant execute on function public.instante_no_horario(uuid, timestamptz, integer) to service_role;
grant execute on function public.inicio_da_espera(public.conversations) to service_role;
grant execute on function public.avisar_clientes_esperando(uuid) to service_role;
-- service_role não: sem auth.uid() espera() devolve sempre null (o cron usa inicio_da_espera)
revoke all on function public.espera(public.conversations) from public, anon, service_role;
grant execute on function public.espera(public.conversations) to authenticated;

-- 5c · kind novo na check de notifications. Recriada com TODOS os kinds de hoje (lidos do banco em
-- 25/11: pg_get_constraintdef da notifications_kind_check; última versão no repo em
-- 20261119000000_alerta_whatsapp_no_sino.sql:156-157) + 'cliente_esperando'. Sem isto todo INSERT
-- do cron daria 23514 e nenhum aviso de 12 h sairia. E91-C1: + 'mensagem_parada' (a mesma lista de
-- 12 da 20261126010000), senão esta, aplicada depois, tiraria o kind do aviso da frente D.
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind = any (array[
  'stage_moved', 'conversation_assigned', 'note_created', 'task_created', 'stage_created', 'new_message',
  'whatsapp_disconnected', 'empresa_pronta_para_excluir', 'lead_sem_vendedor', 'whatsapp_saude',
  'cliente_esperando', 'mensagem_parada']::text[]));

-- 6 · avisos ao vivo -----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;

-- 5b · cron (mesmo molde do avisar_saude_whatsapp, 20261119000000:251-254)
select cron.unschedule('avisar_clientes_esperando')
 where exists (select 1 from cron.job where jobname = 'avisar_clientes_esperando');
select cron.schedule('avisar_clientes_esperando', '*/10 * * * *', 'select public.avisar_clientes_esperando()');

-- 7 · preenchimento inicial (2 UPDATEs; espera antiga > 12 h entra como já avisada) ----------------
-- 7a · esperando_desde = a primeira mensagem do cliente sem resposta DA EQUIPE.
update public.conversations c
   set esperando_desde = x.desde
  from (
    select c2.id,
           (select min(m.created_at) from public.messages m
             where m.conversation_id = c2.id and m.tenant_id = c2.tenant_id and m.from_type = 'user'
               and m.created_at > coalesce((select max(m2.created_at) from public.messages m2
                                             where m2.conversation_id = c2.id and m2.tenant_id = c2.tenant_id
                                               and m2.from_type = 'human'), '-infinity'::timestamptz)) as desde
      from public.conversations c2
  ) x
 where x.id = c.id and x.desde is not null;

-- 7b · a marca é inicio_da_espera(c), a MESMA função da cor e do cron (só conversa com a equipe,
-- negócio não perdido): quem já passou de 12 h de expediente entra como avisada, sem avalanche.
update public.conversations c
   set espera_avisada_desde = public.inicio_da_espera(c)
 where c.esperando_desde is not null
   and public.inicio_da_espera(c) is not null
   and public.minutos_no_horario(c.tenant_id, public.inicio_da_espera(c), now()) >= 720;
