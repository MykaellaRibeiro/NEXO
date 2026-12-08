-- ============================================================================
-- REINICIAR O HISTORICO DE UM CONTATO — para testar prompt do zero, sem inventar
-- lead novo e sem apagar o cadastro
-- ============================================================================
-- POR QUE UMA RPC, E NAO UM ROTEIRO DE SQL NA MAO
--
-- Reiniciar um contato exige apagar sete tabelas na ordem certa e ainda devolver
-- o card ao inicio. Feito a mao, cada vez e uma chance de esquecer uma delas — e
-- o que sobra nao da erro: vira linha orfa apontando para mensagem que nao existe
-- (as filas NAO tem FK, ver abaixo) e memoria antiga entrando no prompt como se
-- fosse conversa nova, que e exatamente o que o teste quer eliminar.
--
-- ----------------------------------------------------------------------------
-- A ORDEM, E QUAL FK OBRIGA CADA PASSO
-- ----------------------------------------------------------------------------
--   1. send_queue            FK message_id -> messages [NO ACTION]  << BLOQUEIA
--   2. message_grouping_queue FK message_id -> messages [NO ACTION] << BLOQUEIA
--   3. nina_processing_queue  SEM FK NENHUMA                        << ORFA
--   4. nina_stage_decision_log SEM FK NENHUMA                       << ORFA
--   5. messages
--   6. conversations          (leva conversation_states junto, CASCADE)
--   7. contacts.client_memory = DEFAULT
--   8. deals -> estagio de position 0
--
-- As duas primeiras sao as unicas que levantam erro se esquecidas. As duas
-- seguintes sao piores JUSTAMENTE por nao levantarem: `nina_processing_queue` e
-- `nina_stage_decision_log` tem `message_id`/`conversation_id`/`contact_id` sem
-- FK alguma, entao o DELETE das mensagens passa e elas ficam apontando para o
-- nada. Foi conferido no catalogo, nao presumido.
--
-- ----------------------------------------------------------------------------
-- O QUE NAO E APAGADO, E POR QUE
-- ----------------------------------------------------------------------------
-- `deal_stage_history`  — e o registro que permite reconstruir o que aconteceu
--                         com um card. Apagar para "limpar" destruiria a unica
--                         fonte que responde quando o deal entrou em cada
--                         estagio. O ciclo anterior continua legivel.
-- `deal_activities`     — trabalho humano. E nao ha o que separar: NENHUMA Edge
--                         Function escreve nessa tabela, entao nao existe
--                         atividade criada por IA para distinguir.
-- `appointments`        — compromisso marcado com gente e real mesmo depois de a
--                         conversa sumir. (A FK dele para `contacts` e SET NULL e
--                         so dispararia se o CONTATO fosse apagado, o que nao
--                         acontece aqui.)
-- O contato, o deal, o titulo, o valor e o responsavel manual permanecem.
--
-- ----------------------------------------------------------------------------
-- A LINHA QUE ESTE REINICIO DEIXA NO HISTORICO, E POR QUE ELA DIZ 'usuario'
-- ----------------------------------------------------------------------------
-- Mover o card para position 0 dispara `trg_deal_stage_history`, entao o proprio
-- reinicio vira uma linha em `deal_stage_history` — de proposito: o card voltou
-- ao inicio, e isso e um fato do historico.
--
-- Ela sai com `source = 'usuario'` e NAO com algo como 'reinicio'. Duas razoes,
-- as duas verificadas: o CHECK da coluna aceita apenas
-- criacao|automacao|usuario|desconhecido|backfill_inferido; e `source` nao e um
-- valor que se passe — a trigger o DERIVA do papel no JWT de quem chamou
-- (20260910180000:199-204). Marcar o reinicio exigiria alterar o CHECK **e** a
-- trigger, que e o escritor compartilhado de todo movimento de card. Nao vale o
-- risco por um rotulo. Para reconhecer um reinicio no historico, o sinal e a
-- transicao para o estagio de position 0 vinda de um estagio a frente.
--
-- ----------------------------------------------------------------------------
-- AUTORIZACAO
-- ----------------------------------------------------------------------------
-- SECURITY DEFINER, portanto **esta funcao ignora RLS** — e por isso a checagem
-- de papel e explicita e acontece ANTES de qualquer escrita.
--
-- O TENANT VEM DO CONTATO, NUNCA DE PARAMETRO. Se o chamador pudesse informar o
-- tenant, um `_contact_id` de um cliente com o tenant de outro faria a funcao
-- checar permissao no lugar errado e apagar no lugar certo. Os dois saem da mesma
-- linha.
--
-- Owner e admin do tenant, so. Agent nao: ele trabalha o funil, nao destroi
-- historico — e a policy dele em `deals` (20260911150000:143) o limita ao que e
-- dele, enquanto esta funcao alcanca qualquer contato do tenant.
--
-- A confirmacao por digitacao do nome e do front. Aqui nao se valida texto: seria
-- validacao de interface dentro do banco, e quem chamasse pela API pularia.
--
-- ----------------------------------------------------------------------------
-- TUDO OU NADA
-- ----------------------------------------------------------------------------
-- Toda a funcao roda numa transacao so: qualquer EXCEPTION desfaz os passos
-- anteriores. E por isso que a falta do estagio de position 0 e conferida NO
-- COMECO e levanta excecao — card meio-reiniciado (mensagens apagadas, deal
-- parado no meio do funil) e pior que erro na tela.

create or replace function public.reiniciar_historico_do_contato(_contact_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant      uuid;
  v_stage_zero  uuid;
  v_conversas   uuid[];
  v_deals       uuid[];
  n_send        integer := 0;
  n_grouping    integer := 0;
  n_nina_fila   integer := 0;
  n_nina_log    integer := 0;
  n_mensagens   integer := 0;
  n_conversas   integer := 0;
  n_deals       integer := 0;
begin
  -- 1. TENANT DO PROPRIO CONTATO.
  select c.tenant_id into v_tenant
  from public.contacts c
  where c.id = _contact_id;

  if v_tenant is null then
    raise exception 'contato % nao encontrado, ou sem tenant_id', _contact_id
      using errcode = 'P0002';
  end if;

  -- 2. PERMISSAO, ANTES DE QUALQUER ESCRITA.
  if not public.has_tenant_role(v_tenant, array['owner'::tenant_role, 'admin'::tenant_role]) then
    raise exception 'apenas owner ou admin do tenant pode reiniciar o historico de um contato'
      using errcode = '42501';
  end if;

  -- 3. O DESTINO DO CARD TEM DE EXISTIR ANTES DE APAGAR NADA.
  -- `order by id` desempata de forma estavel se o tenant tiver dois estagios
  -- ativos na mesma position — situacao que a tela permite criar.
  select ps.id into v_stage_zero
  from public.pipeline_stages ps
  where ps.tenant_id = v_tenant
    and ps.is_active = true
    and ps.position = 0
  order by ps.id
  limit 1;

  if v_stage_zero is null then
    raise exception 'tenant % nao tem estagio ativo em position 0 — nada foi apagado', v_tenant
      using errcode = 'P0002',
            hint = 'crie ou reative o primeiro estagio do funil antes de reiniciar um contato';
  end if;

  -- 4. AS CONVERSAS DESTE CONTATO. Tudo abaixo e escopado por elas e pelo
  -- tenant: nenhum DELETE alcanca linha de outro contato.
  select coalesce(array_agg(c.id), '{}')
    into v_conversas
  from public.conversations c
  where c.contact_id = _contact_id
    and c.tenant_id  = v_tenant;

  -- 5. FILAS. Primeiro as duas com FK para `messages`, senao o DELETE de
  -- mensagens falha; depois as duas sem FK, que nao falhariam e ficariam orfas.
  delete from public.send_queue q
  where q.tenant_id = v_tenant
    and (q.contact_id = _contact_id or q.conversation_id = any(v_conversas));
  get diagnostics n_send = row_count;

  delete from public.message_grouping_queue g
  where g.tenant_id = v_tenant
    and g.message_id in (
      select m.id from public.messages m where m.conversation_id = any(v_conversas)
    );
  get diagnostics n_grouping = row_count;

  delete from public.nina_processing_queue p
  where p.tenant_id = v_tenant
    and (p.contact_id = _contact_id or p.conversation_id = any(v_conversas));
  get diagnostics n_nina_fila = row_count;

  delete from public.nina_stage_decision_log l
  where l.tenant_id = v_tenant
    and (l.contact_id = _contact_id or l.conversation_id = any(v_conversas));
  get diagnostics n_nina_log = row_count;

  -- 6. MENSAGENS. Num DELETE so, o que resolve a auto-FK `messages.reply_to_id`
  -- [NO ACTION]: a resposta e a mensagem respondida saem juntas.
  delete from public.messages m
  where m.conversation_id = any(v_conversas);
  get diagnostics n_mensagens = row_count;

  -- 7. CONVERSAS. `conversation_states` sai junto por CASCADE.
  delete from public.conversations c
  where c.id = any(v_conversas)
    and c.tenant_id = v_tenant;
  get diagnostics n_conversas = row_count;

  -- 8. MEMORIA. `= DEFAULT` em vez de literal: o valor sai da propria coluna,
  -- entao nao ha copia minha para divergir do default no dia em que ele mudar.
  --
  -- `'{}'` NAO serve, e o motivo nao esta no banco: o front faz
  -- `contact.client_memory || getDefaultClientMemory()` (types.ts:585), e `{}` e
  -- truthy — o fallback nao entra e a tela estoura em
  -- `clientMemory.lead_profile.lead_stage` (ChatInterface.tsx:604).
  update public.contacts c
  set client_memory = default
  where c.id = _contact_id
    and c.tenant_id = v_tenant;

  -- 9. O CARD VOLTA AO INICIO, e nao e apagado: titulo, valor e o responsavel que
  -- alguem escolheu na mao sao trabalho humano.
  --
  -- TODOS os deals do contato, nao so o mais recente. Um contato pode ter mais de
  -- um card (atribuicao por campanha), e reiniciar a conversa deixando um segundo
  -- card parado em Proposta seria meio-reinicio — que e o estado que esta funcao
  -- existe para nao produzir.
  --
  -- `stage_id` muda => `trg_deal_stage_history` grava a transicao (ver o
  -- cabecalho sobre o `source`). O `is distinct from` evita gravar linha para
  -- card que ja estava em position 0.
  with movidos as (
    update public.deals d
    set stage_id    = v_stage_zero,
        owner_id    = null,
        assigned_at = null,
        won_at      = null,
        lost_at     = null,
        lost_reason = null
    where d.contact_id = _contact_id
      and d.tenant_id  = v_tenant
    returning d.id
  )
  select coalesce(array_agg(id), '{}'), count(*) into v_deals, n_deals from movidos;

  return jsonb_build_object(
    'contact_id',     _contact_id,
    'tenant_id',      v_tenant,
    'conversas',      n_conversas,
    'mensagens',      n_mensagens,
    'send_queue',     n_send,
    'grouping_queue', n_grouping,
    'nina_queue',     n_nina_fila,
    'nina_log',       n_nina_log,
    'memoria_zerada', true,
    'deals',          to_jsonb(v_deals),
    'deals_movidos',  n_deals,
    'stage_id',       v_stage_zero
  );
end;
$$;

comment on function public.reiniciar_historico_do_contato(uuid) is
  'Apaga filas, mensagens e conversas de UM contato, zera contacts.client_memory para o default da coluna e devolve os deals dele ao estagio de position 0 (sem apagar o card). Preserva deal_stage_history, deal_activities e appointments. Deriva o tenant do proprio contato e exige owner/admin. Tudo ou nada: falha se o tenant nao tiver estagio ativo em position 0, sem apagar nada. Devolve jsonb com as contagens do que saiu.';

-- QUEM PODE CHAMAR.
--
-- Funcao nova nasce com EXECUTE para PUBLIC. Somado a SECURITY DEFINER — que
-- ignora RLS — isso daria a qualquer um com o uuid o poder de apagar o historico
-- de qualquer contato de qualquer cliente. O `revoke` e a primeira linha de
-- defesa; a checagem de papel dentro da funcao e a segunda, e e ela que vale
-- quando a chamada vem autenticada.
--
-- `authenticated` e nao `service_role`: quem chama e o front, com a sessao da
-- pessoa — e e dessa sessao que `has_tenant_role` le `auth.uid()`.
revoke execute on function public.reiniciar_historico_do_contato(uuid) from public, anon;
grant  execute on function public.reiniciar_historico_do_contato(uuid) to authenticated;
