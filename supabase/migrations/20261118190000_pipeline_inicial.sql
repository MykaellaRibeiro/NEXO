-- e51 rodada 3: pipeline_inicial — tudo o que abre o Pipeline numa chamada só (18/11).
--
-- Hoje a tela lê as etapas e, quando elas chegam, chama pipeline_resumo + uma pipeline_lista
-- por etapa (Kanban.tsx:272 e :774). Esta função devolve as três coisas num JSON:
--   { "resumo": a linha da pipeline_resumo (mesmos nomes),
--     "etapas": as etapas ativas por position (as colunas de fetchPipelineStages, api.ts:2045),
--     "listas": { "<stage_id>": as linhas da pipeline_lista(..., stage, p_limit, 0), na mesma ordem } }
-- REAPROVEITA pipeline_resumo e pipeline_lista por dentro (a regra fica na pipeline_filtrados),
-- e elas seguem existindo sem mudança: o "Ver mais" e a recarga pelo realtime (que mantém o
-- que já estava carregado, Kanban.tsx:771) continuam pelo caminho atual.
--
-- Acesso: a pipeline_resumo é chamada PRIMEIRO, então a checagem da pipeline_filtrados (empresa
-- nula e quem não é owner/admin/agent/viewer = 42501; responsável e sem dono juntos = 22023)
-- roda antes de qualquer leitura. SECURITY DEFINER ignora a RLS: as etapas são lidas com
-- tenant_id = p_tenant_id explícito. Diferença da RLS de pipeline_stages: a equipe Wolf que não
-- é membro leva 42501 (como na pipeline_resumo de hoje).
--
-- EXPLAIN ANALYZE 18/11 (o corpo, como owner): Cliente D id-38 53 ms (8 etapas), Cliente A id-22 19 ms.
-- Teste: supabase/tests/pipeline_inicial.sql

create or replace function public.pipeline_inicial(
  p_tenant_id uuid,
  p_busca     text    default null,
  p_owner_id  uuid    default null,
  p_sem_dono  boolean default false,
  p_from      date    default null,
  p_to        date    default null,
  p_limit     int     default 30)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
declare
  v_resumo jsonb;
begin
  -- Primeiro o resumo: a checagem de acesso e de filtro da pipeline_filtrados vale para tudo.
  select to_jsonb(r) into v_resumo
    from public.pipeline_resumo(p_tenant_id, p_busca, p_owner_id, p_sem_dono, p_from, p_to) r;

  return jsonb_build_object(
    'resumo', v_resumo,
    'etapas', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', s.id, 'title', s.title, 'color', s.color, 'position', s.position,
               'is_system', s.is_system, 'is_active', s.is_active, 'is_ai_managed', s.is_ai_managed,
               'ai_trigger_criteria', s.ai_trigger_criteria, 'kind', s.kind)
             order by s.position, s.id)
        from public.pipeline_stages s
       where s.tenant_id = p_tenant_id and s.is_active), '[]'::jsonb),
    'listas', coalesce((
      select jsonb_object_agg(s.id, coalesce((
               select jsonb_agg(to_jsonb(l) - 'ordinality' order by l.ordinality)
                 from public.pipeline_lista(p_tenant_id, s.id, p_busca, p_owner_id, p_sem_dono,
                                            p_from, p_to, p_limit, 0) with ordinality l), '[]'::jsonb))
        from public.pipeline_stages s
       where s.tenant_id = p_tenant_id and s.is_active), '{}'::jsonb));
end;
$function$;

revoke all on function public.pipeline_inicial(uuid, text, uuid, boolean, date, date, int) from public, anon;
grant execute on function public.pipeline_inicial(uuid, text, uuid, boolean, date, date, int) to authenticated;
