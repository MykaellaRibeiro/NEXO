-- O ROTEADOR: para qual vendedor vai o deal.
--
-- Uma funcao, nao uma query no orchestrator. A escolha do dono e a gravacao
-- precisam ser a MESMA transacao: se fossem duas idas ao banco, dois leads
-- qualificando ao mesmo tempo leriam a mesma contagem "antes" e iriam para o
-- mesmo vendedor — o rodizio entregaria 2/0 em vez de 1/1 justamente no momento
-- de pico, que e quando ele importa.

create or replace function public.assign_deal_least_loaded(_deal_id uuid)
returns uuid
language plpgsql
security definer
-- SECURITY DEFINER com search_path aberto e escalada de privilegio: quem puder
-- criar uma tabela `deals` num schema a frente na busca faria esta funcao ler a
-- dele. Fixo o caminho aqui.
set search_path = public, pg_temp
as $$
declare
  v_tenant_id uuid;
  v_owner     uuid;
begin
  -- O TENANT VEM DO DEAL, nunca de parametro. Se quem chama pudesse informar o
  -- tenant, um id de deal de um cliente com o tenant de outro faria a funcao
  -- procurar candidato no lugar errado. Aqui os dois saem da mesma linha.
  select d.tenant_id into v_tenant_id
  from public.deals d
  where d.id = _deal_id;

  -- Deal inexistente, ou deal sem tenant (linhas antigas: `deals.tenant_id` e
  -- nullable). Nao e erro — nada a atribuir, e quem chamou segue a vida.
  if v_tenant_id is null then
    return null;
  end if;

  -- ESCOLHA DO DONO.
  --
  -- Candidato = `team_members` DESTE tenant, `role = 'agent'`, com `user_id`
  -- preenchido. O `user_id` nao e decoracao: sem ele o membro e um cadastro sem
  -- login, e atribuir um lead a alguem que nao consegue entrar no sistema e o
  -- mesmo que perder o lead. E por isso que a ponte do passo anterior existe.
  --
  -- O PAPEL AQUI E `team_members.role`, nao `tenant_members.role`. Sao duas
  -- perguntas diferentes e a distincao e deliberada: `tenant_members` diz o que
  -- a pessoa PODE fazer no sistema (e um owner pode tudo), `team_members.role`
  -- diz que funcao ela exerce no time. Quem vende e marcado como 'agent' no
  -- time, seja ele owner ou nao do tenant.
  --
  -- "ABERTO" = deal cujo estagio NAO e terminal (`pipeline_stages.is_system`).
  -- E o mesmo marcador que `getSystemStageIds` usa para achar Ganho/Perdido
  -- (api.ts:44-45) e que o orchestrator ja trata como terminal (index.ts:1175-1177).
  -- `won_at`/`lost_at` NAO servem no lugar: arrastar o card para Ganho no Kanban
  -- nao os preenche (index.ts:1178-1179), entao contariam como aberto um deal
  -- fechado ha meses e o vendedor pararia de receber lead para sempre.
  --
  -- DESEMPATE = quem recebeu ha mais tempo. `max(assigned_at)` e a ultima vez
  -- que aquele candidato foi sorteado; o menor valor e quem esta esperando ha
  -- mais tempo. `nulls first` poe na frente quem NUNCA recebeu — sem isso o
  -- default do Postgres (`nulls last`) mandaria o novato para o fim da fila e
  -- ele so entraria quando todo mundo empatasse em carga.
  --
  -- O terceiro criterio (`tm.id`) nao e cosmetico: sem ele, dois candidatos com
  -- a mesma carga e o mesmo `assigned_at` (ambos nulos, tenant novo) sairiam em
  -- ordem arbitraria do Postgres, e a distribuicao viraria irreproduzivel —
  -- impossivel de testar e de explicar para o cliente.
  select tm.id into v_owner
  from public.team_members tm
  left join lateral (
    select
      count(*) filter (where coalesce(ps.is_system, false) = false) as abertos,
      max(d.assigned_at)                                            as ultimo_recebido
    from public.deals d
    join public.pipeline_stages ps on ps.id = d.stage_id
    where d.tenant_id = v_tenant_id
      and d.owner_id  = tm.id
  ) carga on true
  where tm.tenant_id = v_tenant_id
    and tm.role      = 'agent'
    and tm.user_id is not null
  order by
    coalesce(carga.abertos, 0) asc,
    carga.ultimo_recebido      asc nulls first,
    tm.id                      asc
  limit 1;

  -- Tenant sem nenhum vendedor elegivel. Silencio proposital: o handoff que
  -- chamou esta funcao JA aconteceu e a mensagem JA foi para o lead. Levantar
  -- excecao aqui nao traria vendedor nenhum e ainda sujaria o log do
  -- orchestrator com erro que ninguem pode agir. O deal fica sem dono e aparece
  -- como tal na tela.
  if v_owner is null then
    return null;
  end if;

  -- `tenant_id` no WHERE alem do `id`: o `id` ja e unico, mas esta funcao roda
  -- como DEFINER e portanto sem RLS. Repetir o escopo e o que garante que um
  -- `_deal_id` de outro cliente nao seja escrito com um dono deste — e a mesma
  -- disciplina que o orchestrator aplica em todas as queries dele.
  update public.deals
  set owner_id    = v_owner,
      assigned_at = now()
  where id        = _deal_id
    and tenant_id = v_tenant_id;

  return v_owner;
end;
$$;

comment on function public.assign_deal_least_loaded(uuid) is
  'Atribui o deal ao team_member role=agent (com user_id) do mesmo tenant com '
  'menos deals abertos; empate pelo que recebeu ha mais tempo. Grava owner_id e '
  'assigned_at. Devolve o team_members.id escolhido, ou NULL se nao ha candidato.';

-- QUEM PODE CHAMAR.
--
-- Funcao nova no Postgres nasce com EXECUTE para PUBLIC. Somada a SECURITY
-- DEFINER — que ignora RLS — isso daria a QUALQUER usuario autenticado o poder
-- de reatribuir qualquer deal de QUALQUER tenant, bastando ter o uuid: a funcao
-- deriva o tenant do proprio deal, entao ela obedeceria sem reclamar. O unico
-- chamador legitimo e o orchestrator, que usa service_role.
revoke execute on function public.assign_deal_least_loaded(uuid) from public;
grant  execute on function public.assign_deal_least_loaded(uuid) to service_role;
