-- e83: "Compartilhar relatório com o cliente" — retrato CONGELADO do relatório, lido sem login
-- só pelo token (23/11).
--
-- O dono escolhe período, blocos e recomendações; o servidor tira UMA foto, guarda e devolve um
-- token (uma vez só). Quem tem o token lê a foto, sem login, até vencer ou o dono desativar.
-- A foto NÃO muda depois (dado de um dia): é o retrato, não o relatório ao vivo.
--
-- O que entra (lista de campos permitidos, nunca de proibidos):
--   blocos: resumo, funil, trafego, anuncios, recomendacoes. Vendedores FORA nesta versão
--   (nem nome, nem "Vendedor 1"); nenhum id, nome de lead, telefone ou conversa.
--   recomendacoes = só titulo, achado e acao dos cards escolhidos de ai_insights; card de
--   `pergunta = vendedores` não entra; texto que cite limite/plano/token/crédito/plataforma
--   ou o nome completo de um contato da empresa é RECUSADO na geração.
--
-- Contrato: docs/contratos/e83-relatorio-compartilhado.md. Teste: supabase/tests/relatorio_compartilhado.sql

-- ============================================================================
-- 1. Tabela
-- ============================================================================
create table public.relatorios_compartilhados (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  period_from   date,
  period_to     date,
  blocos        text[] not null,
  retrato       jsonb not null,
  versao        int not null default 1,
  tenant_nome   text not null,
  -- sha256 do token; o token em si NUNCA é guardado
  token_hash    bytea not null,
  expires_at    timestamptz not null,
  desativado_em timestamptz,
  criado_por    uuid not null,
  created_at    timestamptz not null default now(),
  constraint relatorios_compartilhados_token_hash_key unique (token_hash),
  constraint relatorios_compartilhados_blocos_ck
    check (cardinality(blocos) between 1 and 5
           and blocos <@ array['resumo', 'funil', 'trafego', 'anuncios', 'recomendacoes']::text[]),
  constraint relatorios_compartilhados_periodo_ck
    check (period_from is null or period_to is null or period_from <= period_to)
);
create index relatorios_compartilhados_tenant_criado on public.relatorios_compartilhados (tenant_id, created_at desc);

-- RLS: só owner e admin da empresa leem (a lista de links dela). Escrita só pelas RPCs abaixo.
-- O hash do token não é lido nem pelo dono (grant por coluna).
alter table public.relatorios_compartilhados enable row level security;
create policy "relatorios_compartilhados: owner e admin leem" on public.relatorios_compartilhados
  for select to authenticated
  using (public.has_tenant_role(tenant_id, array['owner', 'admin']::tenant_role[]));
revoke all on public.relatorios_compartilhados from public, anon, authenticated;
grant select (id, tenant_id, period_from, period_to, blocos, retrato, versao, tenant_nome,
              expires_at, desativado_em, criado_por, created_at)
  on public.relatorios_compartilhados to authenticated;
grant all on public.relatorios_compartilhados to service_role;

comment on table public.relatorios_compartilhados is
  'Retrato congelado do relatório para o cliente (e83, 23/11). Lido sem login só por relatorio_compartilhado_publico(token). Escrita: compartilhar_relatorio / desativar_relatorio_compartilhado.';

-- ============================================================================
-- 2. Interna: projeta só as chaves permitidas (objeto ou lista de objetos)
-- ============================================================================
create or replace function public._relatorio_projetar(p_valor jsonb, p_chaves text[])
 returns jsonb
 language sql
 immutable
 set search_path to 'public'
as $function$
  select case jsonb_typeof(p_valor)
    when 'object' then
      (select coalesce(jsonb_object_agg(k, p_valor -> k), '{}'::jsonb) from unnest(p_chaves) k where p_valor ? k)
    when 'array' then
      coalesce((select jsonb_agg(
                  (select coalesce(jsonb_object_agg(k, e -> k), '{}'::jsonb) from unnest(p_chaves) k where e ? k)
                  order by o)
                  from jsonb_array_elements(p_valor) with ordinality t(e, o)
                 where jsonb_typeof(e) = 'object'), '[]'::jsonb)
    else null
  end;
$function$;
revoke all on function public._relatorio_projetar(jsonb, text[]) from public, anon, authenticated;

-- ============================================================================
-- 3. compartilhar_relatorio
-- ============================================================================
create or replace function public.compartilhar_relatorio(
  p_tenant_id uuid,
  p_from date,
  p_to date,
  p_blocos text[],
  p_insight_id uuid default null,
  p_cards int[] default null,
  p_validade_dias int default 30)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_blocos text[];
  v_validade int := coalesce(p_validade_dias, 30);
  v_nome text;
  v_rel jsonb;
  v_anu jsonb;
  v_retrato jsonb;
  v_ins record;
  v_itens jsonb := '[]'::jsonb;
  v_pos int;
  v_card jsonb;
  v_txt text;
  v_n int := 0;
  v_ativos int;
  v_token text;
  v_id uuid;
  v_exp timestamptz;
  c_proibidas constant text := '(limite|teto|cota|quota|franquia|token|cr[eé]dito|assinatura|plataforma)';
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501', hint = 'tenant_obrigatorio';
  end if;
  if v_uid is null or not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception 'papel_negado: só dono e administrador compartilham o relatório' using errcode = '42501', hint = 'papel_negado';
  end if;

  -- entradas
  select coalesce(array_agg(distinct b order by b), '{}'::text[]) into v_blocos from unnest(coalesce(p_blocos, '{}'::text[])) b;
  if cardinality(v_blocos) = 0 then
    raise exception 'sem_blocos: escolha ao menos um bloco para compartilhar' using errcode = '22023', hint = 'sem_blocos';
  end if;
  if not (v_blocos <@ array['resumo', 'funil', 'trafego', 'anuncios', 'recomendacoes']::text[]) then
    raise exception 'blocos_invalidos: use resumo, funil, trafego, anuncios ou recomendacoes' using errcode = '22023', hint = 'blocos_invalidos';
  end if;
  if (p_from is null) <> (p_to is null) or p_from > p_to then
    raise exception 'periodo_invalido: informe as duas datas, com o início antes do fim' using errcode = '22023', hint = 'periodo_invalido';
  end if;
  if v_validade < 1 or v_validade > 90 then
    raise exception 'validade_invalida: a validade vai de 1 a 90 dias' using errcode = '22023', hint = 'validade_invalida';
  end if;
  if ('recomendacoes' = any(v_blocos)) <> (p_insight_id is not null and coalesce(cardinality(p_cards), 0) > 0)
     or coalesce(cardinality(p_cards), 0) > 10 then
    raise exception 'recomendacoes_invalidas: escolha de 1 a 10 recomendações de um relatório de insights' using errcode = '22023', hint = 'recomendacoes_invalidas';
  end if;

  -- um por vez por empresa (o limite de 20 não pode ser furado por duas chamadas juntas)
  perform pg_advisory_xact_lock(pg_catalog.hashtextextended('relatorio_compartilhado:' || p_tenant_id::text, 0));
  select count(*) into v_ativos from public.relatorios_compartilhados r
   where r.tenant_id = p_tenant_id and r.desativado_em is null and r.expires_at > pg_catalog.now();
  if v_ativos >= 20 then
    raise exception 'limite_de_links: você já tem 20 links ativos; desative um para criar outro' using errcode = 'P0001', hint = 'limite_de_links';
  end if;

  select t.name into v_nome from public.tenants t where t.id = p_tenant_id and t.deleted_at is null;
  if v_nome is null then
    raise exception 'papel_negado: empresa indisponível' using errcode = '42501', hint = 'papel_negado';
  end if;

  -- recomendações: só titulo, achado e acao dos cards escolhidos
  if 'recomendacoes' = any(v_blocos) then
    select i.period_from, i.period_to, i.status, i.insights, coalesce(i.finished_at, i.created_at) as gerado_em
      into v_ins
      from public.ai_insights i where i.tenant_id = p_tenant_id and i.id = p_insight_id;
    if not found or v_ins.status <> 'ok' or jsonb_typeof(v_ins.insights) <> 'array' then
      raise exception 'insight_indisponivel: esse relatório de insights não está disponível' using errcode = 'P0002', hint = 'insight_indisponivel';
    end if;
    for v_pos in select distinct x from unnest(p_cards) x order by x loop
      v_n := v_n + 1;
      v_card := v_ins.insights -> v_pos;
      if v_pos < 0 or jsonb_typeof(v_card) is distinct from 'object'
         or (v_card ->> 'pergunta') = 'vendedores'
         or coalesce(btrim(v_card ->> 'titulo'), '') = '' or coalesce(btrim(v_card ->> 'achado'), '') = ''
         or coalesce(btrim(v_card ->> 'acao'), '') = '' then
        raise exception 'recomendacao_invalida: a recomendação % não pode ser compartilhada', v_n using errcode = '22023', hint = 'recomendacao_invalida';
      end if;
      v_txt := (v_card ->> 'titulo') || ' ' || (v_card ->> 'achado') || ' ' || (v_card ->> 'acao');
      if v_txt ~* c_proibidas
         or exists (select 1 from public.contacts c
                     where c.tenant_id = p_tenant_id and length(btrim(c.name)) >= 5
                       and strpos(lower(v_txt), lower(btrim(c.name))) > 0) then
        raise exception 'recomendacao_recusada: a recomendação % cita limite da plataforma ou o nome de um cliente', v_n using errcode = 'P0001', hint = 'recomendacao_recusada';
      end if;
      v_itens := v_itens || jsonb_build_array(jsonb_build_object(
        'titulo', btrim(v_card ->> 'titulo'), 'achado', btrim(v_card ->> 'achado'), 'acao', btrim(v_card ->> 'acao')));
    end loop;
  end if;

  -- os mesmos relatórios da aba Relatórios (uma regra só), com a sessão de quem chama
  if v_blocos && array['resumo', 'funil', 'trafego']::text[] then
    v_rel := public.relatorio_periodo(p_tenant_id, p_from, p_to);
  end if;
  if 'anuncios' = any(v_blocos) then
    v_anu := public.relatorio_anuncios(p_tenant_id, p_from, p_to);
  end if;

  v_retrato := jsonb_build_object(
    'versao', 1, 'empresa', v_nome,
    'periodo', jsonb_build_object('de', p_from, 'ate', p_to),
    'gerado_em', pg_catalog.now());
  if 'resumo' = any(v_blocos) then
    v_retrato := v_retrato || jsonb_build_object('resumo', public._relatorio_projetar(v_rel -> 'resumo',
      array['leads', 'vendas', 'perdas', 'conversao', 'receita', 'vendas_com_valor', 'ticket_medio', 'tempo_medio_funil_horas']));
  end if;
  if 'funil' = any(v_blocos) then
    v_retrato := v_retrato || jsonb_build_object('funil', jsonb_build_object(
      'etapas', public._relatorio_projetar(v_rel #> '{funil,etapas}', array['etapa', 'posicao', 'negocios_agora', 'entraram', 'horas_media']),
      'maior_tempo', public._relatorio_projetar(v_rel #> '{funil,maior_tempo}', array['etapa', 'horas'])));
  end if;
  if 'trafego' = any(v_blocos) then
    v_retrato := v_retrato || jsonb_build_object('trafego', jsonb_build_object(
      'janela', public._relatorio_projetar(v_rel #> '{trafego,janela}', array['preset', 'date_start', 'date_stop']),
      'total', public._relatorio_projetar(v_rel #> '{trafego,total}', array['investimento', 'leads', 'custo_por_lead']),
      'campanhas', public._relatorio_projetar(v_rel #> '{trafego,campanhas}', array['campanha', 'investimento', 'leads', 'custo_por_lead']),
      'canais', public._relatorio_projetar(v_rel #> '{trafego,canais}', array['canal', 'leads', 'vendas', 'conversao']),
      'links', public._relatorio_projetar(v_rel #> '{trafego,links}', array['nome', 'canal', 'campanha', 'cliques', 'contatos', 'vendas', 'receita'])));
  end if;
  if 'anuncios' = any(v_blocos) then
    v_retrato := v_retrato || jsonb_build_object('anuncios', jsonb_build_object(
      'janela', public._relatorio_projetar(v_anu -> 'janela', array['preset', 'date_start', 'date_stop']),
      'total', public._relatorio_projetar(v_anu -> 'total', array['leads', 'leads_de_anuncio', 'ganhos', 'valor_ganho', 'gasto']),
      'sem_anuncio', public._relatorio_projetar(v_anu -> 'sem_anuncio', array['leads', 'ganhos', 'valor_ganho']),
      'campanhas', coalesce((
        select jsonb_agg(
                 public._relatorio_projetar(c, array['campanha', 'gasto', 'leads', 'ganhos', 'valor_ganho', 'custo_por_lead', 'retorno', 'leads_sem_nome_de_anuncio'])
                 || jsonb_build_object('anuncios', public._relatorio_projetar(c -> 'anuncios', array['anuncio', 'tem_nome', 'leads', 'ganhos', 'valor_ganho']))
                 order by o)
          from jsonb_array_elements(case when jsonb_typeof(v_anu -> 'campanhas') = 'array' then v_anu -> 'campanhas' else '[]'::jsonb end)
               with ordinality t(c, o)
         where jsonb_typeof(c) = 'object'), '[]'::jsonb)));
  end if;
  if 'recomendacoes' = any(v_blocos) then
    v_retrato := v_retrato || jsonb_build_object('recomendacoes', jsonb_build_object(
      'periodo', jsonb_build_object('de', v_ins.period_from, 'ate', v_ins.period_to),
      'gerado_em', v_ins.gerado_em,
      'itens', v_itens));
  end if;

  -- 244 bits aleatórios; só o hash fica no banco
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_exp := pg_catalog.now() + pg_catalog.make_interval(days => v_validade);
  insert into public.relatorios_compartilhados
    (tenant_id, period_from, period_to, blocos, retrato, versao, tenant_nome, token_hash, expires_at, criado_por)
  values
    (p_tenant_id, p_from, p_to, v_blocos, v_retrato, 1, v_nome, sha256(convert_to(v_token, 'UTF8')), v_exp, v_uid)
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'token', v_token, 'expires_at', v_exp);
end;
$function$;

-- ============================================================================
-- 4. desativar_relatorio_compartilhado
-- ============================================================================
create or replace function public.desativar_relatorio_compartilhado(p_tenant_id uuid, p_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_em timestamptz;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501', hint = 'tenant_obrigatorio';
  end if;
  if auth.uid() is null or not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception 'papel_negado: só dono e administrador desativam o link' using errcode = '42501', hint = 'papel_negado';
  end if;
  update public.relatorios_compartilhados r
     set desativado_em = coalesce(r.desativado_em, pg_catalog.now())
   where r.tenant_id = p_tenant_id and r.id = p_id
  returning r.desativado_em into v_em;
  if not found then
    raise exception 'not_found: link não encontrado' using errcode = 'P0002', hint = 'link_nao_encontrado';
  end if;
  return jsonb_build_object('id', p_id, 'desativado_em', v_em);
end;
$function$;

-- ============================================================================
-- 5. relatorio_compartilhado_publico — SEM login, só pelo token
-- ============================================================================
-- Token fora do formato, errado, vencido, desativado ou de empresa arquivada: a MESMA resposta
-- (null), para ninguém descobrir quais links existem. Devolve só o retrato congelado + expira_em.
create or replace function public.relatorio_compartilhado_publico(p_token text)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_retrato jsonb;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    return null;
  end if;
  select r.retrato || jsonb_build_object('expira_em', r.expires_at) into v_retrato
    from public.relatorios_compartilhados r
    join public.tenants t on t.id = r.tenant_id
   where r.token_hash = sha256(convert_to(p_token, 'UTF8'))
     and r.desativado_em is null
     and r.expires_at > pg_catalog.now()
     and t.deleted_at is null;
  return v_retrato;
end;
$function$;

revoke all on function public.compartilhar_relatorio(uuid, date, date, text[], uuid, int[], int) from public, anon;
revoke all on function public.desativar_relatorio_compartilhado(uuid, uuid) from public, anon;
revoke all on function public.relatorio_compartilhado_publico(text) from public;
grant execute on function public.compartilhar_relatorio(uuid, date, date, text[], uuid, int[], int) to authenticated;
grant execute on function public.desativar_relatorio_compartilhado(uuid, uuid) to authenticated;
-- anon (sem login) e authenticated (quem abre o link já logado no mesmo navegador usa o papel authenticated)
grant execute on function public.relatorio_compartilhado_publico(text) to anon, authenticated;
