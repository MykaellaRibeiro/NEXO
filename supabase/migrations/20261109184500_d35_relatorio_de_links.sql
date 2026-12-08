-- D35 · relatório de links. ADITIVA: só a função.
-- Regras iguais às da D22 (`report_*`): período em DIAS no fuso do tenant
-- (`janela_do_tenant`), pontas inclusivas, NULL = sem ponta; LEAD = CONTATO não
-- apagado; GANHO = `won_at` no período.
-- Uma linha por link do tenant (arquivados inclusive, com `active` para a tela
-- separar), filtrada por `p_channel` quando vier.
--   clicks   = `tracking_link_clicks.clicked_at` no período
--   contacts = contatos com `tracking_link_id` do link, `created_at` no período e
--              `deleted_at is null` ("Conversas" na tela)
--   deals_won / revenue = negócios dos contatos do link com `won_at` no período;
--              soma de `value`
--   click_to_contact_rate = contacts / clicks × 100 (0 sem clique)
--   short_url = Vault `tracking_redirect_url` + '/' + code (NULL se a base faltar:
--              o relatório não para por isso)
-- SECURITY DEFINER: BYPASSA RLS. Papel conferido na primeira linha; toda leitura
-- com `tenant_id = p_tenant_id`.

create or replace function public.tracking_links_report(
  p_tenant_id uuid,
  p_from      date default null,
  p_to        date default null,
  p_channel   text default null
)
 returns table(
   tracking_link_id uuid, code text, name text, channel text, campaign_name text,
   short_url text, active boolean,
   clicks int, contacts int, deals_won int, revenue numeric, click_to_contact_rate numeric)
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_ini  timestamptz;
  v_fim  timestamptz;
  v_base text;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  if p_channel is not null and p_channel not in ('meta_ads', 'google_ads', 'instagram', 'site', 'email', 'other') then
    raise exception 'invalid_input: canal invalido' using errcode = '22023';
  end if;
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;
  select rtrim(nullif(btrim(ds.decrypted_secret), ''), '/') into v_base
    from vault.decrypted_secrets ds where ds.name = 'tracking_redirect_url';

  return query
  select
    l.id, l.code, l.name, l.channel, l.campaign_name,
    case when v_base is null then null else v_base || '/' || l.code end,
    (l.active and l.archived_at is null),
    k.n, c.n, g.n, g.receita,
    case when k.n = 0 then 0::numeric else round(c.n * 100.0 / k.n, 2) end
  from public.tracking_links l
  cross join lateral (
    select count(*)::int n from public.tracking_link_clicks tc
     where tc.tenant_id = p_tenant_id and tc.tracking_link_id = l.id
       and (v_ini is null or tc.clicked_at >= v_ini) and (v_fim is null or tc.clicked_at < v_fim)
  ) k
  cross join lateral (
    select count(*)::int n from public.contacts ct
     where ct.tenant_id = p_tenant_id and ct.tracking_link_id = l.id and ct.deleted_at is null
       and (v_ini is null or ct.created_at >= v_ini) and (v_fim is null or ct.created_at < v_fim)
  ) c
  cross join lateral (
    select count(*)::int n, coalesce(sum(d.value), 0)::numeric receita
      from public.deals d
      join public.contacts ct on ct.id = d.contact_id and ct.tenant_id = d.tenant_id
     where d.tenant_id = p_tenant_id and ct.tracking_link_id = l.id and d.won_at is not null
       and (v_ini is null or d.won_at >= v_ini) and (v_fim is null or d.won_at < v_fim)
  ) g
  where l.tenant_id = p_tenant_id
    and (p_channel is null or l.channel = p_channel)
  order by l.created_at desc, l.id;
end;
$function$;

revoke all on function public.tracking_links_report(uuid, date, date, text) from public, anon;
grant execute on function public.tracking_links_report(uuid, date, date, text) to authenticated;
