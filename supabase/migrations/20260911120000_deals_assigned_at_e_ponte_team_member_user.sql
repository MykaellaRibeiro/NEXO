-- Distribuicao automatica de deal para o vendedor: as PRE-CONDICOES de dado.
--
-- Esta migration nao distribui nada. Ela cria as tres coisas sem as quais a RPC
-- do proximo passo nao tem como existir:
--   1. onde gravar QUANDO o deal foi atribuido (`deals.assigned_at`);
--   2. o indice que a contagem "deals abertos por dono" vai varrer;
--   3. a PONTE entre o cadastro de gente (`team_members`) e quem de fato loga
--      (`tenant_members.user_id`), hoje rompida.
--
-- POR QUE A PONTE E `team_members.user_id`, e nao trocar a FK de `deals.owner_id`.
-- `deals.owner_id` referencia `team_members.id` (FK `deals_owner_id_fkey`), e o
-- dropdown "Responsavel" do modal de criar deal ja grava nessa coluna lendo
-- `team_members` (api.ts:794-801). Mudar a FK para `tenant_members` invalidaria
-- os owners ja gravados e o dropdown junto. Entao `team_members` continua sendo
-- o dono do deal, e `team_members.user_id` passa a dizer QUAL login e aquele
-- membro. As duas tabelas seguem separadas de proposito.

-- ---------------------------------------------------------------------------
-- 1. QUANDO foi atribuido.
-- ---------------------------------------------------------------------------
-- Nullable e sem default: deal nao atribuido tem `assigned_at` nulo, e essa
-- ausencia e informacao — e o criterio de desempate da RPC (quem nunca recebeu
-- entra na frente). Um default `now()` apagaria essa distincao no primeiro
-- insert. Nenhum INSERT existente quebra, porque a coluna aceita ausencia.
alter table public.deals
  add column if not exists assigned_at timestamptz null;

comment on column public.deals.assigned_at is
  'Quando o deal foi atribuido ao owner_id atual. Nulo = nunca atribuido. '
  'Escrito pela RPC assign_deal_least_loaded; usado como desempate na proxima '
  'distribuicao (nulo primeiro).';

-- ---------------------------------------------------------------------------
-- 2. O indice da contagem.
-- ---------------------------------------------------------------------------
-- A RPC pergunta "quantos deals abertos tem cada candidato DESTE tenant". Hoje
-- `deals` so tem `idx_deals_tenant_id`: a pergunta viria varrendo todos os deals
-- do tenant e filtrando `owner_id` na memoria. `(tenant_id, owner_id)` responde
-- pelo indice, nessa ordem, porque o filtro de tenant e o que sempre existe —
-- inverter a ordem tornaria o indice inutil para quem so tem o tenant.
create index if not exists idx_deals_tenant_owner
  on public.deals (tenant_id, owner_id);

-- ---------------------------------------------------------------------------
-- 3. A ponte: team_members.user_id.
-- ---------------------------------------------------------------------------
-- ONDE O EMAIL VIVE. `tenant_members` NAO tem coluna de email — so `user_id`,
-- `tenant_id` e `role`. O email do login esta em `auth.users.email` e espelhado
-- em `public.profiles.email` (populado por trigger, 20260909170000). O backfill
-- casa contra `profiles` para nao depender do schema `auth` dentro de migration.
--
-- ATENCAO A UMA ARMADILHA DESTA TABELA: `profiles.id` NAO e o id do usuario de
-- auth — e chave propria. O id de auth esta em `profiles.user_id`. Conferido no
-- banco de construcao: `profiles.id` casa com `auth.users.id` em 0 de 10 linhas,
-- e `profiles.user_id` casa em 10 de 10. Casar por `profiles.id` gravaria em
-- `team_members.user_id` um id que nao existe em `auth.users` nem em
-- `tenant_members` — a ponte pareceria construida e nao levaria a lugar nenhum.
--
-- O PAPEL NAO ENTRA AQUI. `user_id` responde "QUEM E esta pessoa", nao "o que
-- ela pode fazer". Quem decide se o membro entra no rodizio e `team_members.role`,
-- no passo 2. Filtrar o backfill por `tenant_members.role = 'agent'` misturaria
-- as duas perguntas e deixaria sem identidade justamente o dono que TAMBEM vende
-- — num tenant pequeno, onde o owner e o unico vendedor, o router ficaria sem
-- candidato nenhum e nada seria distribuido.
--
-- `profiles` nao tem `tenant_id` (conferido: id, user_id, full_name, avatar_url,
-- created_at, updated_at, email). Entao `tenant_members` entra so como ESCOPO —
-- "este login pertence a este tenant", qualquer papel — e nunca como filtro de
-- papel. Sem esse escopo, dois tenants com a mesma pessoa cadastrada casariam
-- entre si.

-- GUARDA ANTES DE ESCREVER. Um UPDATE por email casa errado em silencio de duas
-- maneiras. Cada uma aborta a migration inteira em vez de gravar torto: numa
-- coluna que decide para quem vai o lead, meio-preenchido e pior que vazio.
do $$
declare
  v_ambiguo int;
  v_colisao int;
begin
  -- (a) um mesmo team_member casando com mais de um login: email repetido em
  -- `profiles`. Qual dos logins e o dono seria escolha arbitraria.
  select count(*) into v_ambiguo
  from (
    select tm.id
    from public.team_members tm
    join public.profiles p
      on lower(p.email) = lower(tm.email)
    join public.tenant_members tn
      on tn.user_id = p.user_id
     and tn.tenant_id = tm.tenant_id
    where tm.user_id is null
      and tm.email is not null
    group by tm.id
    having count(distinct p.user_id) > 1
  ) q;

  if v_ambiguo > 0 then
    raise exception
      'Backfill abortado: % team_member(s) casam com mais de um login por email. '
      'Resolva o email duplicado em profiles antes de aplicar.', v_ambiguo;
  end if;

  -- (b) dois team_members do mesmo tenant apontando para o MESMO login. O dono
  -- do deal deixaria de ser identificavel a partir do usuario.
  select count(*) into v_colisao
  from (
    select tm.tenant_id, p.user_id
    from public.team_members tm
    join public.profiles p
      on lower(p.email) = lower(tm.email)
    join public.tenant_members tn
      on tn.user_id = p.user_id
     and tn.tenant_id = tm.tenant_id
    where tm.email is not null
    group by tm.tenant_id, p.user_id
    having count(distinct tm.id) > 1
  ) q;

  if v_colisao > 0 then
    raise exception
      'Backfill abortado: % login(s) apontados por mais de um team_member no '
      'mesmo tenant.', v_colisao;
  end if;
end $$;

-- O UPDATE. `where tm.user_id is null` deixa a migration idempotente e, mais
-- que isso, nao sobrescreve vinculo feito na mao: se alguem ja ligou o membro a
-- um login, o email nao tem autoridade para desfazer.
update public.team_members tm
set user_id = p.user_id,
    updated_at = now()
from public.profiles p
join public.tenant_members tn
  on tn.user_id = p.user_id
where lower(p.email) = lower(tm.email)
  and tn.tenant_id = tm.tenant_id
  and tm.user_id is null
  and tm.email is not null;
