-- ============================================================================
-- B4 (extensao) — SOLICITACAO E APROVACAO DE ACESSO DE PLATAFORMA
--
-- `20260923040000` criou `platform_admins`, mas entrar nela so era possivel por
-- INSERT manual no SQL Editor — a mesma coisa que o B4 existe para eliminar,
-- so que um nivel acima. Aqui a pessoa pede de dentro do app e um admin aprova
-- pela tela de plataforma.
--
-- ----------------------------------------------------------------------------
-- NAO E CADASTRO PUBLICO, E NAO MANDA E-MAIL
-- ----------------------------------------------------------------------------
-- `request_platform_access` e para `authenticated`: a pessoa JA TEM login no
-- Nexo, ela so esta pedindo um papel a mais. Nao ha caminho para quem nao esta
-- logado — `anon` nao tem grant em nenhuma das tres funcoes.
--
-- Nenhuma notificacao sai daqui. Nao ha provedor de e-mail decidido no projeto,
-- e inventar um seria escolher infraestrutura no meio de uma migration. O admin
-- ve as pendentes quando abre a tela; a fila e o canal.
--
-- ----------------------------------------------------------------------------
-- NAO CONFUNDIR COM `tenant_invites`
-- ----------------------------------------------------------------------------
-- `tenant_invites` (5 linhas) e o INVERSO: alguem de dentro convida um e-mail,
-- com token e validade, para entrar em UM TENANT. Aqui a direcao e a oposta (a
-- pessoa pede) e o escopo e a PLATAFORMA INTEIRA, nao um cliente. Sem token e
-- sem expiracao: nao ha link para carregar segredo, porque nao ha e-mail — o
-- pedido nasce ja autenticado.
--
-- ----------------------------------------------------------------------------
-- A IDENTIDADE NUNCA VEM POR PARAMETRO
-- ----------------------------------------------------------------------------
-- `request_platform_access` recebe SO o motivo. `user_id` sai de `auth.uid()` e
-- `user_email` de `auth.users` — se qualquer um dos dois fosse argumento, pedir
-- acesso em nome de outra pessoa seria uma chamada de RPC, e a aprovacao de um
-- admin distraido viraria escalacao de privilegio para um terceiro.
-- ============================================================================


-- ============================================================================
-- (a) platform_admin_requests
-- ============================================================================
create table if not exists public.platform_admin_requests (
  id          uuid        primary key default gen_random_uuid(),
  user_id     uuid        not null references auth.users(id) on delete cascade,
  -- SNAPSHOT do e-mail no momento do pedido, e nao um join na hora de ler.
  -- `auth.users.email` muda, e a lista de decisoes passadas tem de mostrar o
  -- endereco que o admin viu quando decidiu. Para saber o e-mail ATUAL de
  -- alguem, a fonte e `auth.users`; esta coluna e historico.
  user_email  text        not null,
  reason      text,
  -- `text` + CHECK, e nao enum: o conjunto e fechado do mesmo jeito, e um enum
  -- novo aqui seria o quarto tipo de papel/estado do schema — ja ha app_role,
  -- member_role e tenant_role, e a confusao entre eles e documentada.
  status      text        not null default 'pending'
                          check (status in ('pending', 'approved', 'denied')),
  decided_by  uuid,
  decided_at  timestamptz,
  created_at  timestamptz not null default now()
);

-- NO MAXIMO UMA PENDENTE POR PESSOA. Parcial de proposito: o historico de
-- pedidos negados e aprovados fica inteiro, e so o estado 'pending' e unico.
-- Quem foi negado PODE pedir de novo — o veto e da decisao, nao permanente, e
-- transformar um 'denied' em bloqueio para sempre seria uma politica que
-- ninguem pediu.
--
-- E o que faz o "chamar de novo devolve a mesma linha" ser garantia do BANCO e
-- nao do `if` da RPC: duas chamadas simultaneas nao criam duas pendentes.
create unique index if not exists platform_admin_requests_um_pendente_por_user_idx
  on public.platform_admin_requests (user_id)
  where status = 'pending';

-- A fila que o admin abre: pendentes primeiro, mais recentes no topo.
create index if not exists platform_admin_requests_status_created_idx
  on public.platform_admin_requests (status, created_at desc);

alter table public.platform_admin_requests enable row level security;

-- NENHUMA POLICY, mesma regra de `platform_admins` e do log. Nem quem pediu le a
-- propria linha pelo PostgREST — o retorno da RPC e o unico canal. Sem isso, a
-- tabela viraria uma lista de quem tentou virar admin, legivel por qualquer
-- pessoa logada.
revoke all on table public.platform_admin_requests from anon, authenticated;

comment on table public.platform_admin_requests is
  'Pedidos de acesso a plataforma, feitos de dentro do app por usuario ja logado. Sem policy: '
  'o unico caminho sao as RPCs request_platform_access / list_platform_access_requests / '
  'decide_platform_access. user_email e SNAPSHOT do momento do pedido, nao o e-mail atual. '
  'Unique parcial em (user_id) where status=pending: uma pendente por pessoa, historico '
  'inteiro preservado, e quem foi negado pode pedir de novo. '
  'NAO E tenant_invites, que e convite por token para UM tenant.';


-- ============================================================================
-- (b) request_platform_access(p_reason)
-- ============================================================================
-- A UNICA das tres que NAO exige `is_platform_admin()`: e o pedido, entao exigir
-- o papel para pedir o papel nao faria sentido. O que ela exige e sessao —
-- `auth.uid()` nulo para na primeira linha.
--
-- NAO GRAVA em `platform_admin_access_log`: aquele log e de ACAO DE ADMIN sobre
-- dado de cliente, e quem chama isto ainda nao e admin. O rastro do pedido e a
-- propria linha em `platform_admin_requests`, com `created_at`.
create or replace function public.request_platform_access(p_reason text default null)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_email   text;
  v_reason  text;
  v_req     public.platform_admin_requests%rowtype;
begin
  if v_user_id is null then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  -- JA E ADMIN: sai sem criar nada. Uma pendente de quem ja tem o papel so
  -- entulharia a fila do outro admin com trabalho que nao existe.
  if public.is_platform_admin() then
    return json_build_object(
      'request_id', null,
      'status',     'already_admin',
      'created_at', null
    );
  end if;

  -- MOTIVO: normaliza branco para NULL e recusa texto gigante. O limite nao esta
  -- na coluna porque a tabela foi especificada como `reason text` — a validacao
  -- fica aqui, que e por onde todo mundo passa.
  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  if length(v_reason) > 1000 then
    raise exception 'request_platform_access: motivo tem % caracteres, o limite e 1000',
      length(v_reason)
      using errcode = '22023';
  end if;

  -- JA PEDIU: devolve a MESMA linha. Nao atualiza o motivo de proposito — o
  -- pedido e o que a pessoa escreveu quando pediu, e deixar reescrever daria a
  -- ela a chance de trocar o texto depois que um admin ja leu a fila.
  select * into v_req
    from public.platform_admin_requests r
   where r.user_id = v_user_id
     and r.status = 'pending'
   limit 1;

  if found then
    return json_build_object(
      'request_id', v_req.id,
      'status',     v_req.status,
      'created_at', v_req.created_at
    );
  end if;

  -- O E-MAIL SAI DE `auth.users`, NUNCA DE PARAMETRO. Esta e a linha que impede
  -- pedir acesso em nome de outra pessoa.
  select u.email into v_email from auth.users u where u.id = v_user_id;

  if v_email is null then
    raise exception 'usuario % nao encontrado em auth.users', v_user_id
      using errcode = 'P0002';
  end if;

  -- `on conflict` no indice parcial: se duas chamadas da mesma pessoa chegarem
  -- juntas, a segunda nao cria linha nova. O `select` acima resolve o caso
  -- comum; isto resolve a corrida, e sao coisas diferentes.
  insert into public.platform_admin_requests (user_id, user_email, reason)
  values (v_user_id, v_email, v_reason)
  on conflict (user_id) where status = 'pending' do nothing
  returning * into v_req;

  if v_req.id is null then
    select * into v_req
      from public.platform_admin_requests r
     where r.user_id = v_user_id and r.status = 'pending'
     limit 1;
  end if;

  return json_build_object(
    'request_id', v_req.id,
    'status',     v_req.status,
    'created_at', v_req.created_at
  );
end;
$$;

comment on function public.request_platform_access(text) is
  'Pede acesso a plataforma. Qualquer usuario logado; NAO exige is_platform_admin(). '
  'user_id vem de auth.uid() e user_email de auth.users — nenhum dos dois e parametro, e e '
  'isso que impede pedir em nome de outra pessoa. Ja e admin: devolve status=already_admin '
  'sem criar linha. Ja tem pendente: devolve a MESMA linha, sem duplicar e sem atualizar o '
  'motivo. Quem foi negado pode pedir de novo. Nao grava em platform_admin_access_log: '
  'aquele log e de acao de admin, e quem chama isto ainda nao e. '
  'Erros: 42501 sem sessao, 22023 motivo acima de 1000 caracteres, P0002 usuario inexistente.';

revoke all on function public.request_platform_access(text) from public;
grant execute on function public.request_platform_access(text) to authenticated;


-- ============================================================================
-- (c) list_platform_access_requests(p_status)
-- ============================================================================
create or replace function public.list_platform_access_requests(p_status text default 'pending')
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin  uuid := auth.uid();
  v_status text;
  v_out    json;
begin
  -- AUTORIZACAO PRIMEIRO. Nada acima desta linha le a tabela.
  if not public.is_platform_admin() then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  v_status := lower(btrim(coalesce(p_status, 'pending')));

  -- CONJUNTO FECHADO, e erro em vez de lista vazia: `p_status='pendente'` (em
  -- portugues, que e o erro obvio de quem escreve a tela) devolveria zero linhas
  -- e pareceria "nao ha pedidos" — exatamente a leitura errada numa fila de
  -- aprovacao.
  if v_status not in ('pending', 'approved', 'denied', 'all') then
    raise exception 'list_platform_access_requests: p_status invalido (%). '
                    'Aceitos: pending, approved, denied, all', p_status
      using errcode = '22023';
  end if;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin, null, 'list_access_requests', v_status);

  select coalesce(json_agg(json_build_object(
           'id',         r.id,
           'user_id',    r.user_id,
           'user_email', r.user_email,
           'reason',     r.reason,
           'status',     r.status,
           'created_at', r.created_at,
           'decided_by', r.decided_by,
           'decided_at', r.decided_at
         ) order by r.created_at desc), '[]'::json)
    into v_out
    from public.platform_admin_requests r
   where v_status = 'all' or r.status = v_status;

  return v_out;
end;
$$;

comment on function public.list_platform_access_requests(text) is
  'Fila de pedidos de acesso a plataforma. Exige is_platform_admin(). p_status: pending '
  '(default), approved, denied ou all — valor fora disso levanta 22023 em vez de devolver '
  'lista vazia, que numa fila de aprovacao se leria como "nao ha pedidos". Ordena por '
  'created_at desc. Grava platform_admin_access_log com action=list_access_requests e '
  'target=<status consultado>. '
  'Erros: 42501 insufficient_privilege, 22023 p_status invalido.';

revoke all on function public.list_platform_access_requests(text) from public;
grant execute on function public.list_platform_access_requests(text) to authenticated;


-- ============================================================================
-- (d) decide_platform_access(p_request_id, p_approve)
-- ============================================================================
-- NINGUEM DECIDE O PROPRIO PEDIDO. Hoje isso so poderia acontecer com alguem que
-- ja e admin e tem uma pendente antiga (a RPC de pedido recusa criar para admin,
-- mas uma linha pode ter sobrado de antes de a pessoa ser promovida). O custo de
-- checar e uma comparacao; o custo de nao checar e auto-promocao.
create or replace function public.decide_platform_access(
  p_request_id uuid,
  p_approve    boolean
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin  uuid := auth.uid();
  v_req    public.platform_admin_requests%rowtype;
  v_status text;
begin
  if not public.is_platform_admin() then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_request_id is null or p_approve is null then
    raise exception 'decide_platform_access: p_request_id e p_approve sao obrigatorios'
      using errcode = '22004';
  end if;

  -- `FOR UPDATE` TRAVA A LINHA ATE O FIM DA TRANSACAO. Sem ele, dois admins
  -- clicando em "aprovar" ao mesmo tempo leriam os dois `status='pending'`,
  -- passariam os dois pela checagem e gravariam os dois — duas linhas de log
  -- para uma decisao, e a segunda sem nada a decidir. Com o lock, a segunda
  -- espera, le `approved` e cai no erro de "ja decidida", que e a resposta certa.
  select * into v_req
    from public.platform_admin_requests r
   where r.id = p_request_id
     for update;

  if not found then
    raise exception 'solicitacao % nao encontrada', p_request_id using errcode = 'P0002';
  end if;

  if v_req.user_id = v_admin then
    raise exception 'voce nao pode decidir a propria solicitacao de acesso'
      using errcode = '42501';
  end if;

  if v_req.status <> 'pending' then
    raise exception 'solicitacao % ja foi decidida (status=%)', p_request_id, v_req.status
      using errcode = '22023';
  end if;

  v_status := case when p_approve then 'approved' else 'denied' end;

  -- APROVAR CRIA O ADMIN. `on conflict do nothing` porque a pessoa pode ter sido
  -- posta na tabela por INSERT manual entre o pedido e a decisao — nesse caso o
  -- pedido ainda precisa sair de 'pending', e falhar aqui deixaria a fila presa.
  if p_approve then
    insert into public.platform_admins (user_id, granted_by)
    values (v_req.user_id, v_admin)
    on conflict (user_id) do nothing;
  end if;

  -- NEGAR NAO TOCA `platform_admins`. Nao ha DELETE aqui de proposito: negar um
  -- PEDIDO nao e revogar um acesso que a pessoa ja tenha por outro caminho, e
  -- juntar as duas coisas faria uma negativa de rotina derrubar um admin ativo.
  -- Revogar e operacao propria, que este passo nao tem.
  update public.platform_admin_requests r
     set status     = v_status,
         decided_by = v_admin,
         decided_at = now()
   where r.id = p_request_id
     and r.status = 'pending';

  if not found then
    raise exception 'solicitacao % ja foi decidida', p_request_id using errcode = '22023';
  end if;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin,
          null,
          case when p_approve then 'approve_platform_access' else 'deny_platform_access' end,
          v_req.user_email);

  return json_build_object(
    'request_id', p_request_id,
    'status',     v_status,
    'user_email', v_req.user_email
  );
end;
$$;

comment on function public.decide_platform_access(uuid, boolean) is
  'Aprova ou nega um pedido de acesso a plataforma. Exige is_platform_admin(). Recusa decidir '
  'o PROPRIO pedido (42501) e pedido que nao esteja pending (22023). Aprovar insere em '
  'platform_admins com granted_by=auth.uid() (on conflict do nothing); negar NAO toca '
  'platform_admins — negar um pedido nao e revogar acesso existente, e revogacao e operacao '
  'propria que ainda nao existe. SELECT FOR UPDATE serializa dois admins decidindo junto. '
  'Grava platform_admin_access_log com action=approve_platform_access|deny_platform_access e '
  'target=<e-mail do solicitante, como estava no pedido>. '
  'Erros: 42501 nao e admin ou e o proprio pedido, 22004 argumento nulo, '
  '22023 pedido ja decidido, P0002 pedido inexistente.';

revoke all on function public.decide_platform_access(uuid, boolean) from public;
grant execute on function public.decide_platform_access(uuid, boolean) to authenticated;
