-- §8 itens 97 e 99 (da W06, área da sessão M). Backup das policies, grants e da função
-- de antes: fora do repo (nexo-dumps\S8-97-99-2026-11-09).
--
-- 99 · `nina_settings`: owner/admin apagavam pela API a linha da própria empresa (policy
--      ALL + DELETE de tabela). A ALL vira SELECT, INSERT e UPDATE com a MESMA regra
--      (owner/admin), sem DELETE; e o DELETE sai do grant. O INSERT fica como estava.
--      Ninguém no app apaga `nina_settings` (só a cascata do DELETE de `tenants`, que
--      hoje é só a `purge_tenant`, como dona da função).
drop policy if exists "Owners admins manage tenant nina_settings" on public.nina_settings;
create policy "Owners admins read tenant nina_settings" on public.nina_settings
  as permissive for select to authenticated
  using (public.has_tenant_role(tenant_id, array['owner', 'admin']::public.tenant_role[]));
create policy "Owners admins insert tenant nina_settings" on public.nina_settings
  as permissive for insert to authenticated
  with check (public.has_tenant_role(tenant_id, array['owner', 'admin']::public.tenant_role[]));
create policy "Owners admins update tenant nina_settings" on public.nina_settings
  as permissive for update to authenticated
  using (public.has_tenant_role(tenant_id, array['owner', 'admin']::public.tenant_role[]))
  with check (public.has_tenant_role(tenant_id, array['owner', 'admin']::public.tenant_role[]));
revoke delete on public.nina_settings from public, anon, authenticated;

-- 97 · `platform_tenant_health`: o bloco `meta` contava TODAS as linhas de
--      `tenant_ad_accounts` (inclusive as desconectadas) e lia a tentativa da trava
--      antiga (`nina_settings.meta_sync_last_attempt_at`). Desde a W06 a fonte é
--      `tenant_ad_accounts`: `contas` = ativas (`disconnected_at` nulo) e
--      `ultima_tentativa` = a mais recente entre as ativas. O resto do corpo é igual.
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
