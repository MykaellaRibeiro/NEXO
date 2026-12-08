-- W05 · core: arquivar, restaurar e excluir empresa (só a equipe Wolf).
-- Decisões da Pessoa A (09/11): arquivar some a empresa para todos os membros na hora;
-- restaurar em até 30 dias (a IA volta DESLIGADA); depois de 30 dias, exclusão
-- semiautomática (o cron só avisa a Wolf; um script local faz o backup fora do repo e
-- chama `purge_tenant` com o md5). O motivo de fábrica sai pela exceção explícita no
-- gatilho (marca de transação `nexo.purge_tenant`, padrão do `nexo.entrega_tenant`):
-- nada de DISABLE TRIGGER nem replica. `purge_tenant` nunca apaga `auth.users`.
-- As Edges (archive-tenant: logout do WhatsApp; webhooks; _shared/auth.ts; crons) são
-- da sessão B.
--
-- SECURITY DEFINER abaixo BYPASSA RLS: papel conferido na primeira linha e toda
-- leitura/escrita com o tenant informado.

-- ---------------------------------------------------------------------------------
-- 1. Colunas. Ninguém grava pela API: o UPDATE de `tenants` é por coluna (name,
--    slug, updated_at) e estas não entram. Quem grava: archive/restore_tenant.
-- ---------------------------------------------------------------------------------
alter table public.tenants
  add column if not exists deleted_at timestamptz null,
  add column if not exists deleted_by uuid null references auth.users(id) on delete set null;

comment on column public.tenants.deleted_at is
  'W05: empresa arquivada (some para todos os membros). Restaura em até 30 dias; depois, purge_tenant.';

-- ---------------------------------------------------------------------------------
-- 2. Filtro central: membro de empresa arquivada não é membro. As 3 funções de membro
--    sustentam as policies (78), o Storage, o realtime, o seletor e as RPCs que
--    conferem papel. `pode_configurar` e `current_tenant_id` leem `tenant_members`
--    direto e entram junto. Corpo igual ao de antes + o join em `tenants`.
-- ---------------------------------------------------------------------------------
create or replace function public.is_tenant_member(_tenant_id uuid, _user_id uuid default auth.uid())
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select exists (
    select 1 from public.tenant_members m
      join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
     where m.tenant_id = _tenant_id and m.user_id = _user_id
  );
$function$;

create or replace function public.has_tenant_role(_tenant_id uuid, _roles tenant_role[], _user_id uuid default auth.uid())
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select exists (
    select 1 from public.tenant_members m
      join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
     where m.tenant_id = _tenant_id and m.user_id = _user_id and m.role = any(_roles)
  );
$function$;

create or replace function public.user_tenant_ids(_user_id uuid default auth.uid())
 returns setof uuid
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select m.tenant_id from public.tenant_members m
    join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
   where m.user_id = _user_id;
$function$;

create or replace function public.pode_configurar(_tenant_id uuid, _user_id uuid default auth.uid())
 returns boolean
 language sql
 stable security definer
 set search_path to ''
as $function$
  select exists (
    select 1
      from public.tenant_members m
      join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
     where m.tenant_id = _tenant_id
       and m.user_id = _user_id
       and (m.role in ('owner'::public.tenant_role, 'admin'::public.tenant_role)
            or (m.role = 'agent'::public.tenant_role and m.can_setup))
  );
$function$;

create or replace function public.current_tenant_id(_user_id uuid default auth.uid())
 returns uuid
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select m.tenant_id from public.tenant_members m
    join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
   where m.user_id = _user_id
   order by m.created_at asc
   limit 1;
$function$;

-- Ninguém entra (aceite de convite) nem muda papel (entrega) numa empresa arquivada.
-- `accept_tenant_invite` e `hand_over_tenant` leem `tenant_members` direto; a tranca
-- fica aqui, uma só, em vez de dentro de cada uma. Sem usuário (service_role) e a
-- plataforma passam.
create or replace function public.tenant_members_empresa_arquivada()
 returns trigger
 language plpgsql
 set search_path to 'public', 'pg_temp'
as $function$
begin
  if auth.uid() is null or public.is_platform_admin() then
    return new;
  end if;
  if exists (select 1 from public.tenants t where t.id = new.tenant_id and t.deleted_at is not null) then
    raise exception 'empresa_arquivada: esta empresa esta arquivada' using errcode = '42501';
  end if;
  return new;
end;
$function$;

drop trigger if exists tenant_members_empresa_arquivada on public.tenant_members;
create trigger tenant_members_empresa_arquivada
  before insert or update on public.tenant_members
  for each row execute function public.tenant_members_empresa_arquivada();

-- ---------------------------------------------------------------------------------
-- 3. Sino: notificação e tarefa de empresa arquivada não aparecem nem contam. Exceção:
--    o aviso "pronta para excluir", que é para a Wolf justamente sobre a arquivada.
--    Corpos iguais aos de antes (20260923090000 / 20261103120000) + o filtro.
-- ---------------------------------------------------------------------------------
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications
  add constraint notifications_kind_check
  check (kind = any (array['stage_moved', 'conversation_assigned', 'note_created', 'task_created',
                           'stage_created', 'new_message', 'whatsapp_disconnected',
                           'empresa_pronta_para_excluir']));

create or replace function public.notificacao_visivel(_kind text, _tenant_id uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select _kind = 'empresa_pronta_para_excluir'
      or exists (select 1 from public.tenants t where t.id = _tenant_id and t.deleted_at is null);
$function$;
revoke all on function public.notificacao_visivel(text, uuid) from public, anon, authenticated;

create or replace function public.get_my_notifications(p_limit integer default 30, p_only_unread boolean default false)
 returns json
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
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
         and public.notificacao_visivel(n.kind, n.tenant_id)
         and (not coalesce(p_only_unread, false) or n.read_at is null)
       order by n.created_at desc
       limit v_limit
    ) t;

  return json_build_object(
    'items',    v_items,
    'returned', json_array_length(v_items),
    'unread',   (select count(*) from public.notifications n
                  where n.recipient_user_id = v_uid and n.read_at is null
                    and public.notificacao_visivel(n.kind, n.tenant_id)),
    'limit',    v_limit
  );
end;
$function$;

create or replace function public.get_my_pending_counts()
 returns json
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_uid   uuid := auth.uid();
  v_fusos jsonb := '{}'::jsonb;   -- tenant_id -> fuso resolvido
  r       record;
begin
  if v_uid is null then
    raise exception 'sem sessao' using errcode = '42501';
  end if;

  for r in
    select distinct da.tenant_id, ns.timezone
      from public.deal_activities da
      join public.tenants t on t.id = da.tenant_id and t.deleted_at is null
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
        join public.tenants t on t.id = da.tenant_id and t.deleted_at is null
       where da.user_id = v_uid
         and da.completed_at is null
         and da.scheduled_at is not null
    )
    select json_build_object(
      'unread_notifications', (select count(*)::int from public.notifications n
                                where n.recipient_user_id = v_uid and n.read_at is null
                                  and public.notificacao_visivel(n.kind, n.tenant_id)),
      'overdue_tasks',        (select count(*)::int from tarefa where scheduled_at <= now()),
      'today_tasks',          (select count(*)::int from tarefa
                                where (scheduled_at at time zone tz)::date
                                    = (now() at time zone tz)::date)
    )
  );
end;
$function$;

create or replace function public.mark_notifications_read(p_ids uuid[] default null::uuid[])
 returns json
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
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
                 where n.recipient_user_id = v_uid and n.read_at is null
                   and public.notificacao_visivel(n.kind, n.tenant_id))
  );
end;
$function$;

-- ---------------------------------------------------------------------------------
-- 4. Exceção explícita do motivo de fábrica: só dentro da `purge_tenant`, só para a
--    empresa que ela está excluindo (marca local da transação). Fora disso, igual.
-- ---------------------------------------------------------------------------------
create or replace function public.deal_lost_reasons_protege_fabrica()
 returns trigger
 language plpgsql
 set search_path to 'public', 'pg_temp'
as $function$
BEGIN
  IF OLD.system_key IS NOT NULL
     AND coalesce(current_setting('nexo.purge_tenant', true), '') <> OLD.tenant_id::text THEN
    RAISE EXCEPTION 'O motivo de perda "%" e de fabrica e nao pode ser apagado (system_key=%). Renomear e permitido.',
      OLD.label, OLD.system_key
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$function$;

-- ---------------------------------------------------------------------------------
-- 5. RPCs da plataforma.
-- ---------------------------------------------------------------------------------
create or replace function public.archive_tenant(p_tenant_id uuid, p_confirm_name text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_t   public.tenants;
  v_ns  record;
begin
  if not public.is_platform_admin() then
    raise exception 'papel_negado: so a equipe Wolf arquiva empresa' using errcode = '42501';
  end if;
  if p_tenant_id is null then
    raise exception 'invalid_input: informe p_tenant_id' using errcode = '22023';
  end if;
  select * into v_t from public.tenants where id = p_tenant_id for update;
  if not found then
    raise exception 'invalid_input: empresa inexistente' using errcode = '22023';
  end if;
  if v_t.deleted_at is not null then
    raise exception 'invalid_input: empresa ja arquivada' using errcode = '22023';
  end if;
  if btrim(coalesce(p_confirm_name, '')) <> btrim(v_t.name) then
    raise exception 'nome_nao_confere: digite o nome da empresa exatamente como aparece' using errcode = '22023';
  end if;

  update public.tenants set deleted_at = now(), deleted_by = auth.uid() where id = p_tenant_id;
  update public.nina_settings set is_active = false, auto_response_enabled = false where tenant_id = p_tenant_id;

  select ns.whatsapp_provider, ns.whatsapp_connection_status into v_ns
    from public.nina_settings ns where ns.tenant_id = p_tenant_id;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (auth.uid(), p_tenant_id, 'archive_tenant', v_t.name);

  return jsonb_build_object(
    'tenant_id', p_tenant_id,
    'deleted_at', now(),
    'purge_after', now() + interval '30 days',
    'whatsapp_provider', v_ns.whatsapp_provider,
    'whatsapp_connection_status', v_ns.whatsapp_connection_status
  );
end;
$function$;

create or replace function public.restore_tenant(p_tenant_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_t public.tenants;
begin
  if not public.is_platform_admin() then
    raise exception 'papel_negado: so a equipe Wolf restaura empresa' using errcode = '42501';
  end if;
  select * into v_t from public.tenants where id = p_tenant_id for update;
  if not found then
    raise exception 'invalid_input: empresa inexistente' using errcode = '22023';
  end if;
  if v_t.deleted_at is null then
    raise exception 'invalid_input: empresa nao esta arquivada' using errcode = '22023';
  end if;
  if v_t.deleted_at <= now() - interval '30 days' then
    raise exception 'prazo_vencido: passou de 30 dias; a empresa so pode ser excluida' using errcode = '22023';
  end if;

  update public.tenants set deleted_at = null, deleted_by = null where id = p_tenant_id;
  -- Decisão 3: a IA volta DESLIGADA (a Wolf liga quando o cliente estiver pronto).
  update public.nina_settings set is_active = false, auto_response_enabled = false where tenant_id = p_tenant_id;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (auth.uid(), p_tenant_id, 'restore_tenant', v_t.name);

  return jsonb_build_object('tenant_id', p_tenant_id, 'restaurada_em', now(), 'ia', 'desligada');
end;
$function$;

create or replace function public.list_archived_tenants()
 returns table (tenant_id uuid, name text, deleted_at timestamptz, deleted_by_name text,
                purge_after timestamptz, pronta_para_excluir boolean, dono text)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
begin
  if not public.is_platform_admin() then
    raise exception 'papel_negado: so a equipe Wolf ve empresas arquivadas' using errcode = '42501';
  end if;
  return query
  select t.id, t.name, t.deleted_at,
         (select p.full_name from public.profiles p where p.user_id = t.deleted_by),
         t.deleted_at + interval '30 days',
         t.deleted_at <= now() - interval '30 days',
         (select string_agg(p.full_name, ', ' order by m.created_at)
            from public.tenant_members m join public.profiles p on p.user_id = m.user_id
           where m.tenant_id = t.id and m.role = 'owner')
    from public.tenants t
   where t.deleted_at is not null
   order by t.deleted_at desc;
end;
$function$;

-- Exclusão de verdade: só o script local (service_role), depois do backup.
create or replace function public.purge_tenant(p_tenant_id uuid, p_confirm_name text, p_backup_md5 text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_t       public.tenants;
  v_contas  uuid[];
  v_antes   jsonb := '{}'::jsonb;
  v_tab     text;
  v_n       bigint;
begin
  select * into v_t from public.tenants where id = p_tenant_id for update;
  if not found then
    raise exception 'invalid_input: empresa inexistente' using errcode = '22023';
  end if;
  if v_t.deleted_at is null then
    raise exception 'invalid_input: empresa nao esta arquivada' using errcode = '22023';
  end if;
  if v_t.deleted_at > now() - interval '30 days' then
    raise exception 'prazo_nao_venceu: a empresa so pode ser excluida 30 dias depois de arquivada' using errcode = '22023';
  end if;
  if btrim(coalesce(p_confirm_name, '')) <> btrim(v_t.name) then
    raise exception 'nome_nao_confere: digite o nome da empresa exatamente como aparece' using errcode = '22023';
  end if;
  if coalesce(p_backup_md5, '') !~ '^[0-9a-f]{32}$' then
    raise exception 'invalid_input: informe o md5 do backup (32 hexadecimais)' using errcode = '22023';
  end if;
  if exists (select 1 from storage.objects o
              where o.bucket_id in ('chat-media', 'audio-messages')
                and (storage.foldername(o.name))[1] = p_tenant_id::text) then
    raise exception 'arquivos_pendentes: apague antes os arquivos da empresa no Storage' using errcode = '22023';
  end if;

  -- Contas que ficam sem empresa: listadas, NUNCA apagadas (user_id residual com
  -- cascata em 13 tabelas levaria dado de outra empresa junto).
  select coalesce(array_agg(m.user_id), '{}') into v_contas
    from public.tenant_members m
   where m.tenant_id = p_tenant_id
     and not exists (select 1 from public.tenant_members o where o.user_id = m.user_id and o.tenant_id <> p_tenant_id);

  for v_tab in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
     where n.nspname = 'public' and c.relkind = 'r' and c.relname <> 'platform_admin_access_log'
     order by 1
  loop
    execute format('select count(*) from public.%I where tenant_id = $1', v_tab) into v_n using p_tenant_id;
    if v_n > 0 then v_antes := v_antes || jsonb_build_object(v_tab, v_n); end if;
  end loop;

  perform set_config('nexo.purge_tenant', p_tenant_id::text, true);
  -- Sem FK para tenants (ficariam órfãs).
  delete from public.deal_events where tenant_id = p_tenant_id;
  delete from public.deal_stage_history where tenant_id = p_tenant_id;
  delete from public.nina_stage_decision_log where tenant_id = p_tenant_id;
  -- deals antes: deals.lost_reason_id -> deal_lost_reasons é ON DELETE RESTRICT.
  delete from public.deals where tenant_id = p_tenant_id;
  delete from public.tenants where id = p_tenant_id;
  perform set_config('nexo.purge_tenant', '', true);

  -- Log fica (sem FK): quem arquivou e o md5 do backup.
  if coalesce(v_t.deleted_by, v_t.created_by) is not null then
    insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
    values (coalesce(v_t.deleted_by, v_t.created_by), p_tenant_id, 'purge_tenant', v_t.name || ' · backup md5 ' || p_backup_md5);
  end if;

  return jsonb_build_object('tenant_id', p_tenant_id, 'nome', v_t.name, 'backup_md5', p_backup_md5,
                            'apagadas', v_antes, 'contas_sem_empresa', to_jsonb(v_contas));
end;
$function$;

-- Aviso diário: empresa arquivada há mais de 30 dias → notificação para cada pessoa
-- da plataforma (uma vez por empresa e pessoa). Só avisa; não exclui nada.
create or replace function public.avisar_empresas_para_excluir()
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_n integer;
begin
  insert into public.notifications (tenant_id, recipient_user_id, kind, title, body, meta)
  select t.id, pa.user_id, 'empresa_pronta_para_excluir',
         'Empresa pronta para excluir: ' || t.name,
         'Arquivada há mais de 30 dias. Rode o script de exclusão (backup fora do repo e purge_tenant).',
         jsonb_build_object('deleted_at', t.deleted_at)
    from public.tenants t
    cross join public.platform_admins pa
   where t.deleted_at <= now() - interval '30 days'
     and not exists (select 1 from public.notifications n
                      where n.tenant_id = t.id and n.recipient_user_id = pa.user_id
                        and n.kind = 'empresa_pronta_para_excluir');
  get diagnostics v_n = row_count;
  return v_n;
end;
$function$;

revoke all on function public.archive_tenant(uuid, text) from public, anon;
revoke all on function public.restore_tenant(uuid) from public, anon;
revoke all on function public.list_archived_tenants() from public, anon;
grant execute on function public.archive_tenant(uuid, text) to authenticated;
grant execute on function public.restore_tenant(uuid) to authenticated;
grant execute on function public.list_archived_tenants() to authenticated;
revoke all on function public.purge_tenant(uuid, text, text) from public, anon, authenticated;
grant execute on function public.purge_tenant(uuid, text, text) to service_role;
revoke all on function public.avisar_empresas_para_excluir() from public, anon, authenticated;
grant execute on function public.avisar_empresas_para_excluir() to service_role;

-- Cron diário às 12:00Z (09:00 em Brasília): SQL puro, sem HTTP e sem segredo.
select cron.unschedule('avisar_empresas_para_excluir')
where exists (select 1 from cron.job where jobname = 'avisar_empresas_para_excluir');

select cron.schedule(
  'avisar_empresas_para_excluir',
  '0 12 * * *',
  $cmd$select public.avisar_empresas_para_excluir()$cmd$
);
