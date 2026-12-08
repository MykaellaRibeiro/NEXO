-- ============================================================================
-- B3.6 — funnel_stage_counts: o funil com TODAS as etapas, inclusive as vazias.
--
-- O PROBLEMA QUE ISTO RESOLVE E O `INNER JOIN` IMPLICITO. Contar deals agrupando
-- por etapa faz a etapa sem nenhum deal SUMIR do resultado — e no dashboard ela
-- some do funil. O gestor deixa de ver que "Proposta" esta zerada, que e
-- justamente a informacao que ele precisava. Por isso a consulta parte de
-- `pipeline_stages` e traz os deals por LEFT JOIN LATERAL: a etapa existe no
-- retorno porque existe no cadastro, nao porque alguem caiu nela.
--
-- B3.7 (metas por competencia de mes) NAO esta aqui. Trocar a PK de
-- `tenant_goals` para (tenant_id, period_start) quebraria o
-- `onConflict: 'tenant_id'` de api.ts:1257 ate o front migrar. Divida
-- registrada em docs/NEXO-2.0-PASSO-A-PASSO.md.
--
-- SECURITY DEFINER: ESTA FUNCAO BYPASSA A RLS de pipeline_stages e deals. O
-- isolamento e o `is_tenant_member` checado ANTES de qualquer leitura, mais o
-- `tenant_id` repetido nas duas pontas do join. Sem o filtro no LATERAL, um deal
-- de outro cliente entraria na contagem da etapa deste.
-- ============================================================================

create or replace function public.funnel_stage_counts(
  p_from date default null,
  p_to   date default null
)
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tenant_id uuid;
  v_timezone  text;
begin
  -- 1. TENANT DA SESSAO, pelo mesmo caminho que o resto do app usa. Nao existe
  -- segunda regra de "qual e o meu tenant" neste banco.
  v_tenant_id := public.current_tenant_id();

  -- 2. AUTORIZACAO ANTES DE LER QUALQUER DADO. `current_tenant_id` ja resolve a
  -- partir de `tenant_members`, entao esta checagem raramente reprova — ela esta
  -- aqui para que a funcao continue fechada se aquela mudar de regra um dia.
  if v_tenant_id is null or not public.is_tenant_member(v_tenant_id) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_from is not null and p_to is not null and p_from > p_to then
    raise exception 'funnel_stage_counts: p_from nao pode ser depois de p_to'
      using errcode = '22023';
  end if;

  -- 3. O FUSO E DO TENANT, NUNCA DO SERVIDOR. `deals.created_at` e timestamptz e
  -- a Edge/Postgres roda em UTC: comparar `created_at::date` com um `date` que o
  -- gestor escolheu na tela jogaria para o mes anterior tudo que entrou depois
  -- das 21h em Brasilia. O fallback e o proprio default da coluna
  -- `nina_settings.timezone`, nao um literal novo.
  select coalesce(ns.timezone, 'America/Sao_Paulo')
    into v_timezone
    from public.nina_settings ns
   where ns.tenant_id = v_tenant_id;

  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');

  -- 4. O FUNIL. `json_agg` com `order by s.position` mantem a ordem do funil, que
  -- e a ordem em que a tela desenha as colunas.
  return coalesce((
    select json_agg(
             json_build_object(
               'stage_id',          s.id,
               'stage_name',        s.title,
               'position',          s.position,
               'is_system',         s.is_system,
               'color',             s.color,
               'deals_count',       agg.deals_count,
               'deals_value',       agg.deals_value,
               'avg_days_in_stage', agg.avg_days_in_stage,
               'won_count',         agg.won_count
             )
             order by s.position
           )
      from public.pipeline_stages s
      -- LEFT JOIN LATERAL com agregacao: o subselect SEMPRE devolve uma linha,
      -- mesmo sem nenhum deal casando, e e isso que faz a etapa vazia aparecer
      -- com zero em vez de desaparecer.
      left join lateral (
        select
          count(*)::int                                   as deals_count,
          coalesce(sum(d.value), 0)::numeric              as deals_value,
          -- NULL quando nao ha deal na etapa, e nao zero: "nenhum deal para
          -- medir" e diferente de "os deals entraram hoje". Zero aqui faria a
          -- tela dizer que a etapa vazia tem giro instantaneo.
          round(
            avg(extract(epoch from (now() - d.stage_entered_at)) / 86400.0)::numeric,
            2
          )                                               as avg_days_in_stage,
          -- `won_at`, NAO `deals.stage`. A coluna `stage` e legada e diverge de
          -- `won_at` em 2 das 7 linhas ganhas do banco (medido em 22/09/2026);
          -- contar por ela daria um numero que nao bate com o card na tela.
          count(*) filter (where d.won_at is not null)::int as won_count
        from public.deals d
       where d.stage_id  = s.id
         and d.tenant_id = v_tenant_id
         and (p_from is null or (d.created_at at time zone v_timezone)::date >= p_from)
         and (p_to   is null or (d.created_at at time zone v_timezone)::date <= p_to)
      ) agg on true
     where s.tenant_id = v_tenant_id
  ), '[]'::json);
end;
$$;

comment on function public.funnel_stage_counts(date, date) is
  'Funil do tenant da sessao com TODAS as etapas, inclusive as sem nenhum deal (LEFT JOIN a '
  'partir de pipeline_stages). p_from/p_to filtram os deals por created_at convertido para o '
  'fuso do tenant; as etapas continuam todas presentes. stage_name vem de pipeline_stages.title, '
  'won_count conta deals.won_at nao nulo (nao a coluna legada deals.stage), e avg_days_in_stage '
  'vem de deals.stage_entered_at e e null quando a etapa esta vazia. SECURITY DEFINER: bypassa '
  'RLS; a autorizacao e is_tenant_member antes de qualquer leitura. '
  'Erros: 42501 insufficient_privilege, 22023 quando p_from > p_to.';

-- Leitura so para quem tem sessao. O Postgres concede EXECUTE a PUBLIC por
-- padrao, e PUBLIC inclui `anon` — o papel da chave publica do navegador antes
-- do login.
revoke all on function public.funnel_stage_counts(date, date) from public;
grant execute on function public.funnel_stage_counts(date, date) to authenticated;
