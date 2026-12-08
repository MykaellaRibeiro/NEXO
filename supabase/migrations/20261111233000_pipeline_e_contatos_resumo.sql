-- §8 143 (lentidão no celular, causa 1): o Pipeline e os Contatos liam TODOS os negócios e
-- contatos só para calcular no navegador o resumo, os totais por etapa e as contagens das
-- abas. Duas RPCs de LEITURA (aditivas) devolvem esses números prontos, com os filtros da
-- tela, para a lista poder ser paginada (sessão D). Fórmulas = as do navegador de 11/11
-- (Kanban.tsx e Contacts.tsx), conferidas no teste contra as contas pela RLS.
--
-- VISIBILIDADE de antes (a tela lia `deals`/`contacts` pela RLS de quem olha): SECURITY
-- DEFINER (a janela no fuso da empresa vem da `janela_do_tenant`, que só o dono executa) e as
-- policies repetidas — owner/admin/viewer: a empresa; agent: negócio que vê
-- (`agent_sees_deal`) e contato que vê (`agent_sees_contact`). Recorte `tenant_id =
-- p_tenant_id` em toda tabela lida. Período = datas locais inclusivas (nulas = sem limite),
-- sempre pela data de CRIAÇÃO (negócio no Pipeline, contato nos Contatos).

-- Pipeline ---------------------------------------------------------------------------------
-- Filtros (os da tela, juntos):
--   p_busca      texto; casa se estiver contido (sem diferença de maiúscula) no título do
--                negócio OU na "empresa" do card = company, senão nome do contato, senão
--                apelido, senão "Sem empresa" (vazio conta como ausente). Nulo/vazio = sem busca.
--   p_owner_id   team_members.id: só os negócios dele.   p_sem_dono true: só os sem dono.
--                (os dois juntos → 22023). Nenhum = todos.
--   p_from/p_to  created_at do negócio no período.
-- Devolve (dos negócios que passam nos filtros):
--   etapas            [{stage_id, negocios, valor}] — cada etapa com negócio (valor nulo = 0);
--                     etapa sem negócio não vem (a tela completa com 0)
--   total             negócios que passam nos filtros
--   em_aberto         sem won_at e sem lost_at          valor_em_aberto  soma do value deles
--   ganho_valor       soma do value dos com won_at ("Ganho no período": criados no período)
--   conversao         % dos que passam com won_at (0 sem nenhum), 2 casas
--   sem_responsavel   sem owner_id (qualquer situação)
create or replace function public.pipeline_resumo(
  p_tenant_id uuid,
  p_busca text default null,
  p_owner_id uuid default null,
  p_sem_dono boolean default false,
  p_from date default null,
  p_to date default null
)
 returns table(etapas jsonb, total integer, em_aberto integer, valor_em_aberto numeric, ganho_valor numeric,
               conversao numeric, sem_responsavel integer)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_ve_tudo boolean;
  v_ini timestamptz;
  v_fim timestamptz;
  v_busca text := lower(nullif(p_busca, ''));
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  if p_owner_id is not null and coalesce(p_sem_dono, false) then
    raise exception 'invalid_input: escolha um responsavel OU sem dono' using errcode = '22023';
  end if;
  v_ve_tudo := public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'viewer']::tenant_role[]);
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;

  return query
  with filtrados as (
    select d.stage_id, coalesce(d.value, 0) valor, d.won_at, d.lost_at, d.owner_id
      from public.deals d
      left join public.contacts c on c.id = d.contact_id and c.tenant_id = d.tenant_id
     where d.tenant_id = p_tenant_id
       and (v_ve_tudo or public.agent_sees_deal(p_tenant_id, d.owner_id))
       and (v_busca is null
            or strpos(lower(coalesce(d.title, '')), v_busca) > 0
            or strpos(lower(coalesce(nullif(d.company, ''), nullif(c.name, ''), nullif(c.call_name, ''), 'Sem empresa')), v_busca) > 0)
       and (p_owner_id is null or d.owner_id = p_owner_id)
       and (not coalesce(p_sem_dono, false) or d.owner_id is null)
       and (v_ini is null or d.created_at >= v_ini)
       and (v_fim is null or d.created_at < v_fim)
  )
  select
    coalesce((select jsonb_agg(jsonb_build_object('stage_id', e.stage_id, 'negocios', e.n, 'valor', e.v) order by e.stage_id)
                from (select f.stage_id, count(*)::int n, sum(f.valor) v from filtrados f where f.stage_id is not null group by f.stage_id) e), '[]'::jsonb),
    count(*)::int,
    (count(*) filter (where f.won_at is null and f.lost_at is null))::int,
    coalesce(sum(f.valor) filter (where f.won_at is null and f.lost_at is null), 0)::numeric,
    coalesce(sum(f.valor) filter (where f.won_at is not null), 0)::numeric,
    case when count(*) = 0 then 0::numeric
         else round(100.0 * count(*) filter (where f.won_at is not null) / count(*), 2) end,
    (count(*) filter (where f.owner_id is null))::int
  from filtrados f;
end;
$function$;

-- Contatos ---------------------------------------------------------------------------------
-- A etapa de um contato é a do negócio MAIS RECENTE dele que a pessoa vê (created_at desc,
-- desempate id); sem negócio visível = "Sem etapa". Contato apagado não conta.
-- Filtros:
--   p_ids        ids devolvidos pela busca da tela (`search_contacts`, a mesma de hoje): só
--                eles. Nulo = sem busca; lista vazia = nada.
--   p_from/p_to  created_at do contato no período.
-- Devolve: total (aba "Todos"), sem_etapa, etapas [{stage_id, contatos}] (cada etapa com
-- contato; a tela completa com 0).
create or replace function public.contatos_resumo(
  p_tenant_id uuid,
  p_ids uuid[] default null,
  p_from date default null,
  p_to date default null
)
 returns table(total integer, sem_etapa integer, etapas jsonb)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_ve_tudo boolean;
  v_ini timestamptz;
  v_fim timestamptz;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  v_ve_tudo := public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'viewer']::tenant_role[]);
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;

  return query
  with vistos as (
    select c.id
      from public.contacts c
     where c.tenant_id = p_tenant_id
       and c.deleted_at is null
       and (v_ve_tudo or public.agent_sees_contact(p_tenant_id, c.id))
       and (p_ids is null or c.id = any (p_ids))
       and (v_ini is null or c.created_at >= v_ini)
       and (v_fim is null or c.created_at < v_fim)
  ),
  etapa as (
    select v.id,
           (select d.stage_id from public.deals d
             where d.tenant_id = p_tenant_id and d.contact_id = v.id
               and (v_ve_tudo or public.agent_sees_deal(p_tenant_id, d.owner_id))
             order by d.created_at desc, d.id asc limit 1) stage_id
      from vistos v
  )
  select
    count(*)::int,
    (count(*) filter (where e.stage_id is null))::int,
    coalesce((select jsonb_agg(jsonb_build_object('stage_id', x.stage_id, 'contatos', x.n) order by x.stage_id)
                from (select e2.stage_id, count(*)::int n from etapa e2 where e2.stage_id is not null group by e2.stage_id) x), '[]'::jsonb)
  from etapa e;
end;
$function$;

revoke all on function public.pipeline_resumo(uuid, text, uuid, boolean, date, date) from public, anon;
revoke all on function public.contatos_resumo(uuid, uuid[], date, date) from public, anon;
grant execute on function public.pipeline_resumo(uuid, text, uuid, boolean, date, date) to authenticated, service_role;
grant execute on function public.contatos_resumo(uuid, uuid[], date, date) to authenticated, service_role;
