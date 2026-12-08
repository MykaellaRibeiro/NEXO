-- D22 · RPCs de relatorio e saude do tenant. ADITIVA: so funcoes novas.
-- Dashboard e Relatorios passam a ter UMA fonte de numero (a tela migra
-- depois; §8). `funnel_stage_counts` fica ate o front migrar (sai na D40).
--
-- Definicoes (decisoes da D22):
--   - LEAD = CONTATO: `contacts.created_at` no periodo e `deleted_at is null`.
--   - GANHO = deal com `won_at` no periodo; PERDIDO = `lost_at` no periodo,
--     SEM o motivo de fabrica `contato_apagado` (apagar contato nao e perda).
--   - CANAL = `coalesce(contacts.source, 'unknown')`.
--   - Periodo: `p_from`/`p_to` sao DIAS no fuso do tenant
--     (`nina_settings.timezone`), pontas inclusivas; NULL = sem ponta.
-- Todas sao SECURITY DEFINER (BYPASSAM RLS): cada leitura filtra
-- `tenant_id = p_tenant_id` e o papel e conferido na primeira linha.

-- ============================================================================
-- Janela [ini, fim) em instantes, a partir de dias no fuso do tenant.
-- Interna (sem grant para cliente).
-- ============================================================================
create or replace function public.janela_do_tenant(p_tenant_id uuid, p_from date, p_to date)
 returns table(ini timestamptz, fim timestamptz)
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
declare
  v_tz text;
begin
  if p_from is not null and p_to is not null and p_from > p_to then
    raise exception 'invalid_input: p_from nao pode ser depois de p_to' using errcode = '22023';
  end if;
  select coalesce(ns.timezone, 'America/Sao_Paulo') into v_tz
    from public.nina_settings ns where ns.tenant_id = p_tenant_id;
  v_tz := coalesce(v_tz, 'America/Sao_Paulo');
  ini := case when p_from is null then null else (p_from::timestamp at time zone v_tz) end;
  fim := case when p_to   is null then null else ((p_to + 1)::timestamp at time zone v_tz) end;
  return next;
end;
$function$;

revoke all on function public.janela_do_tenant(uuid, date, date) from public, anon, authenticated;

-- ============================================================================
-- 1. report_overview
-- ============================================================================
create or replace function public.report_overview(p_tenant_id uuid, p_from date default null, p_to date default null)
 returns table(
   new_leads int, won int, lost int, conversion_rate numeric, avg_ticket numeric,
   avg_first_response_seconds int, avg_time_to_won_hours numeric, open_human_conversations int)
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_ini timestamptz;
  v_fim timestamptz;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;

  return query
  with
  leads as (
    select count(*)::int n from public.contacts c
     where c.tenant_id = p_tenant_id and c.deleted_at is null
       and (v_ini is null or c.created_at >= v_ini) and (v_fim is null or c.created_at < v_fim)
  ),
  ganhos as (
    select d.value, d.won_at, d.created_at from public.deals d
     where d.tenant_id = p_tenant_id and d.won_at is not null
       and (v_ini is null or d.won_at >= v_ini) and (v_fim is null or d.won_at < v_fim)
  ),
  perdidos as (
    select count(*)::int n from public.deals d
      left join public.deal_lost_reasons r on r.id = d.lost_reason_id and r.tenant_id = d.tenant_id
     where d.tenant_id = p_tenant_id and d.lost_at is not null
       and coalesce(r.system_key, '') <> 'contato_apagado'
       and (v_ini is null or d.lost_at >= v_ini) and (v_fim is null or d.lost_at < v_fim)
  ),
  coorte as (
    select count(*)::int total, count(*) filter (where d.won_at is not null)::int ganhos
      from public.deals d
     where d.tenant_id = p_tenant_id
       and (v_ini is null or d.created_at >= v_ini) and (v_fim is null or d.created_at < v_fim)
  ),
  resposta as (
    -- `nina_response_time` e em MILISSEGUNDOS (`api.ts` formatResponseTime);
    -- o mesmo recorte do "Tempo Medio" de hoje: mensagens `nina` por `sent_at`.
    select avg(m.nina_response_time) ms from public.messages m
     where m.tenant_id = p_tenant_id and m.from_type = 'nina' and m.nina_response_time > 0
       and (v_ini is null or m.sent_at >= v_ini) and (v_fim is null or m.sent_at < v_fim)
  ),
  humanas as (
    select count(*)::int n from public.conversations cv
      join public.contacts c on c.id = cv.contact_id and c.tenant_id = cv.tenant_id
     where cv.tenant_id = p_tenant_id and cv.status = 'human' and cv.is_active and c.deleted_at is null
  )
  select
    (select n from leads),
    (select count(*)::int from ganhos),
    (select n from perdidos),
    (select case when total = 0 then 0::numeric else round(ganhos * 100.0 / total, 2) end from coorte),
    (select round(avg(g.value), 2) from ganhos g),
    (select round(ms / 1000.0)::int from resposta),
    (select round((avg(extract(epoch from (g.won_at - g.created_at))) / 3600.0)::numeric, 2) from ganhos g),
    (select n from humanas);
end;
$function$;

-- ============================================================================
-- 2. report_leads_by_channel
-- ============================================================================
create or replace function public.report_leads_by_channel(p_tenant_id uuid, p_from date default null, p_to date default null)
 returns table(source text, leads int, won int, conversion_rate numeric)
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_ini timestamptz;
  v_fim timestamptz;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;

  return query
  select x.canal, x.leads, x.ganhos,
         case when x.leads = 0 then 0::numeric else round(x.ganhos * 100.0 / x.leads, 2) end
    from (
      select coalesce(c.source, 'unknown') canal,
             count(*)::int leads,
             -- dos leads do periodo, quantos tem um deal ganho (em qualquer data)
             count(*) filter (where exists (
               select 1 from public.deals d
                where d.tenant_id = p_tenant_id and d.contact_id = c.id and d.won_at is not null))::int ganhos
        from public.contacts c
       where c.tenant_id = p_tenant_id and c.deleted_at is null
         and (v_ini is null or c.created_at >= v_ini) and (v_fim is null or c.created_at < v_fim)
       group by 1
    ) x
   order by x.leads desc, x.canal;
end;
$function$;

-- ============================================================================
-- 3. report_funnel
-- ============================================================================
-- Por etapa ATIVA, em ordem de `position`:
--   deals_now: deals na etapa AGORA (foto, sem periodo), sem os perdidos por
--              `contato_apagado`;
--   entered:   entradas na etapa (`deal_stage_history.entered_at`) no periodo;
--   avg_hours_in_stage: media das passagens que COMECARAM no periodo, de
--              `entered_at` ate a proxima entrada do mesmo deal (a passagem em
--              curso conta ate agora).
create or replace function public.report_funnel(p_tenant_id uuid, p_from date default null, p_to date default null)
 returns table(stage_id uuid, stage_name text, "position" int, deals_now int, entered int, avg_hours_in_stage numeric)
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_ini timestamptz;
  v_fim timestamptz;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;

  return query
  with passagens as (
    select h.to_stage_id etapa, h.entered_at,
           coalesce(lead(h.entered_at) over (partition by h.deal_id order by h.entered_at, h.id), now()) saida
      from public.deal_stage_history h
     where h.tenant_id = p_tenant_id
  ),
  no_periodo as (
    select p.* from passagens p
     where (v_ini is null or p.entered_at >= v_ini) and (v_fim is null or p.entered_at < v_fim)
  )
  select s.id, s.title, s.position,
         (select count(*)::int from public.deals d
            left join public.deal_lost_reasons r on r.id = d.lost_reason_id and r.tenant_id = d.tenant_id
           where d.tenant_id = p_tenant_id and d.stage_id = s.id
             and coalesce(r.system_key, '') <> 'contato_apagado'),
         (select count(*)::int from no_periodo np where np.etapa = s.id),
         (select round((avg(extract(epoch from (np.saida - np.entered_at))) / 3600.0)::numeric, 2)
            from no_periodo np where np.etapa = s.id)
    from public.pipeline_stages s
   where s.tenant_id = p_tenant_id and s.is_active
   order by s.position;
end;
$function$;

-- ============================================================================
-- 4. dashboard_attention — as 5 conversas `human` (ativas, contato nao
-- apagado) sem mensagem `human` ha mais tempo. Espera = agora - ultima
-- mensagem `human` da conversa (sem nenhuma: desde `handoff_at`, senao desde a
-- criacao). Agent: so as conversas de contatos que ele ve (mesma regra da RLS
-- de `conversations`, `agent_sees_contact`).
-- ============================================================================
create or replace function public.dashboard_attention(p_tenant_id uuid)
 returns table(conversation_id uuid, contact_name text, waiting_minutes int)
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_ve_tudo boolean;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  v_ve_tudo := public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'viewer']::tenant_role[]);

  return query
  select x.id, x.nome, (extract(epoch from (now() - x.desde)) / 60)::int
    from (
      select cv.id,
             coalesce(nullif(btrim(c.name), ''), nullif(btrim(c.call_name), ''), c.phone_number) nome,
             coalesce((select max(m.created_at) from public.messages m
                        where m.tenant_id = p_tenant_id and m.conversation_id = cv.id and m.from_type = 'human'),
                      cv.handoff_at, cv.created_at) desde
        from public.conversations cv
        join public.contacts c on c.id = cv.contact_id and c.tenant_id = cv.tenant_id
       where cv.tenant_id = p_tenant_id and cv.status = 'human' and cv.is_active and c.deleted_at is null
         and (v_ve_tudo or public.agent_sees_contact(p_tenant_id, c.id))
    ) x
   order by x.desde asc, x.id
   limit 5;
end;
$function$;

-- ============================================================================
-- 5. platform_tenant_health — SO platform_admins. Nenhum segredo: credencial
-- vira booleano (`tem_*`), URL vira host; erro de sync nao sai (pode ecoar
-- URL ou header). Cliente logado recebe 42501 sem dado nenhum.
-- ============================================================================
create or replace function public.platform_tenant_health(p_tenant_id uuid)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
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
       'contas', (select count(*)::int from public.tenant_ad_accounts a where a.tenant_id = p_tenant_id),
       'campanhas', (select count(*)::int from public.meta_campaigns mc where mc.tenant_id = p_tenant_id),
       'ultima_sincronizacao', (select max(mc.synced_at) from public.meta_campaigns mc where mc.tenant_id = p_tenant_id),
       'ultima_tentativa', (select ns.meta_sync_last_attempt_at from public.nina_settings ns where ns.tenant_id = p_tenant_id)),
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

-- ============================================================================
-- Grants: so `authenticated` (a checagem de papel e a primeira linha de cada).
-- ============================================================================
revoke all on function public.report_overview(uuid, date, date) from public, anon;
revoke all on function public.report_leads_by_channel(uuid, date, date) from public, anon;
revoke all on function public.report_funnel(uuid, date, date) from public, anon;
revoke all on function public.dashboard_attention(uuid) from public, anon;
revoke all on function public.platform_tenant_health(uuid) from public, anon;
grant execute on function public.report_overview(uuid, date, date) to authenticated;
grant execute on function public.report_leads_by_channel(uuid, date, date) to authenticated;
grant execute on function public.report_funnel(uuid, date, date) to authenticated;
grant execute on function public.dashboard_attention(uuid) to authenticated;
grant execute on function public.platform_tenant_health(uuid) to authenticated;
