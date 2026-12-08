-- Conta de QA da Wolf (`wolf-qa@example.com`), decisão de 09/11 para os testes da W05:
-- é `platform_admins`, mas SÓ em empresas `is_qa = true`. Sai na D40 (§8).
--   - `platform_admins.is_qa`: marca a conta de teste (as 3 contas da Wolf ficam false);
--   - nunca entra em empresa de cliente: gatilho em `tenant_members`, vale para QUALQUER
--     escritor (inclusive service_role e scripts de migração; a W04 não se aplica a ela);
--   - não recebe aviso de empresa de cliente (`avisar_empresas_para_excluir`);
--   - as RPCs da W05 e a `platform_tenant_health` recusam empresa de cliente para ela
--     (e `list_archived_tenants` só mostra as de QA).
-- Risco que fica (§8): as outras funções da plataforma (prompt, conexão, contas Meta,
-- etapas) conferem só `is_platform_admin()`; a senha da conta fica só no .env.qa.local.

alter table public.platform_admins add column if not exists is_qa boolean not null default false;
comment on column public.platform_admins.is_qa is
  'Conta de QA da Wolf (só empresas is_qa). Sai na D40.';

create or replace function public.is_platform_admin_qa(_user_id uuid default auth.uid())
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select exists (select 1 from public.platform_admins pa where pa.user_id = _user_id and pa.is_qa);
$function$;
revoke all on function public.is_platform_admin_qa(uuid) from public, anon;
grant execute on function public.is_platform_admin_qa(uuid) to authenticated, service_role;

create or replace function public.tenant_members_conta_qa_so_em_qa()
 returns trigger
 language plpgsql
 set search_path to 'public', 'pg_temp'
as $function$
begin
  if public.is_platform_admin_qa(new.user_id)
     and not exists (select 1 from public.tenants t where t.id = new.tenant_id and t.is_qa) then
    raise exception 'conta_qa: a conta de QA da Wolf so entra em empresa de QA' using errcode = '42501';
  end if;
  return new;
end;
$function$;

drop trigger if exists tenant_members_conta_qa_so_em_qa on public.tenant_members;
create trigger tenant_members_conta_qa_so_em_qa
  before insert or update on public.tenant_members
  for each row execute function public.tenant_members_conta_qa_so_em_qa();

-- Corpos iguais aos de 20261109235500 (W05) e 20261110001000 (§8 97) + a guarda da conta de QA.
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
  if public.is_platform_admin_qa() and not v_t.is_qa then
    raise exception 'papel_negado: a conta de QA da Wolf so mexe em empresa de QA' using errcode = '42501';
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
  if public.is_platform_admin_qa() and not v_t.is_qa then
    raise exception 'papel_negado: a conta de QA da Wolf so mexe em empresa de QA' using errcode = '42501';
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
     and (not public.is_platform_admin_qa() or t.is_qa)
   order by t.deleted_at desc;
end;
$function$;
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
     and (not pa.is_qa or t.is_qa)   -- a conta de QA da Wolf não recebe aviso de cliente
     and not exists (select 1 from public.notifications n
                      where n.tenant_id = t.id and n.recipient_user_id = pa.user_id
                        and n.kind = 'empresa_pronta_para_excluir');
  get diagnostics v_n = row_count;
  return v_n;
end;
$function$;
CREATE OR REPLACE FUNCTION public.platform_tenant_health(p_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  -- Host so: sem caminho, query, porta nem `usuario:senha@`. Nao casou = NULL
  -- (nunca a URL inteira, que pode carregar token).
  v_host text := '^[a-z][a-z0-9+.-]*://(?:[^@/?#]*@)?([^/:?#@]+)';
  v_out  jsonb;
begin
  if not public.is_platform_admin() then
    raise exception 'papel_negado: so a plataforma ve a saude do tenant' using errcode = '42501';
  end if;
  if p_tenant_id is null then
    raise exception 'invalid_input: informe p_tenant_id' using errcode = '22023';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    raise exception 'invalid_input: tenant inexistente' using errcode = '22023';
  end if;
  if public.is_platform_admin_qa()
     and not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.is_qa) then
    raise exception 'papel_negado: a conta de QA da Wolf so ve empresa de QA' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'tenant', (select jsonb_build_object('id', t.id, 'nome', t.name, 'is_qa', t.is_qa,
                 'onboarding_concluido', t.onboarding_completed_at is not null)
                 from public.tenants t where t.id = p_tenant_id),
    'canal', (select jsonb_build_object(
                 'provider', ns.whatsapp_provider,
                 'connection_status', ns.whatsapp_connection_status,
                 'evolution_host', substring(lower(ns.evolution_base_url) from v_host),
                 'evolution_instancia_configurada', ns.evolution_instance_name is not null,
                 'tem_evolution_api_key', ns.tem_evolution_api_key,
                 'tem_evolution_webhook_secret', ns.tem_evolution_webhook_secret,
                 'tem_zapi_token', ns.tem_zapi_token,
                 'tem_zapi_client_token', ns.tem_zapi_client_token,
                 'tem_whatsapp_access_token', ns.tem_whatsapp_access_token,
                 'tem_meta_access_token', ns.tem_meta_access_token,
                 'ia_ativa', ns.is_active,
                 'resposta_automatica', ns.auto_response_enabled)
               from public.nina_settings ns where ns.tenant_id = p_tenant_id),
    'atividade', jsonb_build_object(
       'ultima_mensagem_recebida', (select max(m.created_at) from public.messages m where m.tenant_id = p_tenant_id and m.from_type = 'user'),
       'ultima_resposta_renata',   (select max(m.created_at) from public.messages m where m.tenant_id = p_tenant_id and m.from_type = 'nina'),
       'ultima_mensagem_humana',   (select max(m.created_at) from public.messages m where m.tenant_id = p_tenant_id and m.from_type = 'human'),
       'fila_renata_pendente',     (select count(*)::int from public.nina_processing_queue q where q.tenant_id = p_tenant_id and q.status::text in ('pending', 'processing')),
       'envios_pendentes',         (select count(*)::int from public.send_queue q where q.tenant_id = p_tenant_id and q.status::text in ('pending', 'processing')),
       'envios_falhos_24h',        (select count(*)::int from public.send_queue q where q.tenant_id = p_tenant_id and q.status::text = 'failed' and q.updated_at > now() - interval '24 hours')),
    'catalogo', coalesce((select jsonb_agg(jsonb_build_object(
                   'host', substring(lower(cs.source_url) from v_host),
                   'ativo', cs.enabled,
                   'last_sync_status', cs.last_sync_status,
                   'last_sync_at', cs.last_sync_at,
                   'last_sync_count', cs.last_sync_count,
                   'tem_erro', cs.last_sync_error is not null) order by cs.updated_at desc)
                 from public.catalog_sources cs where cs.tenant_id = p_tenant_id), '[]'::jsonb),
    'catalogo_ultimo_run', (select jsonb_build_object('status', r.status, 'started_at', r.started_at, 'finished_at', r.finished_at,
                              'items_upserted', r.items_upserted, 'items_deactivated', r.items_deactivated)
                              from public.catalog_sync_runs r where r.tenant_id = p_tenant_id order by r.started_at desc limit 1),
    'meta', jsonb_build_object(
       'contas', (select count(*)::int from public.tenant_ad_accounts a where a.tenant_id = p_tenant_id and a.disconnected_at is null),
       'campanhas', (select count(*)::int from public.meta_campaigns mc where mc.tenant_id = p_tenant_id),
       'ultima_sincronizacao', (select max(mc.synced_at) from public.meta_campaigns mc where mc.tenant_id = p_tenant_id),
       'ultima_tentativa', (select max(a.meta_sync_last_attempt_at) from public.tenant_ad_accounts a where a.tenant_id = p_tenant_id and a.disconnected_at is null)),
    'contagens', jsonb_build_object(
       'contatos_ativos',   (select count(*)::int from public.contacts c where c.tenant_id = p_tenant_id and c.deleted_at is null),
       'contatos_apagados', (select count(*)::int from public.contacts c where c.tenant_id = p_tenant_id and c.deleted_at is not null),
       'conversas', (select coalesce(jsonb_object_agg(x.status, x.n), '{}'::jsonb)
                       from (select cv.status::text status, count(*)::int n from public.conversations cv where cv.tenant_id = p_tenant_id group by 1) x),
       'deals_abertos',  (select count(*)::int from public.deals d where d.tenant_id = p_tenant_id and d.won_at is null and d.lost_at is null),
       'deals_ganhos',   (select count(*)::int from public.deals d where d.tenant_id = p_tenant_id and d.won_at is not null),
       'deals_perdidos', (select count(*)::int from public.deals d where d.tenant_id = p_tenant_id and d.lost_at is not null),
       'membros', (select count(*)::int from public.tenant_members tm where tm.tenant_id = p_tenant_id))
  ) into v_out;
  return v_out;
end;
$function$;
