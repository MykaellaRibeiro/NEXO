-- e92 (b) Leva 1 do Marketing: alcance e frequência, por campanha e janela.
--
-- 1) Duas colunas NOVAS e NULAS, sem default, em meta_campaign_window_insights: `reach` (bigint,
--    como impressions) e `frequency` (numeric: a Meta devolve decimal). Nada do que já é gravado
--    muda. Escritor único: meta-ads-sync (service_role). NULL = sem insight ou campo ausente.
--    Alcance NÃO é aditivo (a mesma pessoa aparece em várias campanhas): a tela mostra só por
--    campanha, sem total (decisão da Wolf, 02/12).
-- 2) Lista fechada de métricas de exibição ganha 'alcance' e 'frequencia' (no fim, depois de
--    'conversas_iniciadas'). create or replace de metricas_marketing_validas() (a CHECK da
--    marketing_metricas a chama, então linhas já gravadas seguem válidas: a lista só cresceu) e
--    de definir_metricas_marketing (mesma assinatura; só a frase fixa do hint cresce).
--
-- ORDEM: esta migration ANTES de publicar a meta-ads-sync nova (o upsert com as colunas falharia
-- sem ela, em todas as empresas). Aplicar só depois do PR aprovado.
-- Teste: supabase/tests/marketing_alcance_frequencia.sql

alter table public.meta_campaign_window_insights
  add column reach bigint,
  add column frequency numeric;

comment on column public.meta_campaign_window_insights.reach is
  'e92: pessoas alcancadas na janela (insights.reach da Meta). NULL = sem insight ou campo ausente. NAO somar entre campanhas.';
comment on column public.meta_campaign_window_insights.frequency is
  'e92: frequencia media na janela (insights.frequency da Meta = impressoes / alcance). NULL = sem insight ou campo ausente. NAO somar nem fazer media entre campanhas.';

create or replace function public.metricas_marketing_validas()
 returns text[]
 language sql
 immutable
 set search_path to 'public'
as $function$
  select array['investido', 'exibicoes', 'cliques', 'ctr', 'cpc', 'cpm', 'conversas_iniciadas', 'alcance', 'frequencia']::text[];
$function$;

create or replace function public.definir_metricas_marketing(p_tenant_id uuid, p_metricas text[])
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
      hint = 'Escolha ao menos uma entre investido, exibicoes, cliques, ctr, cpc, cpm, conversas_iniciadas, alcance, frequencia.';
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
