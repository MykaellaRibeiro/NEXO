-- ============================================================================
-- B4 — CONTROL PLANE DA PLATAFORMA
--
-- Hoje a Wolf configura `qualification_questions` e os criterios de movimentacao
-- da IA abrindo o SQL Editor, cliente a cliente. Isto poe as duas coisas atras
-- de RPC, com papel proprio e log.
--
-- ----------------------------------------------------------------------------
-- POR QUE `platform_admins` E NAO `user_roles`
-- ----------------------------------------------------------------------------
-- Ja existe um papel global no schema: `public.user_roles` (enum `app_role` =
-- {admin, user}, 11 linhas, UM `admin`) com a funcao `has_role`. Ele NAO foi
-- reusado, e a razao nao e estetica:
--
--   * `app_role.admin` nunca significou "equipe Wolf" — significou "admin", sem
--     dono definido, num tempo em que nao havia multi-tenant. Dar a ele poder
--     sobre TODOS os tenants seria reinterpretar uma linha de dado existente.
--   * `user_roles` nao autoriza nada hoje: NENHUMA policy do banco chama
--     `has_role`. O unico consumidor e o `isAdmin` de
--     `useCompanySettings.tsx:41`, que esconde UI sem autorizar coisa alguma.
--   * A policy de leitura dela e `auth.uid() = user_id` — cada um ve o proprio
--     papel. `platform_admins` nao tem policy nenhuma: nem o proprio admin le a
--     tabela pelo PostgREST.
--
-- `user_roles` fica como papel global MORTO, para remover num passo proprio
-- junto com o front. Registrado em docs/NEXO-2.0-PASSO-A-PASSO.md.
--
-- ----------------------------------------------------------------------------
-- `tenant_id` NA RPC E SELETOR, NUNCA CREDENCIAL
-- ----------------------------------------------------------------------------
-- Todas as RPCs daqui recebem `p_tenant_id` (ou o resolvem a partir de um id de
-- etapa) e NENHUMA usa esse valor para decidir se pode. Quem decide e sempre
-- `is_platform_admin()`, que le `auth.uid()` — o tenant so escolhe SOBRE QUEM a
-- acao acontece. Passar o tenant de outro cliente nao eleva privilegio: ou o
-- chamador e admin da plataforma para todos, ou para nenhum.
--
-- TODAS SAO SECURITY DEFINER, ou seja BYPASSAM RLS. O isolamento e a checagem de
-- `is_platform_admin()` como PRIMEIRA instrucao, antes de qualquer leitura ou
-- escrita — falha fechada. Nao ha caminho que leia dado de tenant antes de saber
-- quem esta perguntando.
--
-- NENHUM RETORNO CARREGA CREDENCIAL. `nina_settings` tem `meta_access_token`,
-- os tres campos Z-API, `elevenlabs_api_key` e `system_prompt_override`: nada
-- disso aparece em RPC nenhuma deste arquivo. As colunas lidas estao escritas
-- uma a uma, e e por isso que nao ha `select *` em lugar algum aqui.
-- ============================================================================


-- ============================================================================
-- (a) platform_admins — quem e da Wolf
-- ============================================================================
-- SEM SEED. Os admins entram por INSERT manual no SQL Editor, com o e-mail
-- resolvido na hora. Nao ha como o repo saber quais usuarios sao da equipe: dos
-- 11 da base, 5 tem e-mail @example.com e TODOS OS CINCO sao `owner` de um
-- tenant de cliente — o dominio nao separa equipe de cliente. Semear por palpite
-- seria dar poder sobre todos os clientes a quem talvez nao deva ter.
create table if not exists public.platform_admins (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  -- Quem concedeu. SEM FK de proposito: o primeiro admin e concedido por
  -- ninguem (INSERT manual, `null`), e um admin removido nao pode apagar o
  -- registro de que concedeu acesso a outro — e justamente essa linha que a
  -- auditoria precisa.
  granted_by uuid,
  created_at timestamptz not null default now()
);

alter table public.platform_admins enable row level security;

-- NENHUMA POLICY. Com RLS ligada e sem policy, `authenticated` nao le, nao
-- escreve e nao descobre se alguem esta na tabela — inclusive ele mesmo. Quem
-- chega aqui e `service_role` (que bypassa RLS) e `is_platform_admin()`, que e
-- SECURITY DEFINER e por isso nao passa por policy.
--
-- O `revoke` repete a regra no nivel do GRANT, porque o Supabase concede por
-- default privileges: sem ele a tabela nasceria legivel para `authenticated`
-- caso alguem criasse uma policy permissiva depois.
revoke all on table public.platform_admins from anon, authenticated;

comment on table public.platform_admins is
  'Equipe da Wolf: quem pode configurar a IA de QUALQUER tenant. Control plane, separado de '
  'tenant_members (que e o papel DENTRO de um cliente). Sem policy nenhuma: nem o proprio '
  'admin le esta tabela pelo PostgREST; o unico caminho e is_platform_admin(). '
  'NAO CONFUNDIR com user_roles.role=admin, que e papel global morto de antes do multi-tenant '
  'e nao autoriza nada.';


-- ============================================================================
-- (b) is_platform_admin()
-- ============================================================================
-- `auth.uid()` e NULL quando nao ha usuario — service_role, cron, psql. Nesses
-- casos a funcao devolve FALSE, e isso e deliberado: as RPCs daqui sao para
-- gente da Wolf logada, e um job que precise fazer o mesmo usa service_role
-- direto na tabela, onde o bypass e explicito e visivel.
--
-- ATENCAO ao usar isto em trigger: o guard de `pipeline_stages` la embaixo tem
-- de liberar `auth.uid() IS NULL` ANTES de chamar esta funcao, senao o
-- orquestrador (que roda sem usuario) seria tratado como cliente.
create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.platform_admins pa
     where pa.user_id = auth.uid()
  );
$$;

comment on function public.is_platform_admin() is
  'true quando auth.uid() esta em platform_admins. FALSE para service_role e qualquer '
  'contexto sem usuario (auth.uid() nulo) — quem precisa disso em trigger tem de liberar o '
  'nulo antes de chamar. Unica fonte de autorizacao das RPCs de plataforma.';

revoke all on function public.is_platform_admin() from public;
grant execute on function public.is_platform_admin() to authenticated;


-- ============================================================================
-- (c) platform_admin_access_log
-- ============================================================================
-- Toda acao de plataforma deixa linha, inclusive as de LEITURA — `list_tenants`
-- e `get_tenant_ai_config` gravam igual as de escrita. Ler a configuracao de IA
-- de um cliente e acesso a dado de cliente, e o log existe para responder "quem
-- da Wolf olhou o que, e quando", nao so "quem mudou o que".
--
-- ESCRITO NA MESMA TRANSACAO DA ACAO: se a acao falhar (validacao, permissao,
-- erro), a linha de log cai junto no rollback. Log de tentativa que nao
-- aconteceu seria pior que nao ter log.
--
-- NAO GRAVA TENTATIVA NEGADA, e isso e limitacao conhecida: a checagem de
-- `is_platform_admin()` levanta excecao, o que aborta a transacao e levaria
-- junto qualquer insert de log feito antes. Registrar negativa exige transacao
-- autonoma (dblink ou similar), que nao entra aqui.
create table if not exists public.platform_admin_access_log (
  id            uuid        primary key default gen_random_uuid(),
  -- SEM FK para auth.users: apagar o usuario nao pode apagar o rastro do que
  -- ele fez. Mesmo motivo de `granted_by`.
  admin_user_id uuid        not null,
  -- NULL em acao que nao e sobre um tenant especifico (`list_tenants`).
  tenant_id     uuid,
  action        text        not null,
  -- O alvo dentro do tenant, quando ha um: id de etapa, contagem de perguntas
  -- gravadas. Texto livre de proposito — e rastro, nao chave estrangeira.
  target        text,
  created_at    timestamptz not null default now()
);

-- As duas perguntas que este log responde: "o que este admin andou fazendo" e
-- "quem mexeu neste cliente". Uma ordem de indice para cada.
create index if not exists platform_admin_access_log_admin_created_idx
  on public.platform_admin_access_log (admin_user_id, created_at desc);

create index if not exists platform_admin_access_log_tenant_created_idx
  on public.platform_admin_access_log (tenant_id, created_at desc);

alter table public.platform_admin_access_log enable row level security;

-- NENHUMA POLICY, mesma regra de `platform_admins`. Quem escreve sao as RPCs
-- (SECURITY DEFINER). Ninguem edita nem apaga: log que o auditado pode reescrever
-- nao e log.
revoke all on table public.platform_admin_access_log from anon, authenticated;

comment on table public.platform_admin_access_log is
  'Uma linha por acao de plataforma, LEITURA INCLUSIVE. Escrito na mesma transacao da acao, '
  'entao acao revertida nao deixa log. Nao registra tentativa NEGADA: a excecao de '
  'is_platform_admin() aborta a transacao e levaria a linha junto. Sem policy: so as RPCs e '
  'service_role chegam aqui.';


-- ============================================================================
-- (d) list_tenants_for_platform()
-- ============================================================================
-- `is_active` VEM DE `nina_settings.is_active`, E NAO DE `tenants`: a tabela
-- `tenants` (id, name, slug, plan, created_by, created_at, updated_at) NAO TEM
-- coluna de status. O unico "ativo" que existe no schema e o da configuracao da
-- Nina, que quer dizer "a IA responde neste tenant" — hoje true em 8 dos 9.
-- Se o sentido pretendido for "assinatura ativa", esse dado nao existe em lugar
-- nenhum e o campo tem de mudar de fonte.
create or replace function public.list_tenants_for_platform()
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin uuid := auth.uid();
  v_out   json;
begin
  -- AUTORIZACAO PRIMEIRO, antes de qualquer leitura. Nao ha nada acima desta
  -- linha que toque dado de cliente.
  if not public.is_platform_admin() then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin, null, 'list_tenants', null);

  select coalesce(json_agg(x order by x.created_at), '[]'::json)
    into v_out
  from (
    select
      t.id          as tenant_id,
      t.name        as name,
      t.created_at  as created_at,
      (select count(*) from public.tenant_members tm where tm.tenant_id = t.id)          as members_count,
      -- sellers_count = pessoa do time com login. `team_members` (quem aparece
      -- como vendedor) e `tenant_members` (quem tem acesso) sao tabelas
      -- distintas e nao sincronizadas — a divida ja esta registrada. Aqui o
      -- pedido e explicito: team_members com user_id nao nulo.
      (select count(*) from public.team_members tmb
        where tmb.tenant_id = t.id and tmb.user_id is not null)                          as sellers_count,
      coalesce(ns.is_active, false)                                                      as is_active,
      -- `jsonb_array_length` levanta excecao se o valor nao for array, e a coluna
      -- e jsonb livre — o `case` e o que impede um cadastro torto de derrubar a
      -- listagem inteira da plataforma.
      case
        when ns.qualification_questions is null then false
        when jsonb_typeof(ns.qualification_questions) <> 'array' then false
        else jsonb_array_length(ns.qualification_questions) > 0
      end                                                                                as has_qualification_questions,
      coalesce(length(btrim(ns.handoff_message)) > 0, false)                             as has_handoff_message
    from public.tenants t
    left join public.nina_settings ns on ns.tenant_id = t.id
  ) x;

  return v_out;
end;
$$;

comment on function public.list_tenants_for_platform() is
  'Lista TODOS os tenants para a equipe da Wolf. Exige is_platform_admin(). Grava uma linha '
  'em platform_admin_access_log com action=list_tenants. Campos: tenant_id, name, created_at, '
  'members_count (tenant_members), sellers_count (team_members com user_id), is_active (vem de '
  'nina_settings.is_active = a IA responde; tenants NAO tem coluna de status), '
  'has_qualification_questions, has_handoff_message. Nenhuma credencial. '
  'Erro: 42501 insufficient_privilege.';

revoke all on function public.list_tenants_for_platform() from public;
grant execute on function public.list_tenants_for_platform() to authenticated;


-- ============================================================================
-- (e) get_tenant_ai_config(p_tenant_id)
-- ============================================================================
create or replace function public.get_tenant_ai_config(p_tenant_id uuid)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin uuid := auth.uid();
  v_out   json;
begin
  if not public.is_platform_admin() then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_tenant_id is null then
    raise exception 'get_tenant_ai_config: p_tenant_id e obrigatorio' using errcode = '22004';
  end if;

  -- Tenant inexistente levanta P0002 e NAO devolve objeto vazio: para quem esta
  -- na tela de plataforma, "nao existe" e "nao tem configuracao" pedem acoes
  -- diferentes. Aqui nao ha razao para esconder a diferenca — o chamador ja e
  -- admin de todos os tenants, entao a mensagem nao vaza nada que ele nao possa
  -- descobrir com `list_tenants_for_platform`.
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    raise exception 'tenant % nao encontrado', p_tenant_id using errcode = 'P0002';
  end if;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin, p_tenant_id, 'get_tenant_ai_config', null);

  select json_build_object(
    'tenant_id',               p_tenant_id,
    -- `qualification_questions` sai CRU, como esta no banco: e a tela de
    -- plataforma que precisa ver o cadastro torto para poder consertar. Filtrar
    -- aqui esconderia justamente o que ela existe para arrumar.
    'qualification_questions', ns.qualification_questions,
    'sdr_name',                ns.sdr_name,
    'company_name',            ns.company_name,
    'stages', coalesce((
      select json_agg(json_build_object(
               'id',                  ps.id,
               'title',               ps.title,
               'position',            ps.position,
               'is_ai_managed',       ps.is_ai_managed,
               'ai_trigger_criteria', ps.ai_trigger_criteria
             ) order by ps.position, ps.id)
        from public.pipeline_stages ps
       where ps.tenant_id = p_tenant_id
         and ps.is_active = true
    ), '[]'::json)
  )
    into v_out
  from public.nina_settings ns
  where ns.tenant_id = p_tenant_id;

  -- Tenant existe mas nao tem linha em `nina_settings`: o select acima nao casa
  -- e `v_out` fica NULL. Devolve o objeto com os campos vazios e as etapas, em
  -- vez de null solto — a tela precisa listar as etapas mesmo sem config de IA.
  if v_out is null then
    select json_build_object(
      'tenant_id',               p_tenant_id,
      'qualification_questions', null,
      'sdr_name',                null,
      'company_name',            null,
      'stages', coalesce((
        select json_agg(json_build_object(
                 'id',                  ps.id,
                 'title',               ps.title,
                 'position',            ps.position,
                 'is_ai_managed',       ps.is_ai_managed,
                 'ai_trigger_criteria', ps.ai_trigger_criteria
               ) order by ps.position, ps.id)
          from public.pipeline_stages ps
         where ps.tenant_id = p_tenant_id
           and ps.is_active = true
      ), '[]'::json)
    ) into v_out;
  end if;

  return v_out;
end;
$$;

comment on function public.get_tenant_ai_config(uuid) is
  'Configuracao de IA de UM tenant para a equipe da Wolf. p_tenant_id e SELETOR, nao '
  'credencial: quem autoriza e is_platform_admin(). Devolve tenant_id, '
  'qualification_questions (cru, como esta no banco), sdr_name, company_name e stages ativos '
  '[{id,title,position,is_ai_managed,ai_trigger_criteria}]. NENHUMA credencial e nenhum '
  'system_prompt_override. Grava log. '
  'Erros: 42501 insufficient_privilege, 22004 p_tenant_id nulo, P0002 tenant inexistente.';

revoke all on function public.get_tenant_ai_config(uuid) from public;
grant execute on function public.get_tenant_ai_config(uuid) to authenticated;


-- ============================================================================
-- (f) update_tenant_qualification_questions(p_tenant_id, p_questions)
-- ============================================================================
-- O FORMATO VALIDADO AQUI E O QUE O ORQUESTRADOR LE em
-- `nina-orchestrator/index.ts:1075-1100`: array de objetos com `key` (texto nao
-- vazio), `question` (texto nao vazio) e `required` (booleano).
--
-- O orquestrador FALHA ABERTO de proposito — item torto ele PULA, e a
-- qualificacao simplesmente nao liga. Isso e certo la (nao prender lead por
-- cadastro errado) e errado aqui: se a RPC aceitasse calada um item sem `key`,
-- o admin sairia da tela achando que configurou e a Nina nunca perguntaria
-- nada. Entao esta funcao FALHA FECHADA, com a posicao do item na mensagem.
create or replace function public.update_tenant_qualification_questions(
  p_tenant_id uuid,
  p_questions jsonb
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin uuid := auth.uid();
  v_item  jsonb;
  v_i     int := 0;
  v_chave text;
begin
  if not public.is_platform_admin() then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_tenant_id is null then
    raise exception 'update_tenant_qualification_questions: p_tenant_id e obrigatorio'
      using errcode = '22004';
  end if;

  if p_questions is null then
    raise exception 'qualification_questions: esperado um array JSON, recebi null. '
                    'Para desligar a qualificacao, mande [] (array vazio).'
      using errcode = '22023';
  end if;

  -- 1. O TOPO TEM DE SER ARRAY. Pega `"texto"`, `123`, `{...}` e `true`.
  if jsonb_typeof(p_questions) <> 'array' then
    raise exception 'qualification_questions: esperado um array JSON, recebi %. '
                    'Formato: [{"key":"orcamento","question":"Qual o orcamento?","required":true}]',
                    jsonb_typeof(p_questions)
      using errcode = '22023';
  end if;

  -- 2. CADA ITEM, COM A POSICAO NA MENSAGEM. Sem o indice, "item invalido" numa
  -- lista de oito perguntas manda o admin procurar no escuro.
  for v_item in select * from jsonb_array_elements(p_questions) loop
    v_i := v_i + 1;

    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'qualification_questions: item % e %, esperado objeto. '
                      'Formato de cada item: {"key":"...","question":"...","required":true|false}',
                      v_i, jsonb_typeof(v_item)
        using errcode = '22023';
    end if;

    -- CHAVE DESCONHECIDA E ERRO, e nao campo ignorado: `{"chave":...}` em vez de
    -- `{"key":...}` passaria como "objeto valido sem key" e o admin levaria a
    -- culpa de um erro de digitacao que o banco viu e calou.
    select string_agg(k, ', ' order by k) into v_chave
      from jsonb_object_keys(v_item) k
     where k not in ('key', 'question', 'required');

    if v_chave is not null then
      raise exception 'qualification_questions: item % tem campo desconhecido (%). '
                      'Os campos aceitos sao exatamente key, question e required.',
                      v_i, v_chave
        using errcode = '22023';
    end if;

    if jsonb_typeof(v_item -> 'key') is distinct from 'string'
       or btrim(coalesce(v_item ->> 'key', '')) = '' then
      raise exception 'qualification_questions: item % precisa de "key" como texto nao vazio.', v_i
        using errcode = '22023';
    end if;

    if jsonb_typeof(v_item -> 'question') is distinct from 'string'
       or btrim(coalesce(v_item ->> 'question', '')) = '' then
      raise exception 'qualification_questions: item % precisa de "question" como texto nao vazio.', v_i
        using errcode = '22023';
    end if;

    -- `required` TEM de vir, e TEM de ser booleano JSON. O orquestrador testa
    -- `linha.required !== true`, entao a string "true" seria lida como falso —
    -- pergunta que o admin marcou como obrigatoria e nunca seria feita.
    if jsonb_typeof(v_item -> 'required') is distinct from 'boolean' then
      raise exception 'qualification_questions: item % precisa de "required" booleano '
                      '(true ou false, sem aspas). Recebi %.',
                      v_i, coalesce(jsonb_typeof(v_item -> 'required'), 'ausente')
        using errcode = '22023';
    end if;
  end loop;

  -- 3. A ESCRITA. `nina_settings` tem de existir: esta funcao NAO cria a linha,
  -- porque a tabela tem CHECK proprio de provider e um INSERT parcial daqui
  -- falharia de um jeito que nao tem nada a ver com qualificacao.
  update public.nina_settings ns
     set qualification_questions = p_questions
   where ns.tenant_id = p_tenant_id;

  if not found then
    raise exception 'tenant % nao tem linha em nina_settings — configure a Nina antes', p_tenant_id
      using errcode = 'P0002';
  end if;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin, p_tenant_id, 'update_qualification_questions',
          jsonb_array_length(p_questions)::text || ' perguntas');

  return json_build_object(
    'tenant_id', p_tenant_id,
    'count',     jsonb_array_length(p_questions)
  );
end;
$$;

comment on function public.update_tenant_qualification_questions(uuid, jsonb) is
  'Grava nina_settings.qualification_questions de QUALQUER tenant. Exige is_platform_admin(); '
  'p_tenant_id e seletor. FALHA FECHADA na validacao, ao contrario do orquestrador, que pula '
  'item torto de proposito: aqui shape errado levanta 22023 com a POSICAO do item, porque o '
  'admin precisa saber que nao configurou. Formato: array de {key:texto nao vazio, '
  'question:texto nao vazio, required:booleano}, sem nenhum outro campo. [] desliga a '
  'qualificacao. Grava log. '
  'Erros: 42501 insufficient_privilege, 22004 p_tenant_id nulo, 22023 shape invalido, '
  'P0002 tenant sem linha em nina_settings.';

revoke all on function public.update_tenant_qualification_questions(uuid, jsonb) from public;
grant execute on function public.update_tenant_qualification_questions(uuid, jsonb) to authenticated;


-- ============================================================================
-- (g) update_stage_ai_criteria(p_stage_id, p_criteria, p_is_ai_managed)
-- ============================================================================
-- Recebe ID DE ETAPA e resolve o tenant a partir dele, em vez de receber os
-- dois: um par (stage_id, tenant_id) vindo de fora poderia discordar, e a
-- funcao teria de decidir em quem acreditar. Com um argumento so nao ha par
-- para divergir.
create or replace function public.update_stage_ai_criteria(
  p_stage_id       uuid,
  p_criteria       text,
  p_is_ai_managed  boolean
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin     uuid := auth.uid();
  v_tenant_id uuid;
begin
  if not public.is_platform_admin() then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_stage_id is null or p_is_ai_managed is null then
    raise exception 'update_stage_ai_criteria: p_stage_id e p_is_ai_managed sao obrigatorios'
      using errcode = '22004';
  end if;

  select ps.tenant_id into v_tenant_id
    from public.pipeline_stages ps
   where ps.id = p_stage_id;

  if not found then
    raise exception 'etapa % nao encontrada', p_stage_id using errcode = 'P0002';
  end if;

  -- ETAPA GERENCIADA PELA IA SEM CRITERIO E CADASTRO MORTO, e o
  -- `analyze-conversation:156-163` prova: ele filtra `is_ai_managed = true` E
  -- `ai_trigger_criteria is not null`. Uma etapa marcada sem criterio nunca
  -- entra na lista e nunca e oferecida a IA — o admin sairia da tela achando
  -- que ligou a etapa. Entao a combinacao e recusada aqui.
  if p_is_ai_managed and btrim(coalesce(p_criteria, '')) = '' then
    raise exception 'etapa marcada como gerenciada pela IA precisa de criterio: '
                    'analyze-conversation ignora etapa com ai_trigger_criteria vazio'
      using errcode = '22023';
  end if;

  -- `nullif(btrim(...), '')` normaliza para NULL: o filtro do
  -- analyze-conversation e `.not('ai_trigger_criteria','is',null)`, entao string
  -- vazia e NULL precisam ser a mesma coisa la e aqui.
  update public.pipeline_stages ps
     set ai_trigger_criteria = nullif(btrim(coalesce(p_criteria, '')), ''),
         is_ai_managed       = p_is_ai_managed
   where ps.id = p_stage_id;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin, v_tenant_id, 'update_stage_ai_criteria', p_stage_id::text);

  return json_build_object(
    'stage_id',      p_stage_id,
    'tenant_id',     v_tenant_id,
    'is_ai_managed', p_is_ai_managed,
    'has_criteria',  nullif(btrim(coalesce(p_criteria, '')), '') is not null
  );
end;
$$;

comment on function public.update_stage_ai_criteria(uuid, text, boolean) is
  'UNICO caminho para gravar pipeline_stages.ai_trigger_criteria e is_ai_managed. Exige '
  'is_platform_admin(); o tenant e resolvido pelo p_stage_id, nao recebido. Recusa '
  'is_ai_managed=true sem criterio, porque analyze-conversation:156-163 filtra por '
  'ai_trigger_criteria not null e a etapa ficaria marcada sem nunca ser oferecida a IA. '
  'Criterio vazio vira NULL. Grava log. '
  'Erros: 42501 insufficient_privilege, 22004 argumento nulo, 22023 marcada sem criterio, '
  'P0002 etapa inexistente.';

revoke all on function public.update_stage_ai_criteria(uuid, text, boolean) from public;
grant execute on function public.update_stage_ai_criteria(uuid, text, boolean) to authenticated;


-- ============================================================================
-- (h) A RLS DE pipeline_stages — O QUE FAZ A RPC ACIMA SER O CAMINHO UNICO
-- ============================================================================
-- Sem esta parte, `update_stage_ai_criteria` seria decoracao: a policy
-- "Owners admins manage tenant pipeline_stages" (FOR ALL) deixava o owner do
-- cliente gravar o criterio direto pela tela (`PipelineSettingsModal:110-111`
-- -> `api.ts:1566`), e o campo teria DOIS escritores com regras diferentes.
--
--   antes  SELECT  membro do tenant
--          ALL     owner/admin do tenant            <- e esta que caiu
--
--   agora  SELECT  membro do tenant                  (inalterado)
--          INSERT  so plataforma
--          DELETE  so plataforma
--          UPDATE  owner/admin do tenant OU plataforma, com as colunas
--                  sensiveis revertidas pelo trigger quando nao for plataforma
--
-- POR QUE UPDATE CONTINUA ABERTO AO CLIENTE, COM TRIGGER, EM VEZ DE FECHADO:
-- o cliente precisa renomear e recolorir etapa — isso e trabalho dele. Fechar o
-- UPDATE inteiro exigiria uma RPC nova so para renomear, que e caminho paralelo
-- ao `api.ts:1566` que ja existe e funciona. O trigger deixa o caminho velho no
-- lugar e tira dele so as cinco colunas que nao sao do cliente.
--
-- O PRECO, DECLARADO: reordenar etapa (arrastar coluna) para de funcionar para
-- o cliente, porque `position` esta na lista de colunas revertidas. Foi pedido
-- junto com o criterio.
-- ============================================================================

-- A policy que permitia tudo. Este DROP e o coracao do passo.
drop policy if exists "Owners admins manage tenant pipeline_stages" on public.pipeline_stages;

-- SELECT: o membro do tenant continua vendo tudo — criterio e ordem inclusive.
-- A decisao de produto e "ve, nao edita"; esconder na leitura seria outra
-- decisao, e nao foi essa.
--
-- O `or public.is_platform_admin()` NAO E CONVENIENCIA DE LEITURA, e sim o que
-- faz o UPDATE da plataforma funcionar. O Postgres precisa LOCALIZAR a linha
-- para atualiza-la, e para isso aplica a policy de SELECT: sem este OR, um admin
-- da Wolf que nao seja membro do cliente tem a policy de UPDATE satisfeita e
-- ainda assim afeta ZERO linhas, porque a linha nao existe para ele. Medido: o
-- INSERT passava e o UPDATE devolvia 0.
--
-- As RPCs deste arquivo nao dependiam disso (SECURITY DEFINER bypassa RLS), o
-- que e exatamente o que torna a falha facil de nao ver: a tela de plataforma
-- funcionaria e so o acesso direto quebraria.
drop policy if exists "Members read tenant pipeline_stages" on public.pipeline_stages;
create policy "Members read tenant pipeline_stages"
  on public.pipeline_stages
  for select
  to authenticated
  using (
    public.is_tenant_member(tenant_id)
    or public.is_platform_admin()
  );

-- CRIAR E APAGAR ETAPA SAO DA PLATAFORMA. `is_tenant_member` nao aparece aqui de
-- proposito: um admin da Wolf nao precisa ser membro do cliente para montar o
-- funil dele, e essa e a razao de o control plane existir.
drop policy if exists "Platform admins insert pipeline_stages" on public.pipeline_stages;
create policy "Platform admins insert pipeline_stages"
  on public.pipeline_stages
  for insert
  to authenticated
  with check (public.is_platform_admin());

drop policy if exists "Platform admins delete pipeline_stages" on public.pipeline_stages;
create policy "Platform admins delete pipeline_stages"
  on public.pipeline_stages
  for delete
  to authenticated
  using (public.is_platform_admin());

-- UPDATE: o dono do funil OU a plataforma. O `or public.is_platform_admin()` nao
-- e conveniencia — sem ele, um admin da Wolf que nao seja membro do tenant seria
-- barrado pela POLICY antes de o trigger ter chance de liberar as colunas.
drop policy if exists "Owners admins update tenant pipeline_stages" on public.pipeline_stages;
create policy "Owners admins update tenant pipeline_stages"
  on public.pipeline_stages
  for update
  to authenticated
  using (
    public.has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role])
    or public.is_platform_admin()
  )
  with check (
    public.has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role])
    or public.is_platform_admin()
  );


-- ----------------------------------------------------------------------------
-- O TRIGGER QUE REVERTE
--
-- REVERTE EM SILENCIO, e nao levanta excecao. Duas razoes:
--
--   1. `api.ts:1566` monta UM update com todos os campos que a tela mexeu —
--      title, color e criterio saem juntos. Excecao faria o cliente perder
--      TAMBEM o renome, que ele tem direito de fazer.
--   2. O `PipelineSettingsModal` ainda mostra o campo de criterio como editavel.
--      Ate a tela virar somente-leitura (passo separado), o cliente vai salvar e
--      ver o valor voltar ao anterior. Isso e feio e esta registrado — mas e
--      menos ruim que a tela quebrar com erro que ela nao sabe explicar.
--
-- A ORDEM DOS TRIGGERS IMPORTA e sai de graca: o Postgres dispara triggers BEFORE
-- em ordem alfabetica de nome, e `pipeline_stages_guard_client_update` vem antes
-- de `update_pipeline_stages_updated_at`. A reversao acontece antes do carimbo,
-- entao `updated_at` reflete a linha como ela de fato ficou.
-- ----------------------------------------------------------------------------
create or replace function public.pipeline_stages_guard_client_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- SERVICE_ROLE E CRON PASSAM DIRETO, e esta linha tem de vir ANTES de
  -- `is_platform_admin()`: `auth.uid()` e NULL sem usuario, entao a funcao
  -- devolveria false e todo UPDATE sem sessao seria tratado como de cliente —
  -- o orquestrador e o cron inclusive. Nenhuma Edge Function escreve estas
  -- cinco colunas hoje (conferido: das nove funcoes do banco que mencionam
  -- `pipeline_stages`, so `seed_tenant_defaults` escreve, e por INSERT, que este
  -- trigger nem ve). A guarda existe para o dia em que uma passe a escrever, e
  -- para nao depender de essa varredura continuar verdadeira.
  if auth.uid() is null then
    return new;
  end if;

  if public.is_platform_admin() then
    return new;
  end if;

  -- DAQUI PARA BAIXO E CLIENTE. As cinco colunas voltam ao valor anterior;
  -- `title`, `color` e `is_active` NAO estao na lista e continuam dele.
  new.ai_trigger_criteria := old.ai_trigger_criteria;  -- criterio da IA
  new.is_ai_managed       := old.is_ai_managed;        -- etapa gerenciada pela IA
  new.position            := old.position;             -- ordem do funil
  new.is_system           := old.is_system;            -- Ganho/Perdido
  new.tenant_id           := old.tenant_id;            -- dono da linha

  return new;
end;
$$;

comment on function public.pipeline_stages_guard_client_update() is
  'Reverte, em SILENCIO, as colunas que o cliente nao pode editar: ai_trigger_criteria, '
  'is_ai_managed, position, is_system, tenant_id. Libera auth.uid() IS NULL (service_role, '
  'cron, seed) ANTES de consultar is_platform_admin(), que devolveria false nesse caso e '
  'trataria o orquestrador como cliente. Silencio e nao excecao porque api.ts:1566 manda '
  'title/color/criterio no mesmo update, e falhar tiraria do cliente o renome tambem. '
  'title, color e is_active continuam editaveis pelo dono do funil.';

drop trigger if exists pipeline_stages_guard_client_update on public.pipeline_stages;
create trigger pipeline_stages_guard_client_update
  before update on public.pipeline_stages
  for each row
  execute function public.pipeline_stages_guard_client_update();

comment on column public.pipeline_stages.ai_trigger_criteria is
  'Quando a IA deve mover o deal PARA esta etapa. Lido por analyze-conversation:156-163, que '
  'so considera etapas com is_ai_managed=true, ai_trigger_criteria NOT NULL e is_active=true. '
  'ESCRITA SO POR update_stage_ai_criteria (plataforma): UPDATE de cliente e revertido pelo '
  'trigger pipeline_stages_guard_client_update.';
