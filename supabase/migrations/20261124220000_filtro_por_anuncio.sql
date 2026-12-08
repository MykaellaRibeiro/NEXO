-- e89 (24/11): filtro de leads por anúncio no Pipeline e nos Contatos.
--
-- A pessoa escolhe uma campanha ou um anúncio e vê só os leads que vieram dele; leads sem
-- anúncio ficam em "Sem anúncio". Sem caminho paralelo: o filtro entra nas DUAS regras únicas
-- que já existem (pipeline_filtrados e contatos_filtrados, 20261111234500), e as 5 RPCs da tela
-- (pipeline_resumo, pipeline_lista, pipeline_inicial, contatos_resumo, contatos_lista) ganham o
-- parâmetro p_anuncio no FIM, com padrão nulo = sem filtro. Quem chama hoje sem ele (front
-- publicado, args nomeados) continua igual.
--
-- p_anuncio (texto, formato fixo; qualquer outro = 22023 invalid_input com HINT de frase fixa,
-- sem eco do valor):
--   null              sem filtro;
--   'sem'             negócio sem ad_id;
--   'ad:<ad_id>'      negócio com aquele deals.ad_id;
--   'campanha:<id>'   negócio cujo ad_id é de um anúncio da campanha <id> do Meta — a campanha
--                     do anúncio é a da sincronização MAIS RECENTE de meta_ads que tem
--                     campaign_id (a mesma regra de relatorio_anuncios_dados, 20261119170000).
--   <ad_id> e <id>: 1 a 200 caracteres, sem caractere de controle.
-- Contatos: entra o contato com ALGUM negócio que quem chama vê e que passa no filtro; 'sem' =
-- nenhum negócio visível com ad_id (contato sem negócio entra). O período dos Contatos segue
-- sendo a criação do contato.
--
-- Opções: anuncios_opcoes(p_tenant_id, p_from, p_to) — campanhas e anúncios com pelo menos 1
-- lead (= negócio CRIADO no período, janela_do_tenant, fuso da empresa), sobre a pipeline_filtrados
-- (mesma visibilidade: agent só os negócios que vê). Nome legível pela regra de
-- relatorio_anuncios_dados (§8: a regra de nome fica em dois lugares). Cada opção traz o `filtro`
-- pronto para devolver em p_anuncio; campanha sem campaign_id (só nome no negócio, ou "Sem
-- campanha") vem com filtro nulo e os anúncios dela com filtro próprio.
--
-- Assinaturas mudam: DROP + CREATE das 7 na mesma transação (senão a antiga e a nova colidem na
-- resolução do PostgREST). Grants copiados de hoje (conferidos em pg_proc 24/11 15:55):
--   pipeline_filtrados, contatos_filtrados: só postgres e service_role;
--   pipeline_resumo, pipeline_lista, pipeline_inicial, contatos_resumo, contatos_lista:
--     authenticated e service_role (anon não);
-- SECURITY DEFINER, STABLE e search_path=public em todas, como hoje. SECURITY DEFINER ignora a
-- RLS: toda leitura filtra tenant_id = p_tenant_id explícito.
-- md5 de antes (pg_get_functiondef, 24/11): pipeline_filtrados 860a0382074832c2b0b98ec7fa69140e,
-- contatos_filtrados 027284c540a48d6bc314261d18be64cc, pipeline_resumo
-- 97954d93191015ded22d53ac44eebf5d, pipeline_lista 3546cb10e13b452a125d6e1c5bf25e19,
-- pipeline_inicial 10a178be35bb8cad320e948eeaee2743, contatos_resumo
-- 6934fc368dfb699315be7ea99140ecef, contatos_lista b1b1642b74e571ceb663bdedc5ee2f94. Para voltar:
-- dropar as novas assinaturas + filtro_de_anuncio + anuncios_opcoes e reaplicar as definições de
-- 20261111234500 e 20261118190000 com os grants de lá.
-- Teste: supabase/tests/filtro_por_anuncio.sql

drop function public.pipeline_inicial(uuid, text, uuid, boolean, date, date, integer);
drop function public.pipeline_lista(uuid, uuid, text, uuid, boolean, date, date, integer, integer);
drop function public.pipeline_resumo(uuid, text, uuid, boolean, date, date);
drop function public.contatos_lista(uuid, uuid[], uuid, boolean, date, date, text, integer, integer);
drop function public.contatos_resumo(uuid, uuid[], date, date);
drop function public.pipeline_filtrados(uuid, text, uuid, boolean, date, date);
drop function public.contatos_filtrados(uuid, uuid[], date, date);

-- Leitura do p_anuncio (interna) ---------------------------------------------------------------
-- modo: null (sem filtro), 'sem' ou 'lista' (ad_ids = os anúncios aceitos; campanha sem anúncio
-- conhecido = lista vazia = nada). Quem chama já conferiu empresa e papel.
create function public.filtro_de_anuncio(p_tenant_id uuid, p_anuncio text, out modo text, out ad_ids text[])
 language plpgsql
 stable
 set search_path to 'public'
as $function$
declare
  v_valor text;
begin
  if p_anuncio is null then
    return;
  end if;
  if p_anuncio = 'sem' then
    modo := 'sem';
    return;
  end if;
  v_valor := case when p_anuncio like 'ad:%' then substr(p_anuncio, 4)
                  when p_anuncio like 'campanha:%' then substr(p_anuncio, 10) end;
  if v_valor is null or length(v_valor) not between 1 and 200 or v_valor ~ '[[:cntrl:]]' then
    raise exception 'invalid_input: filtro de anuncio invalido' using errcode = '22023',
      hint = 'Use sem, ad:<id do anuncio> ou campanha:<id da campanha>.';
  end if;
  modo := 'lista';
  if p_anuncio like 'ad:%' then
    ad_ids := array[v_valor];
  else
    select coalesce(array_agg(x.ad_id), '{}') into ad_ids
      from (select distinct on (a.ad_id) a.ad_id, a.campaign_id
              from public.meta_ads a
             where a.tenant_id = p_tenant_id and a.campaign_id is not null
             order by a.ad_id, a.synced_at desc, a.id) x
     where x.campaign_id = v_valor;
  end if;
end;
$function$;

-- Regra única do Pipeline (20261111234500 + p_anuncio) ------------------------------------------
create function public.pipeline_filtrados(
  p_tenant_id uuid, p_busca text, p_owner_id uuid, p_sem_dono boolean, p_from date, p_to date,
  p_anuncio text default null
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
  v_modo text;
  v_ad_ids text[];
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
  select f.modo, f.ad_ids into v_modo, v_ad_ids from public.filtro_de_anuncio(p_tenant_id, p_anuncio) f;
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
     and (v_fim is null or d.created_at < v_fim)
     and (v_modo is null
          or (v_modo = 'sem' and d.ad_id is null)
          or (v_modo = 'lista' and d.ad_id = any (v_ad_ids)));
end;
$function$;

-- Regra única dos Contatos (20261111234500 + p_anuncio) -----------------------------------------
create function public.contatos_filtrados(p_tenant_id uuid, p_ids uuid[], p_from date, p_to date,
  p_anuncio text default null)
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
  v_modo text;
  v_ad_ids text[];
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  select f.modo, f.ad_ids into v_modo, v_ad_ids from public.filtro_de_anuncio(p_tenant_id, p_anuncio) f;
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
     and (v_fim is null or c.created_at < v_fim)
     and (v_modo is null
          or (v_modo = 'sem' and not exists (
                select 1 from public.deals d
                 where d.tenant_id = p_tenant_id and d.contact_id = c.id and d.ad_id is not null
                   and (v_ve_tudo or public.agent_sees_deal(p_tenant_id, d.owner_id))))
          or (v_modo = 'lista' and exists (
                select 1 from public.deals d
                 where d.tenant_id = p_tenant_id and d.contact_id = c.id and d.ad_id = any (v_ad_ids)
                   and (v_ve_tudo or public.agent_sees_deal(p_tenant_id, d.owner_id)))));
end;
$function$;

-- Totais e listas: corpo de 20261111234500 / 20261118190000, só com p_anuncio repassado ----------
create function public.pipeline_resumo(
  p_tenant_id uuid,
  p_busca text default null,
  p_owner_id uuid default null,
  p_sem_dono boolean default false,
  p_from date default null,
  p_to date default null,
  p_anuncio text default null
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
      from public.pipeline_filtrados(p_tenant_id, p_busca, p_owner_id, p_sem_dono, p_from, p_to, p_anuncio) d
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

create function public.contatos_resumo(
  p_tenant_id uuid,
  p_ids uuid[] default null,
  p_from date default null,
  p_to date default null,
  p_anuncio text default null
)
 returns table(total integer, sem_etapa integer, etapas jsonb)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
begin
  return query
  with etapa as (select * from public.contatos_filtrados(p_tenant_id, p_ids, p_from, p_to, p_anuncio))
  select
    count(*)::int,
    (count(*) filter (where e.stage_id is null))::int,
    coalesce((select jsonb_agg(jsonb_build_object('stage_id', x.stage_id, 'contatos', x.n) order by x.stage_id)
                from (select e2.stage_id, count(*)::int n from etapa e2 where e2.stage_id is not null group by e2.stage_id) x), '[]'::jsonb)
  from etapa e;
end;
$function$;

create function public.pipeline_lista(
  p_tenant_id uuid,
  p_stage_id uuid default null,
  p_busca text default null,
  p_owner_id uuid default null,
  p_sem_dono boolean default false,
  p_from date default null,
  p_to date default null,
  p_limit integer default 30,
  p_offset integer default 0,
  p_anuncio text default null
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
    from public.pipeline_filtrados(p_tenant_id, p_busca, p_owner_id, p_sem_dono, p_from, p_to, p_anuncio) d
    left join public.contacts c on c.id = d.contact_id and c.tenant_id = d.tenant_id
    left join public.team_members tm on tm.id = d.owner_id and tm.tenant_id = d.tenant_id
   where (p_stage_id is null or d.stage_id = p_stage_id)
   order by d.created_at desc, d.id asc
   limit least(greatest(coalesce(p_limit, 30), 1), 200)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$function$;

create function public.contatos_lista(
  p_tenant_id uuid,
  p_ids uuid[] default null,
  p_stage_id uuid default null,
  p_sem_etapa boolean default false,
  p_from date default null,
  p_to date default null,
  p_ordem text default 'recent',
  p_limit integer default 50,
  p_offset integer default 0,
  p_anuncio text default null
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
    from public.contatos_filtrados(p_tenant_id, p_ids, p_from, p_to, p_anuncio) f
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

create function public.pipeline_inicial(
  p_tenant_id uuid,
  p_busca     text    default null,
  p_owner_id  uuid    default null,
  p_sem_dono  boolean default false,
  p_from      date    default null,
  p_to        date    default null,
  p_limit     int     default 30,
  p_anuncio   text    default null)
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
    from public.pipeline_resumo(p_tenant_id, p_busca, p_owner_id, p_sem_dono, p_from, p_to, p_anuncio) r;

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
                                            p_from, p_to, p_limit, 0, p_anuncio) with ordinality l), '[]'::jsonb))
        from public.pipeline_stages s
       where s.tenant_id = p_tenant_id and s.is_active), '{}'::jsonb));
end;
$function$;

-- Opções do filtro ---------------------------------------------------------------------------------
-- { "campanhas": [ { "nome", "filtro" ('campanha:<id>' ou null), "leads",
--                    "anuncios": [ { "nome", "filtro" ('ad:<id>'), "leads" } ] } ],
--   "sem_anuncio": { "nome": "Sem anúncio", "filtro": "sem", "leads" } }
-- Campanhas por leads desc e nome; anúncios idem. Só entra campanha/anúncio com lead no período.
create function public.anuncios_opcoes(p_tenant_id uuid, p_from date default null, p_to date default null)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
begin
  return (
  with
  base as (
    select d.ad_id, nullif(btrim(d.ad_campaign_name), '') as campanha_do_negocio
      from public.pipeline_filtrados(p_tenant_id, null, null, false, p_from, p_to, null) d
  ),
  com_ad as (
    select b.ad_id, b.campanha_do_negocio,
           (select nullif(btrim(a.name), '') from public.meta_ads a
             where a.tenant_id = p_tenant_id and a.ad_id = b.ad_id and nullif(btrim(a.name), '') is not null
             order by a.synced_at desc, a.id limit 1) as anuncio_nome,
           (select a.campaign_id from public.meta_ads a
             where a.tenant_id = p_tenant_id and a.ad_id = b.ad_id and a.campaign_id is not null
             order by a.synced_at desc, a.id limit 1) as campanha_id
      from base b
     where b.ad_id is not null
  ),
  com_chave as (
    select c.*, coalesce('id:' || c.campanha_id, 'nome:' || c.campanha_do_negocio, 'sem') as chave from com_ad c
  ),
  por_anuncio as (
    select k.chave, k.ad_id, count(*)::int as leads,
           coalesce(max(k.anuncio_nome), 'Anúncio sem nome (…' || right(k.ad_id, 6) || ')') as nome
      from com_chave k
     group by k.chave, k.ad_id
  ),
  campanhas as (
    select k.chave, max(k.campanha_id) as campanha_id, count(*)::int as leads,
           case
             when max(k.campanha_id) is not null then coalesce(
               (select nullif(btrim(mc.name), '') from public.meta_campaigns mc
                 where mc.tenant_id = p_tenant_id and mc.campaign_id = max(k.campanha_id) and nullif(btrim(mc.name), '') is not null
                 order by mc.synced_at desc, mc.id limit 1),
               max(k.campanha_do_negocio),
               'Campanha sem nome (…' || right(max(k.campanha_id), 6) || ')')
             when k.chave like 'nome:%' then substr(k.chave, 6)
             else 'Sem campanha' end as nome
      from com_chave k
     group by k.chave
  )
  select jsonb_build_object(
    'campanhas', coalesce((
      select jsonb_agg(jsonb_build_object(
               'nome', ca.nome,
               'filtro', case when ca.campanha_id is not null then 'campanha:' || ca.campanha_id end,
               'leads', ca.leads,
               'anuncios', (select jsonb_agg(jsonb_build_object('nome', pa.nome, 'filtro', 'ad:' || pa.ad_id, 'leads', pa.leads)
                                             order by pa.leads desc, pa.nome, pa.ad_id)
                              from por_anuncio pa where pa.chave = ca.chave))
             order by ca.leads desc, ca.nome, ca.chave)
        from campanhas ca), '[]'::jsonb),
    'sem_anuncio', jsonb_build_object('nome', 'Sem anúncio', 'filtro', 'sem',
                                      'leads', (select count(*)::int from base b where b.ad_id is null))));
end;
$function$;

-- Grants (os de hoje; anon nunca) ------------------------------------------------------------------
revoke all on function public.filtro_de_anuncio(uuid, text) from public, anon, authenticated;
revoke all on function public.pipeline_filtrados(uuid, text, uuid, boolean, date, date, text) from public, anon, authenticated;
revoke all on function public.contatos_filtrados(uuid, uuid[], date, date, text) from public, anon, authenticated;
grant execute on function public.filtro_de_anuncio(uuid, text) to service_role;
grant execute on function public.pipeline_filtrados(uuid, text, uuid, boolean, date, date, text) to service_role;
grant execute on function public.contatos_filtrados(uuid, uuid[], date, date, text) to service_role;

revoke all on function public.pipeline_resumo(uuid, text, uuid, boolean, date, date, text) from public, anon;
revoke all on function public.pipeline_lista(uuid, uuid, text, uuid, boolean, date, date, integer, integer, text) from public, anon;
revoke all on function public.pipeline_inicial(uuid, text, uuid, boolean, date, date, integer, text) from public, anon;
revoke all on function public.contatos_resumo(uuid, uuid[], date, date, text) from public, anon;
revoke all on function public.contatos_lista(uuid, uuid[], uuid, boolean, date, date, text, integer, integer, text) from public, anon;
revoke all on function public.anuncios_opcoes(uuid, date, date) from public, anon;
grant execute on function public.pipeline_resumo(uuid, text, uuid, boolean, date, date, text) to authenticated, service_role;
grant execute on function public.pipeline_lista(uuid, uuid, text, uuid, boolean, date, date, integer, integer, text) to authenticated, service_role;
grant execute on function public.pipeline_inicial(uuid, text, uuid, boolean, date, date, integer, text) to authenticated, service_role;
grant execute on function public.contatos_resumo(uuid, uuid[], date, date, text) to authenticated, service_role;
grant execute on function public.contatos_lista(uuid, uuid[], uuid, boolean, date, date, text, integer, integer, text) to authenticated, service_role;
grant execute on function public.anuncios_opcoes(uuid, date, date) to authenticated, service_role;
