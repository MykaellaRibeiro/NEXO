-- e92 (a) (24/11): a equipe Wolf escolhe quais métricas de anúncio cada empresa vê em Marketing.
--
-- PREFERÊNCIA DE EXIBIÇÃO, NÃO PERMISSÃO (decisão do tech lead, 24/11). Os números são da
-- própria campanha da empresa e continuam legíveis pela RLS de meta_campaigns, meta_ads e
-- meta_campaign_window_insights (owner/admin/viewer). Esta tabela só diz o que a tela de
-- Marketing MOSTRA. Ninguém deve tratá-la como trava de acesso ao dado.
--
-- Regras:
--   - uma linha por empresa (tenant_id); SEM LINHA = todas as métricas, como hoje;
--   - métricas da lista fixa `metricas_marketing_validas()`, na ordem dela (duplicadas saem);
--     lista vazia ou métrica fora dela = 22023 com hint de frase fixa, sem eco do valor;
--   - ler: membro da empresa (owner/admin/agent/viewer) ou plataforma_age_em, pela RLS;
--   - escrever: SÓ pela RPC definir_metricas_marketing, que exige plataforma_age_em(empresa)
--     (platform_admins; a conta de QA da Wolf só nas empresas is_qa). Nenhuma policy de
--     insert/update/delete e sem esses grants para authenticated: o owner não muda pela API.
--     p_metricas nulo apaga a linha (volta a "todas").
-- A RPC é SECURITY DEFINER (ignora a RLS): grava com tenant_id = p_tenant_id explícito, depois
-- de conferir que a empresa existe.
-- Teste: supabase/tests/marketing_metricas.sql

create function public.metricas_marketing_validas()
 returns text[]
 language sql
 immutable
 set search_path to 'public'
as $function$
  select array['investido', 'exibicoes', 'cliques', 'ctr', 'cpc', 'cpm', 'conversas_iniciadas']::text[];
$function$;

create table public.marketing_metricas (
  tenant_id    uuid primary key references public.tenants(id) on delete cascade,
  metricas     text[] not null
                 check (cardinality(metricas) > 0 and metricas <@ public.metricas_marketing_validas()),
  alterado_por uuid,
  alterado_em  timestamptz not null default now()
);

comment on table public.marketing_metricas is
  'e92: quais metricas de anuncio a tela de Marketing MOSTRA para a empresa. Preferencia de exibicao, NAO permissao: o dado segue legivel pela RLS das tabelas meta_*. Sem linha = todas. Escrita so pela RPC definir_metricas_marketing (equipe Wolf).';

alter table public.marketing_metricas enable row level security;

create policy marketing_metricas_select on public.marketing_metricas
  for select to authenticated
  using (public.has_tenant_role(tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[])
         or public.plataforma_age_em(tenant_id));

revoke all on table public.marketing_metricas from public, anon, authenticated;
grant select on table public.marketing_metricas to authenticated;
grant all on table public.marketing_metricas to service_role;

create function public.definir_metricas_marketing(p_tenant_id uuid, p_metricas text[])
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_validas text[] := public.metricas_marketing_validas();
  v_metricas text[];
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.plataforma_age_em(p_tenant_id) then
    raise exception 'papel_negado: so a equipe Wolf escolhe as metricas' using errcode = '42501';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    raise exception 'not_found: empresa inexistente' using errcode = 'P0002';
  end if;

  if p_metricas is null then
    delete from public.marketing_metricas where tenant_id = p_tenant_id;
    return jsonb_build_object('tenant_id', p_tenant_id, 'metricas', null);
  end if;

  if cardinality(p_metricas) = 0
     or exists (select 1 from unnest(p_metricas) m where m is null or not (m = any (v_validas))) then
    raise exception 'invalid_input: metricas invalidas' using errcode = '22023',
      hint = 'Escolha ao menos uma entre investido, exibicoes, cliques, ctr, cpc, cpm, conversas_iniciadas.';
  end if;
  -- na ordem da lista fixa, sem repetidas
  select array_agg(v.m order by v.ordem) into v_metricas
    from unnest(v_validas) with ordinality v(m, ordem)
   where v.m = any (p_metricas);

  insert into public.marketing_metricas (tenant_id, metricas, alterado_por, alterado_em)
  values (p_tenant_id, v_metricas, auth.uid(), now())
  on conflict (tenant_id) do update
    set metricas = excluded.metricas, alterado_por = excluded.alterado_por, alterado_em = excluded.alterado_em;

  return jsonb_build_object('tenant_id', p_tenant_id, 'metricas', to_jsonb(v_metricas));
end;
$function$;

revoke all on function public.definir_metricas_marketing(uuid, text[]) from public, anon;
grant execute on function public.definir_metricas_marketing(uuid, text[]) to authenticated;
revoke all on function public.metricas_marketing_validas() from public, anon;
grant execute on function public.metricas_marketing_validas() to authenticated, service_role;
