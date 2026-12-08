-- ============================================================================
-- b3-fix — duas correcoes da revisao dos passos B1-B3.
--
--   (1) BLOCKER: `deals.stage_entered_at` so avancava dentro de `move_deal_stage`,
--       mas `stage_id` tem CINCO escritores. O relogio passa para o trigger.
--   (2) SECURITY: `notes` podia apontar para contato/conversa/deal de OUTRO
--       tenant. A integridade passa a ser do banco, por FK composta.
--
-- Nada aqui toca `supabase/functions/` nem `src/`.
-- ============================================================================


-- ============================================================================
-- (1) O RELOGIO DA ETAPA PASSA A SER DO TRIGGER
-- ============================================================================
-- OS CINCO ESCRITORES DE `deals.stage_id`. Tres deles nunca escreveram
-- `stage_entered_at`, e por isso o drawer e o `avg_days_in_stage` mostravam o
-- tempo da etapa ANTERIOR:
--
--   move_deal_stage                    RPC     escrevia a coluna
--   reiniciar_historico_do_contato     RPC     NAO escrevia  <- nao estava na revisao
--   nina-orchestrator (handoff)        service_role, NAO escrevia
--   analyze-conversation               service_role, NAO escrevia
--   followup-sweeper                   service_role, NAO escrevia
--
-- Escritor-a-escritor nao resolve: tres sao Edge Functions, e escritor novo
-- voltaria a esquecer. O trigger ja roda para todos os cinco, ja ignora
-- movimento para a MESMA etapa (`IS NOT DISTINCT FROM`) e ja e a fonte de
-- `deal_stage_history` — o relogio e a linha de historico passam a nascer do
-- MESMO `if`, entao nao ha como discordarem. Era essa a divergencia.
--
-- ----------------------------------------------------------------------------
-- POR QUE ISTO NAO ENTRA EM RECURSAO
-- ----------------------------------------------------------------------------
-- O trigger e `AFTER INSERT OR UPDATE **OF stage_id**`, e `UPDATE OF <coluna>`
-- so dispara quando a coluna esta no SET da statement — nao quando o valor dela
-- por acaso muda. O UPDATE de volta que este trigger faz menciona SO
-- `stage_entered_at` e `stage_entered_at_estimated`, entao ele NAO satisfaz o
-- `OF stage_id` e NAO redispara o trigger. Nao ha loop para cortar, e por isso
-- nao ha flag de guarda nem `pg_trigger_depth()` aqui: guarda que nao protege de
-- nada e so uma peca a mais para alguem interpretar errado depois.
--
-- A unica coisa que o UPDATE de volta dispara e `update_deals_updated_at`
-- (BEFORE UPDATE, todas as colunas), que escreve `updated_at`. Ou seja: um
-- movimento de etapa agora bumpa `updated_at` duas vezes em vez de uma, com o
-- mesmo valor (`now()` e constante na transacao). Consequencia declarada, sem
-- efeito em leitura nenhuma.
--
-- ----------------------------------------------------------------------------
-- SO NO UPDATE
-- ----------------------------------------------------------------------------
-- No INSERT a coluna ja nasce certa pelo `default now()`, e `now()` e o
-- timestamp da TRANSACAO — o mesmo valor que o `entered_at` da linha de
-- historico. Escrever de novo no INSERT nao mudaria o valor e apagaria um
-- `stage_entered_at` que o inserter tenha passado de proposito (um import, por
-- exemplo). O INSERT continua sendo do default.
-- ============================================================================

create or replace function public.registrar_entrada_em_estagio()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_claims text;
  v_role   text;
  v_source text;
begin
  -- ORFA NAO ENTRA. Excecao, e nao um `RETURN NULL` silencioso: linha de deal
  -- sem tenant e o bug, e engolir aqui deixaria o bug vivo e o historico
  -- incompleto ao mesmo tempo.
  if NEW.tenant_id is null then
    raise exception
      'deal % sem tenant_id: historico de estagio nao pode nascer sem dono', NEW.id
      using errcode = '23502',
            hint = 'deals.tenant_id e NULLABLE por heranca do modelo antigo; preencha no INSERT ou garanta auth.uid() para o trg_set_tenant_id resolver';
  end if;

  -- `UPDATE OF stage_id` dispara quando a coluna esta na STATEMENT, mesmo que o
  -- valor seja o mesmo — e `moveDealStage` sempre a inclui. Arrastar o card de
  -- volta para a coluna onde ele ja estava nao e transicao: nao grava historico
  -- E NAO MEXE NO RELOGIO. As duas coisas saem deste mesmo `if`, que e o ponto
  -- de ter juntado as duas escritas aqui.
  if TG_OP = 'UPDATE' and NEW.stage_id is not distinct from OLD.stage_id then
    return null;
  end if;

  -- PAPEL DO CHAMADOR — o mais fino que da sem tocar os escritores.
  --
  -- Le `request.jwt.claims`, o GUC que o PostgREST define por requisicao, e NAO
  -- `current_user`: dentro de uma funcao SECURITY DEFINER `current_user` e o
  -- DONO da funcao, nao quem chamou. `current_setting('role')` fica como segundo
  -- sinal. Sem nenhum dos dois, `desconhecido`.
  v_claims := nullif(current_setting('request.jwt.claims', true), '');
  if v_claims is not null then
    begin
      v_role := v_claims::jsonb ->> 'role';
    exception when others then
      v_role := null;
    end;
  end if;

  if v_role is null then
    v_role := nullif(current_setting('role', true), '');
    if v_role = 'none' then
      v_role := null;
    end if;
  end if;

  v_source := case
    when TG_OP = 'INSERT'          then 'criacao'
    when v_role = 'service_role'   then 'automacao'
    when v_role = 'authenticated'  then 'usuario'
    else 'desconhecido'
  end;

  insert into public.deal_stage_history
    (deal_id, tenant_id, from_stage_id, to_stage_id, entered_at, source)
  values
    (NEW.id,
     NEW.tenant_id,
     case when TG_OP = 'UPDATE' then OLD.stage_id else null end,
     NEW.stage_id,
     now(),
     v_source);

  -- O RELOGIO. Mesmo `now()` da linha de historico acima — `now()` e o timestamp
  -- da transacao, entao `deals.stage_entered_at` e o `max(entered_at)` do deal
  -- sao o MESMO instante por construcao, e nao por coincidencia de dois relogios.
  --
  -- `stage_entered_at_estimated` volta a false: esta data e medida, e nao mais o
  -- palpite que o backfill de 22/09 deixou para os deals sem historico.
  --
  -- Nao dispara este trigger de novo: ver o cabecalho ("UPDATE OF stage_id").
  if TG_OP = 'UPDATE' then
    update public.deals d
       set stage_entered_at = now(),
           stage_entered_at_estimated = false
     where d.id = NEW.id;
  end if;

  return null;  -- AFTER trigger: o retorno e ignorado.
end;
$$;

comment on function public.registrar_entrada_em_estagio() is
  'Grava uma linha em deal_stage_history E avanca deals.stage_entered_at a cada entrada de '
  'deal em estagio. FONTE UNICA do relogio da etapa: os cinco escritores de stage_id '
  '(move_deal_stage, reiniciar_historico_do_contato, nina-orchestrator, analyze-conversation, '
  'followup-sweeper) passam por aqui, e nenhum deles escreve a coluna. Movimento para a MESMA '
  'etapa nao grava historico nem mexe no relogio — um unico if decide os dois. '
  'O UPDATE de volta em deals nao recursa: o trigger e AFTER UPDATE **OF stage_id** e o UPDATE '
  'de volta so menciona stage_entered_at. AFTER, e nao BEFORE: so registra o que foi gravado. '
  'FOR EACH ROW porque o UPDATE em conjunto de api.ts move N deals numa statement. '
  'Levanta 23502 quando o deal nao tem tenant_id.';

comment on column public.deals.stage_entered_at is
  'Quando o deal entrou na etapa em que esta. Escrito pelo trigger trg_deal_stage_history '
  '(o mesmo now() da linha de deal_stage_history) e, no INSERT, pelo default now(). '
  'NENHUM escritor de stage_id escreve esta coluna — se algum voltar a escrever, passa a '
  'haver duas verdades.';


-- ----------------------------------------------------------------------------
-- move_deal_stage PARA DE ESCREVER O RELOGIO
--
-- Unica mudanca em relacao a versao de 20260922210000: o UPDATE nao menciona
-- mais `stage_entered_at` nem `stage_entered_at_estimated`, e o valor devolvido
-- passa a ser LIDO depois da escrita.
--
-- POR QUE UM SELECT EM VEZ DE `returning`: `returning` entrega a linha como ela
-- ficou ao fim do UPDATE, e os triggers AFTER ROW rodam DEPOIS disso — o
-- `returning` devolveria o `stage_entered_at` ANTIGO. O select seguinte ja ve o
-- que o trigger escreveu, porque triggers AFTER ROW nao-diferidos disparam no
-- fim da statement, antes da proxima.
--
-- As tres checagens de isolamento nao mudaram.
-- ----------------------------------------------------------------------------
create or replace function public.move_deal_stage(p_deal_id uuid, p_stage_id uuid)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant_id        uuid;
  v_stage_entered_at timestamptz;
begin
  if p_deal_id is null or p_stage_id is null then
    raise exception 'move_deal_stage: p_deal_id e p_stage_id sao obrigatorios'
      using errcode = '22004';
  end if;

  -- 1. DE QUEM E O DEAL. Deal inexistente e deal sem tenant caem no mesmo ramo,
  -- de proposito: a resposta e a mesma de "nao e seu", para a mensagem de erro
  -- nao virar um jeito de descobrir quais ids existem.
  select d.tenant_id
    into v_tenant_id
    from public.deals d
   where d.id = p_deal_id;

  if v_tenant_id is null then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  -- 2. QUEM CHAMA E MEMBRO DESSE TENANT.
  if not public.is_tenant_member(v_tenant_id) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  -- 3. O ESTAGIO E DO MESMO TENANT DO DEAL.
  if not exists (
    select 1
      from public.pipeline_stages ps
     where ps.id = p_stage_id
       and ps.tenant_id = v_tenant_id
  ) then
    raise exception 'stage_de_outro_tenant' using errcode = '22023';
  end if;

  -- 4. A ESCRITA. So `stage_id`: o relogio e do trigger, e escrever aqui de novo
  -- recriaria o segundo escritor que esta migration existe para apagar. Quando a
  -- etapa nao muda, o trigger nao mexe no relogio — mesma regra de antes, agora
  -- em um lugar so.
  --
  -- `updated_at` nao entra: o trigger `update_deals_updated_at` cuida dele.
  update public.deals d
     set stage_id = p_stage_id
   where d.id = p_deal_id
     and d.tenant_id = v_tenant_id;

  if not found then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  select d.stage_entered_at
    into v_stage_entered_at
    from public.deals d
   where d.id = p_deal_id;

  return json_build_object(
    'tenant_id',        v_tenant_id,
    'deal_id',          p_deal_id,
    'stage_id',         p_stage_id,
    'stage_entered_at', v_stage_entered_at
  );
end;
$$;

comment on function public.move_deal_stage(uuid, uuid) is
  'Move um deal de etapa validando no banco que o chamador e membro do tenant do deal e que '
  'o estagio pertence ao MESMO tenant. SECURITY DEFINER: bypassa RLS; o isolamento sao as '
  'checagens internas mais o where tenant_id do UPDATE. NAO escreve deal_stage_history NEM '
  'deals.stage_entered_at — quem grava os dois e o trigger trg_deal_stage_history, e escrever '
  'aqui duplicaria a linha e criaria um segundo relogio. O stage_entered_at devolvido e LIDO '
  'depois do UPDATE, porque returning entrega a linha antes dos triggers AFTER. '
  'Erros: 42501 insufficient_privilege (nao membro, ou deal inexistente), '
  '22023 stage_de_outro_tenant, 22004 argumento nulo.';

revoke all on function public.move_deal_stage(uuid, uuid) from public;
grant execute on function public.move_deal_stage(uuid, uuid) to authenticated;


-- ============================================================================
-- (2) A NOTA NAO PODE APONTAR PARA FORA DO PROPRIO TENANT
-- ============================================================================
-- O FURO: `notes.tenant_id` e `notes.contact_id` tinham FKs INDEPENDENTES, e a
-- policy de INSERT so checa `is_tenant_member(tenant_id)`. Um membro de A
-- gravava `tenant_id = A` com `contact_id` de B: as duas FKs passavam (cada id
-- existe, so que em tabelas diferentes) e a policy passava (ele e mesmo membro
-- de A). `conversation_id` e `deal_id` eram piores: sem FK nenhuma.
--
-- A FK COMPOSTA FECHA ISSO NO BANCO, e nao na tela: o par (contact_id,
-- tenant_id) tem de existir JUNTO em `contacts`. Vale inclusive para escrita por
-- `service_role`, que bypassa RLS e portanto nunca foi coberta pela policy — e
-- justamente ali que o vazamento entre clientes acontece.
--
-- ----------------------------------------------------------------------------
-- `tenant_id` NULLABLE NAS TRES TABELAS DE DESTINO
-- ----------------------------------------------------------------------------
-- `contacts.tenant_id`, `conversations.tenant_id` e `deals.tenant_id` sao
-- NULLABLE por heranca do modelo antigo (hoje: 0 linhas nulas em 71, 67 e 69).
-- Isso NAO impede nada aqui — UNIQUE aceita nulo, e como `notes.tenant_id` e NOT
-- NULL, uma linha de destino sem dono simplesmente nao pode ser referenciada.
-- `SET NOT NULL` nas tres corrigiria a causa, mas faria INSERT por service_role
-- sem `auth.uid()` passar a falhar: adiado, registrado em
-- docs/NEXO-2.0-PASSO-A-PASSO.md na lista "fora do escopo".
--
-- ----------------------------------------------------------------------------
-- AS TRES ACOES DE DELETE, QUE NAO SAO A MESMA
-- ----------------------------------------------------------------------------
--   contact_id       CASCADE                      nota sem contato nao e nota.
--                    (era o que a FK simples ja fazia — nao muda)
--   conversation_id  SET NULL (conversation_id)   so o ponteiro.
--   deal_id          SET NULL (deal_id)
--
-- O `SET NULL` com LISTA DE COLUNAS (PG 15+, e o banco e 17.6) e o que torna
-- isto possivel: o `SET NULL` sem lista anularia TAMBEM `tenant_id`, que e NOT
-- NULL — todo DELETE de conversa ou de deal falharia. Com a lista, o
-- `tenant_id` fica, a nota sobrevive e so o ponteiro morto some.
--
-- Isso PRESERVA a decisao original ("a nota sobrevive ao deal que a originou",
-- 20260923010000:31-34): com FK composta, `RESTRICT` impediria apagar o deal e
-- `CASCADE` levaria a nota junto. `SET NULL` mantem a nota E fecha o furo.
-- ============================================================================

-- Os alvos das FKs compostas. Nao ha colisao: os uniques existentes sao
-- contacts_pkey(id), contacts_tenant_phone_number_unique(tenant_id, phone_number),
-- conversations_pkey(id), deals_pkey(id) e
-- deals_tenant_external_lead_id_uniq(tenant_id, external_lead_id) parcial.
-- Nenhum deles e (id, tenant_id).
--
-- REDUNDANTE COM A PK, e de proposito: `id` ja e unico sozinho, entao este
-- unique nao restringe NADA que a PK ja nao restrinja. Ele existe porque uma FK
-- exige que as colunas referenciadas tenham um unique — e o preco e um indice a
-- mais por tabela, em troca do par (id, tenant_id) deixar de poder mentir.
--
-- AS FKs DE `notes` SAEM ANTES DOS UNIQUES. Numa segunda execucao desta
-- migration, o `drop constraint if exists` do unique falharia com a FK viva
-- pendurada nele; derrubar as FKs primeiro e o que torna o arquivo repetivel sem
-- `CASCADE`, que derrubaria coisa que eu nao listei.
alter table public.notes drop constraint if exists notes_contact_id_fkey;
alter table public.notes drop constraint if exists notes_contact_tenant_fkey;
alter table public.notes drop constraint if exists notes_conversation_tenant_fkey;
alter table public.notes drop constraint if exists notes_deal_tenant_fkey;

alter table public.contacts      drop constraint if exists contacts_id_tenant_uniq;
alter table public.contacts      add  constraint contacts_id_tenant_uniq      unique (id, tenant_id);

alter table public.conversations drop constraint if exists conversations_id_tenant_uniq;
alter table public.conversations add  constraint conversations_id_tenant_uniq unique (id, tenant_id);

alter table public.deals         drop constraint if exists deals_id_tenant_uniq;
alter table public.deals         add  constraint deals_id_tenant_uniq         unique (id, tenant_id);

-- A FK simples de contato (`notes_contact_id_fkey`, derrubada acima) NAO volta:
-- a composta checa tudo o que ela checava e mais o tenant, e deixar as duas
-- dobraria o custo do DELETE de contato sem fechar furo nenhum.
alter table public.notes add  constraint notes_contact_tenant_fkey
  foreign key (contact_id, tenant_id)
  references public.contacts (id, tenant_id)
  on delete cascade;

alter table public.notes add  constraint notes_conversation_tenant_fkey
  foreign key (conversation_id, tenant_id)
  references public.conversations (id, tenant_id)
  on delete set null (conversation_id);

alter table public.notes add  constraint notes_deal_tenant_fkey
  foreign key (deal_id, tenant_id)
  references public.deals (id, tenant_id)
  on delete set null (deal_id);

-- Os indices que as DUAS FKs novas precisam do lado referenciante. Sem eles,
-- todo DELETE de conversa ou de deal varre `notes` inteira para achar quem
-- apontava — com a tabela vazia hoje nao doi, e com a tabela cheia doi em cima
-- do `reiniciar_historico_do_contato`, que apaga N conversas de uma vez.
--
-- PARCIAIS porque a coluna e opcional: nota de contato sem conversa nem deal
-- fica fora do indice em vez de virar entrada nula. O de `contact_id` ja existe
-- dentro de notes_tenant_contact_created_idx (tenant_id, contact_id, ...).
create index if not exists notes_conversation_tenant_idx
  on public.notes (conversation_id, tenant_id)
  where conversation_id is not null;

create index if not exists notes_deal_tenant_idx
  on public.notes (deal_id, tenant_id)
  where deal_id is not null;

comment on table public.notes is
  'Nota do vendedor sobre um lead. Imutavel: sem policy de UPDATE ou DELETE. '
  'author_id guarda auth.uid() (auth.users), NAO team_members.id — diverge de '
  'conversations.assigned_user_id de proposito. '
  'CONTACT_ID, CONVERSATION_ID E DEAL_ID SAO FKs COMPOSTAS COM tenant_id: o destino tem de '
  'ser do MESMO tenant da nota, checado pelo banco e nao pela policy — a policy so sabia '
  'se o autor era membro do tenant que ele mesmo informou, e service_role bypassa policy. '
  'Contato apagado leva a nota junto (CASCADE); conversa ou deal apagados anulam SO o '
  'ponteiro (SET NULL na coluna), porque a nota sobrevive ao deal que a originou.';
