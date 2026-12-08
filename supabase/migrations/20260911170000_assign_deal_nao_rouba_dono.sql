-- A DISTRIBUICAO NAO TIRA O LEAD DE QUEM JA O TEM.
--
-- O QUE ACONTECIA. A versao anterior gravava `owner_id` incondicionalmente. Como
-- a RPC e chamada a cada handoff, um deal que ja tinha dono — atribuido antes,
-- ou escolhido na mao pelo dropdown "Responsavel" do modal — trocava de dono
-- sozinho no handoff seguinte. Foi observado num deal real do tenant de teste
-- (Lead Prova 5): tinha dono, passou por um segundo handoff e mudou de vendedor
-- sem ninguem pedir.
--
-- POR QUE ISSO E PIOR QUE PARECE. Quem perde o lead nao recebe aviso nenhum: o
-- card some do funil dele entre uma olhada e outra. E a escolha MANUAL do
-- vendedor e justamente a que o rodizio nao deveria ter autoridade para desfazer
-- — automatico sobrescrevendo decisao humana, em silencio.
--
-- A REGRA AGORA: `owner_id` nulo e a unica porta de entrada da distribuicao. Deal
-- com dono devolve o dono atual e nao encosta em `assigned_at` — quem chamou
-- continua recebendo um uuid valido, entao nada no orchestrator muda de forma.
--
-- O resto da funcao e identico a 20260911130000: mesma escolha por menor carga
-- aberta, mesmo desempate, mesmo NULL quando nao ha candidato.

create or replace function public.assign_deal_least_loaded(_deal_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant_id uuid;
  v_owner     uuid;
  v_atual     uuid;
begin
  -- Tenant E dono atual na MESMA leitura. Eram duas perguntas sobre a mesma
  -- linha; separa-las abriria espaco para a linha mudar no meio.
  select d.tenant_id, d.owner_id
    into v_tenant_id, v_atual
  from public.deals d
  where d.id = _deal_id;

  if v_tenant_id is null then
    return null;
  end if;

  -- JA TEM DONO: devolve quem e e sai. Sem UPDATE, sem `assigned_at` novo —
  -- mexer na data faria o desempate do proximo rodizio achar que essa pessoa
  -- acabou de receber um lead que ela tem ha dias.
  if v_atual is not null then
    return v_atual;
  end if;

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

  if v_owner is null then
    return null;
  end if;

  -- `owner_id is null` TAMBEM no WHERE, e nao so no IF acima. Entre a leitura e
  -- esta escrita cabe outro escritor — o vendedor escolhendo o responsavel na
  -- tela, um segundo handoff simultaneo. Sem esta condicao, a corrida ainda
  -- roubaria o deal; e o mesmo cuidado que o orchestrator ja aplica ao mover o
  -- card, onde a elegibilidade se repete no WHERE do UPDATE.
  update public.deals
  set owner_id    = v_owner,
      assigned_at = now()
  where id        = _deal_id
    and tenant_id = v_tenant_id
    and owner_id is null;

  if not found then
    -- Alguem atribuiu entre a leitura e a escrita. Devolve o dono que ficou, e
    -- nao o que esta funcao teria escolhido: quem chamou precisa do dono REAL.
    select d.owner_id into v_atual from public.deals d where d.id = _deal_id;
    return v_atual;
  end if;

  return v_owner;
end;
$$;

comment on function public.assign_deal_least_loaded(uuid) is
  'Atribui o deal ao team_member role=agent (com user_id) do mesmo tenant com '
  'menos deals abertos; empate pelo que recebeu ha mais tempo. SO age quando '
  'owner_id esta nulo — deal com dono devolve o dono atual, sem tocar em '
  'assigned_at. Devolve o team_members.id, ou NULL se nao ha candidato.';
