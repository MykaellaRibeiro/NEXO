-- ============================================================================
-- B3.1 + B3.2 — stage_entered_at em deals e a RPC move_deal_stage.
--
-- O QUE ESTE ARQUIVO NAO FAZ, E POR QUE:
--
--   1. NAO cria `deal_stage_history`. Ela ja existe, com 201 linhas, RLS ligada,
--      policy de SELECT por membro do tenant, nenhuma policy de UPDATE ou DELETE
--      (imutavel) e indice (tenant_id, deal_id, entered_at desc). O esquema real
--      e (id, deal_id, tenant_id, from_stage_id, to_stage_id, entered_at, source)
--      — `entered_at`, nao `created_at`, e `source`, nao `actor_type`.
--
--   2. A RPC NAO insere em `deal_stage_history`. Quem grava e o trigger
--      `trg_deal_stage_history` (AFTER INSERT OR UPDATE OF stage_id ON deals),
--      que ja roda para QUALQUER escritor. Um insert aqui dentro faria cada
--      movimento gerar DUAS linhas de historico.
--
--   3. NAO mexe no trigger nem na imutabilidade da tabela. Por isso `actor_id`
--      fica de fora: o historico continua sabendo que "um usuario" moveu o card,
--      nao QUAL pessoa. Divida registrada em docs/NEXO-2.0-PASSO-A-PASSO.md.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- (a) deals.stage_entered_at — quando este deal entrou na etapa em que esta.
--
-- A coluna nasce SEM default de proposito. `ADD COLUMN ... DEFAULT now()`
-- preencheria as 69 linhas existentes com o instante da migration, apagando a
-- data real antes de o backfill ter chance de escreve-la. O default entra depois
-- do backfill, para valer so dos proximos INSERTs.
-- ----------------------------------------------------------------------------
alter table public.deals
  add column if not exists stage_entered_at timestamptz,
  add column if not exists stage_entered_at_estimated boolean not null default false;


-- BACKFILL 1 — O DADO EXATO, DE QUEM O TEM.
--
-- `deal_stage_history` ja registra cada entrada em etapa desde que o trigger
-- existe, entao o `max(entered_at)` do deal E a data real de entrada na etapa
-- atual. Usar `updated_at` aqui jogaria fora esse dado e marcaria como
-- "estimado" algo que o banco sabe com precisao — os 69 deals do banco de
-- construcao tem historico, entao nenhum deveria sair estimado.
update public.deals d
   set stage_entered_at = h.ultima_entrada,
       stage_entered_at_estimated = false
  from (
    select deal_id, max(entered_at) as ultima_entrada
      from public.deal_stage_history
     group by deal_id
  ) h
 where h.deal_id = d.id
   and d.stage_entered_at is null;


-- BACKFILL 2 — O PALPITE, SO PARA QUEM NAO TEM HISTORICO.
--
-- Deal anterior ao trigger, ou criado por caminho que nao disparou. `updated_at`
-- e o melhor limite superior disponivel e `created_at` o piso; os dois existem
-- como NOT NULL. `estimated = true` e o que separa isto do backfill acima: quem
-- for ler "ha quanto tempo parado nesta etapa" precisa saber que este numero e
-- inferido, e nao medido.
update public.deals
   set stage_entered_at = coalesce(updated_at, created_at),
       stage_entered_at_estimated = true
 where stage_entered_at is null;


-- A COLUNA PASSA A SER OBRIGATORIA. Depois do backfill, nao antes: o SET NOT
-- NULL falharia com qualquer linha ainda nula, e falhar aqui e melhor que passar
-- — significaria que um dos dois backfills nao cobriu alguem.
--
-- O default vale para os deals NOVOS: nascer na etapa inicial e entrar nela
-- agora sao a mesma coisa, e sem o default todo INSERT teria que lembrar da
-- coluna (o trigger de historico, o lead-capture, o front).
alter table public.deals
  alter column stage_entered_at set default now();

alter table public.deals
  alter column stage_entered_at set not null;

comment on column public.deals.stage_entered_at is
  'Quando o deal entrou na etapa em que esta. Escrito por move_deal_stage e pelo default no INSERT.';

comment on column public.deals.stage_entered_at_estimated is
  'true quando stage_entered_at foi inferido de updated_at/created_at no backfill por falta de linha em deal_stage_history. false quando a data e medida.';


-- ----------------------------------------------------------------------------
-- (c) move_deal_stage — o unico caminho para mover o card.
--
-- Hoje o front faz UPDATE direto em deals (src/services/api.ts:1772), protegido
-- so pela RLS. Esta RPC existe para que a regra "o estagio tem que ser do mesmo
-- tenant do deal" viva no banco: a RLS de `deals` autoriza escrever no deal do
-- meu tenant, mas NAO diz nada sobre o `stage_id` que eu mando junto — um id de
-- pipeline de outro cliente passaria pela policy e deixaria o card invisivel no
-- Kanban do dono.
--
-- SECURITY DEFINER: ESTA FUNCAO BYPASSA A RLS de `deals` e `pipeline_stages`. O
-- isolamento aqui sao as tres checagens abaixo mais o `where tenant_id` do
-- UPDATE, nao a policy. Nenhuma delas e opcional.
--
-- FALHA FECHADA: toda checagem levanta excecao ANTES de qualquer escrita. Nao ha
-- caminho que atualize o deal com uma das condicoes em duvida.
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

  -- 1. DE QUEM E O DEAL. Deal inexistente e deal sem tenant caem no mesmo ramo, e
  -- de proposito: a resposta e a mesma de "nao e seu", para nao transformar a
  -- mensagem de erro num jeito de descobrir quais ids existem.
  select d.tenant_id
    into v_tenant_id
    from public.deals d
   where d.id = p_deal_id;

  if v_tenant_id is null then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  -- 2. QUEM CHAMA E MEMBRO DESSE TENANT. Reusa `is_tenant_member`, a mesma
  -- funcao das policies — nao existe segunda regra de pertencimento neste banco.
  -- O segundo argumento tem default `auth.uid()`.
  if not public.is_tenant_member(v_tenant_id) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  -- 3. O ESTAGIO E DO MESMO TENANT DO DEAL. Errcode diferente do de autorizacao
  -- porque o front precisa distinguir "voce nao pode" de "esse estagio nao e
  -- deste funil" — os dois pedem mensagens diferentes na tela.
  if not exists (
    select 1
      from public.pipeline_stages ps
     where ps.id = p_stage_id
       and ps.tenant_id = v_tenant_id
  ) then
    raise exception 'stage_de_outro_tenant' using errcode = '22023';
  end if;

  -- 4. A ESCRITA. `stage_entered_at` so avanca quando a etapa MUDA de verdade:
  -- arrastar o card de volta para a coluna onde ele ja esta nao e entrada nova, e
  -- zerar o relogio ali faria o "parado ha N dias" mentir. E a mesma regra que o
  -- trigger de historico ja aplica (`NEW.stage_id IS NOT DISTINCT FROM OLD`),
  -- entao as duas leituras do mesmo movimento nunca divergem.
  --
  -- `updated_at` nao entra: o trigger `update_deals_updated_at` cuida dele.
  update public.deals d
     set stage_id = p_stage_id,
         stage_entered_at = case
           when d.stage_id is distinct from p_stage_id then now()
           else d.stage_entered_at
         end,
         stage_entered_at_estimated = case
           when d.stage_id is distinct from p_stage_id then false
           else d.stage_entered_at_estimated
         end
   where d.id = p_deal_id
     and d.tenant_id = v_tenant_id
  returning d.stage_entered_at into v_stage_entered_at;

  if not found then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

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
  'checagens internas mais o where tenant_id do UPDATE. Nao grava deal_stage_history — quem '
  'grava e o trigger trg_deal_stage_history, e um insert aqui duplicaria a linha. '
  'Erros: 42501 insufficient_privilege (nao membro, ou deal inexistente), '
  '22023 stage_de_outro_tenant, 22004 argumento nulo.';

-- Execucao so para quem tem sessao. O Postgres concede EXECUTE a PUBLIC por
-- padrao, e PUBLIC inclui `anon` — o papel da chave publica do navegador antes
-- do login.
revoke all on function public.move_deal_stage(uuid, uuid) from public;
grant execute on function public.move_deal_stage(uuid, uuid) to authenticated;
