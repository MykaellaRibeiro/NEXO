-- §8 143 (tech lead, 11/11): listas paginadas do Pipeline e dos Contatos com a MESMA regra dos
-- totais. A regra de filtro e a "etapa do contato" passam a morar numa função interna única
-- cada, usada pelos totais (`pipeline_resumo`, `contatos_resumo`, recriados aqui com a MESMA
-- saída) e pelas listas novas (`pipeline_lista`, `contatos_lista`). Assim a contagem de cada
-- etapa sempre bate com os cards. Próxima atividade e conversa do card ficam fora: a tela lê
-- em lote, só da página aberta (sessão D).
--
-- Visibilidade = a de antes (RLS de `deals`/`contacts` repetida; DEFINER pela
-- `janela_do_tenant`, que só o dono executa): owner/admin/viewer a empresa; agent negócio que
-- vê (`agent_sees_deal`) e contato que vê (`agent_sees_contact`). As funções internas conferem
-- tenant e papel (42501) e só o dono as executa (nenhum EXECUTE de authenticated/anon).
--
-- Definições de antes dos totais: migration 20261111233000_pipeline_e_contatos_resumo.sql
-- (md5 no banco em 11/11: pipeline_resumo 96e9c854a92aedc8195c335d0e27e6cb, contatos_resumo
-- b7f1f6785cbbc842869d24fd6242ae36). Para voltar: reaplicar os dois `create or replace` de lá
-- e dropar as 4 funções novas.

-- Regra única do Pipeline ------------------------------------------------------------------
-- Negócios que passam nos filtros da tela, com a visibilidade de quem chama. Filtros (juntos):
-- busca contida (sem diferença de maiúscula) no título OU na "empresa" do card (company,
-- senão nome do contato, senão apelido, senão "Sem empresa"; vazio = ausente); p_owner_id
-- (team_members.id) OU p_sem_dono (os dois → 22023); período pelo created_at do negócio em
-- datas locais do fuso da empresa (nulas = sem limite).
create or replace function public.pipeline_filtrados(
  p_tenant_id uuid, p_busca text, p_owner_id uuid, p_sem_dono boolean, p_from date, p_to date
)
 returns setof public.deals
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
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
  select d.*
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
     and (v_fim is null or d.created_at < v_fim);
end;
$function$;

-- Regra única dos Contatos -----------------------------------------------------------------
-- Contatos não apagados que quem chama vê, nos ids da busca da tela (`search_contacts`; nulo
-- = sem busca, vazio = nada) e no período (created_at do contato), com a etapa = a do negócio
-- MAIS RECENTE que a pessoa vê (created_at desc, id); sem negócio visível = null ("Sem etapa").
create or replace function public.contatos_filtrados(p_tenant_id uuid, p_ids uuid[], p_from date, p_to date)
 returns table(contact_id uuid, stage_id uuid)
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
  select c.id,
         (select d.stage_id from public.deals d
           where d.tenant_id = p_tenant_id and d.contact_id = c.id
             and (v_ve_tudo or public.agent_sees_deal(p_tenant_id, d.owner_id))
           order by d.created_at desc, d.id asc limit 1)
    from public.contacts c
   where c.tenant_id = p_tenant_id
     and c.deleted_at is null
     and (v_ve_tudo or public.agent_sees_contact(p_tenant_id, c.id))
     and (p_ids is null or c.id = any (p_ids))
     and (v_ini is null or c.created_at >= v_ini)
     and (v_fim is null or c.created_at < v_fim);
end;
$function$;

revoke all on function public.pipeline_filtrados(uuid, text, uuid, boolean, date, date) from public, anon, authenticated;
revoke all on function public.contatos_filtrados(uuid, uuid[], date, date) from public, anon, authenticated;

-- Totais (mesma assinatura e saída de 20261111233000), agora sobre a regra única -----------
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
begin
  return query
  with filtrados as (
    select d.stage_id, coalesce(d.value, 0) valor, d.won_at, d.lost_at, d.owner_id
      from public.pipeline_filtrados(p_tenant_id, p_busca, p_owner_id, p_sem_dono, p_from, p_to) d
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
begin
  return query
  with etapa as (select * from public.contatos_filtrados(p_tenant_id, p_ids, p_from, p_to))
  select
    count(*)::int,
    (count(*) filter (where e.stage_id is null))::int,
    coalesce((select jsonb_agg(jsonb_build_object('stage_id', x.stage_id, 'contatos', x.n) order by x.stage_id)
                from (select e2.stage_id, count(*)::int n from etapa e2 where e2.stage_id is not null group by e2.stage_id) x), '[]'::jsonb)
  from etapa e;
end;
$function$;

-- Listas ----------------------------------------------------------------------------------
-- Pipeline: os cards de UMA etapa (p_stage_id; nulo = todas), com os filtros do resumo, na
-- ordem de hoje (created_at desc, id), p_limit 1..200 (padrão 30) a partir de p_offset (>= 0).
-- Colunas = as do card de hoje (api.fetchPipeline): negócio + contato + responsável.
-- `qualification_score` = client_memory->lead_profile->qualification_score (jsonb, como o
-- PostgREST devolvia). Próxima atividade e conversa: fora (a tela lê em lote da página).
create or replace function public.pipeline_lista(
  p_tenant_id uuid,
  p_stage_id uuid default null,
  p_busca text default null,
  p_owner_id uuid default null,
  p_sem_dono boolean default false,
  p_from date default null,
  p_to date default null,
  p_limit integer default 30,
  p_offset integer default 0
)
 returns table(
   id uuid, title text, company text, value numeric, stage text, stage_id uuid, owner_id uuid, tags text[],
   due_date date, priority text, contact_id uuid, won_at timestamptz, lost_at timestamptz, lost_reason text,
   lost_reason_id uuid, created_at timestamptz, stage_entered_at timestamptz,
   contact_name text, contact_call_name text, contact_phone_number text, contact_email text, contact_source text,
   qualification_score jsonb, owner_name text, owner_avatar text
 )
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
begin
  return query
  select d.id, d.title, d.company, d.value, d.stage, d.stage_id, d.owner_id, d.tags,
         d.due_date, d.priority, d.contact_id, d.won_at, d.lost_at, d.lost_reason,
         d.lost_reason_id, d.created_at, d.stage_entered_at,
         c.name, c.call_name, c.phone_number, c.email, c.source::text,
         c.client_memory -> 'lead_profile' -> 'qualification_score',
         tm.name, tm.avatar
    from public.pipeline_filtrados(p_tenant_id, p_busca, p_owner_id, p_sem_dono, p_from, p_to) d
    left join public.contacts c on c.id = d.contact_id and c.tenant_id = d.tenant_id
    left join public.team_members tm on tm.id = d.owner_id and tm.tenant_id = d.tenant_id
   where (p_stage_id is null or d.stage_id = p_stage_id)
   order by d.created_at desc, d.id asc
   limit least(greatest(coalesce(p_limit, 30), 1), 200)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$function$;

-- Contatos: a página da lista, com o recorte das abas do resumo + a aba escolhida
-- (p_stage_id = uma etapa; p_sem_etapa = "Sem etapa"; os dois → 22023; nenhum = "Todos").
-- Ordem: 'recent' (created_at desc), 'oldest' (created_at asc), 'name' (nome da tela =
-- name, senão apelido, senão telefone; collation pt-BR); desempate id. p_limit 1..200
-- (padrão 50) a partir de p_offset (>= 0). stage_name = título da etapa do contato.
create or replace function public.contatos_lista(
  p_tenant_id uuid,
  p_ids uuid[] default null,
  p_stage_id uuid default null,
  p_sem_etapa boolean default false,
  p_from date default null,
  p_to date default null,
  p_ordem text default 'recent',
  p_limit integer default 50,
  p_offset integer default 0
)
 returns table(id uuid, name text, call_name text, phone_number text, email text,
               created_at timestamptz, last_activity timestamptz, stage_id uuid, stage_name text)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
begin
  if p_stage_id is not null and coalesce(p_sem_etapa, false) then
    raise exception 'invalid_input: escolha uma etapa OU sem etapa' using errcode = '22023';
  end if;
  if coalesce(p_ordem, 'recent') not in ('recent', 'oldest', 'name') then
    raise exception 'invalid_input: ordem recent, oldest ou name' using errcode = '22023';
  end if;

  return query
  select c.id, c.name, c.call_name, c.phone_number, c.email, c.created_at, c.last_activity, f.stage_id, s.title
    from public.contatos_filtrados(p_tenant_id, p_ids, p_from, p_to) f
    join public.contacts c on c.id = f.contact_id and c.tenant_id = p_tenant_id
    left join public.pipeline_stages s on s.id = f.stage_id and s.tenant_id = p_tenant_id
   where (p_stage_id is null or f.stage_id = p_stage_id)
     and (not coalesce(p_sem_etapa, false) or f.stage_id is null)
   order by
     case when coalesce(p_ordem, 'recent') = 'name'
          then coalesce(nullif(c.name, ''), nullif(c.call_name, ''), c.phone_number) end collate "pt-BR-x-icu" asc,
     case when coalesce(p_ordem, 'recent') = 'oldest' then c.created_at end asc,
     case when coalesce(p_ordem, 'recent') = 'recent' then c.created_at end desc,
     c.id asc
   limit least(greatest(coalesce(p_limit, 50), 1), 200)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$function$;

revoke all on function public.pipeline_lista(uuid, uuid, text, uuid, boolean, date, date, integer, integer) from public, anon;
revoke all on function public.contatos_lista(uuid, uuid[], uuid, boolean, date, date, text, integer, integer) from public, anon;
grant execute on function public.pipeline_lista(uuid, uuid, text, uuid, boolean, date, date, integer, integer) to authenticated, service_role;
grant execute on function public.contatos_lista(uuid, uuid[], uuid, boolean, date, date, text, integer, integer) to authenticated, service_role;
