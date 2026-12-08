-- B2 — RLS POR PAPEL.
--
-- O QUE EXISTIA. Uma unica policy por tabela, `ALL` + PERMISSIVE, com
-- `USING is_tenant_member(tenant_id)`. `is_tenant_member` e um EXISTS em
-- `tenant_members` que NAO olha `role`: qualquer membro do tenant lia e escrevia
-- tudo do tenant. O isolamento entre CLIENTES estava certo; entre PESSOAS do
-- mesmo cliente nao existia.
--
-- O QUE PASSA A VALER:
--   owner/admin  — tudo do tenant, como antes.
--   agent        — so os registros dele em Pipeline, Atendimento, Contatos e
--                  Atividades. Nunca meta_*.
--   viewer       — Marketing/Relatorios em leitura. Nada de pipeline.
--
-- DEAL SEM RESPONSAVEL. `deals` NAO tem coluna de criador: `created_by` nao
-- existe e `user_id` nao serve — conferido no banco de construcao, os 12 deals do
-- tenant de teste tem o MESMO `user_id` (o owner) com dois `owner_id` distintos,
-- porque o trigger `auto_create_deal_on_contact` herda o `user_id` do contato.
-- Entao "quem criou ve" e inexequivel sem coluna nova, e a regra e a acordada:
-- agent enxerga deal com `owner_id` NULO do proprio tenant.
--
-- POR QUE HELPERS SECURITY DEFINER, e nao subselect direto na policy. A
-- expressao de dono precisa ler `team_members`, e `deals` precisa ser lida para
-- decidir o acesso a `contacts`. Escrito inline, o acesso de uma tabela passaria
-- a depender da POLICY de outra: no dia em que alguem restringir `team_members`,
-- o subselect volta vazio e `deals` vira "nega tudo" — sem erro, sem log, com o
-- agent achando que perdeu os leads. DEFINER corta essa dependencia: o helper le
-- a verdade do banco e a policy pergunta uma coisa so.
--
-- ESTES HELPERS BYPASSAM RLS (e o proposito deles). Por isso nenhum aceita o
-- tenant por conta propria: `_tenant_id` vem SEMPRE da linha sendo avaliada, e
-- todos filtram por ele. Um helper que ignorasse `_tenant_id` devolveria "e seu"
-- para linha de outro cliente.

-- ---------------------------------------------------------------------------
-- HELPERS
-- ---------------------------------------------------------------------------

-- Quais `team_members.id` sou EU neste tenant. E a ponte do B1: `owner_id`
-- aponta para `team_members`, mas quem loga e `tenant_members.user_id`, e
-- `team_members.user_id` liga os dois.
create or replace function public.my_team_member_ids(_tenant_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select tm.id
  from public.team_members tm
  where tm.tenant_id = _tenant_id
    and tm.user_id = auth.uid();
$$;

-- Um deal e visivel para o agent se e dele OU se nao tem dono nenhum.
create or replace function public.agent_sees_deal(_tenant_id uuid, _owner_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select _owner_id is null
      or _owner_id in (select public.my_team_member_ids(_tenant_id));
$$;

-- O mesmo, a partir do id do deal — para quem pendura em `deal_id`.
create or replace function public.agent_sees_deal_id(_tenant_id uuid, _deal_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.deals d
    where d.id = _deal_id
      and d.tenant_id = _tenant_id
      and public.agent_sees_deal(_tenant_id, d.owner_id)
  );
$$;

-- CONTATO NAO TEM DONO PROPRIO. Ele herda do deal: o contato e do agent se
-- existe deal dele que o agent enxerga. Um contato com dois deals de donos
-- diferentes aparece para os DOIS — e junto com ele as conversas e mensagens.
-- Nao ha hoje nenhum caso assim no banco, mas e caso previsto (um contato pode
-- ter mais de um deal desde a atribuicao por campanha), e e o vazamento que
-- sobra neste desenho. Fechar isso exigiria dono no proprio contato, que e outra
-- decisao.
create or replace function public.agent_sees_contact(_tenant_id uuid, _contact_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.deals d
    where d.contact_id = _contact_id
      and d.tenant_id = _tenant_id
      and public.agent_sees_deal(_tenant_id, d.owner_id)
  );
$$;

-- Conversa e mensagem herdam do contato. `messages` fica a TRES saltos do
-- `owner_id` (message -> conversation -> contact -> deal), e e por isso que ela
-- tem helper proprio em vez de repetir o caminho em cada policy.
create or replace function public.agent_sees_conversation(_tenant_id uuid, _conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.conversations c
    where c.id = _conversation_id
      and c.tenant_id = _tenant_id
      and public.agent_sees_contact(_tenant_id, c.contact_id)
  );
$$;

-- ---------------------------------------------------------------------------
-- DEALS
-- ---------------------------------------------------------------------------
-- As permissivas antigas saem em TODAS as tabelas abaixo. Elas eram `ALL`, entao
-- derrubar sem repor tiraria ESCRITA junto com leitura — por isso cada tabela
-- ganha cobertura de INSERT/UPDATE/DELETE explicita, e nao so SELECT.
drop policy if exists "Members manage tenant deals" on public.deals;

create policy "Owners admins manage tenant deals"
  on public.deals for all to authenticated
  using      (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]))
  with check (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

-- `ALL` com a MESMA expressao no USING e no WITH CHECK: o agent le o que e dele
-- e so consegue gravar linha que continue sendo dele (ou sem dono). Sem o WITH
-- CHECK ele poderia dar UPDATE passando o deal para outro agent e perde-lo de
-- vista — escrita que ele nao pode desfazer.
create policy "Agents manage own deals"
  on public.deals for all to authenticated
  using      (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
              and public.agent_sees_deal(tenant_id, owner_id))
  with check (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
              and public.agent_sees_deal(tenant_id, owner_id));

-- ---------------------------------------------------------------------------
-- CONTACTS
-- ---------------------------------------------------------------------------
drop policy if exists "Members manage tenant contacts" on public.contacts;

create policy "Owners admins manage tenant contacts"
  on public.contacts for all to authenticated
  using      (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]))
  with check (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

-- INSERT SEPARADO, e so com a checagem de papel. Contato nasce ANTES do deal: o
-- deal e criado pelo trigger `auto_create_deal_on_contact`, depois. Um WITH CHECK
-- de dono aqui avaliaria "existe deal deste contato que e meu" contra um contato
-- que ainda nao tem deal nenhum — sempre falso, e o agent nunca conseguiria
-- cadastrar ninguem.
create policy "Agents create tenant contacts"
  on public.contacts for insert to authenticated
  with check (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role]));

create policy "Agents read own contacts"
  on public.contacts for select to authenticated
  using (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
         and public.agent_sees_contact(tenant_id, id));

create policy "Agents update own contacts"
  on public.contacts for update to authenticated
  using      (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
              and public.agent_sees_contact(tenant_id, id))
  with check (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
              and public.agent_sees_contact(tenant_id, id));

create policy "Agents delete own contacts"
  on public.contacts for delete to authenticated
  using (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
         and public.agent_sees_contact(tenant_id, id));

-- ---------------------------------------------------------------------------
-- CONVERSATIONS
-- ---------------------------------------------------------------------------
drop policy if exists "Members manage tenant conversations" on public.conversations;

create policy "Owners admins manage tenant conversations"
  on public.conversations for all to authenticated
  using      (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]))
  with check (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

create policy "Agents manage own conversations"
  on public.conversations for all to authenticated
  using      (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
              and public.agent_sees_contact(tenant_id, contact_id))
  with check (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
              and public.agent_sees_contact(tenant_id, contact_id));

-- ---------------------------------------------------------------------------
-- MESSAGES
-- ---------------------------------------------------------------------------
drop policy if exists "Members manage tenant messages" on public.messages;

create policy "Owners admins manage tenant messages"
  on public.messages for all to authenticated
  using      (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]))
  with check (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

create policy "Agents manage own messages"
  on public.messages for all to authenticated
  using      (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
              and public.agent_sees_conversation(tenant_id, conversation_id))
  with check (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
              and public.agent_sees_conversation(tenant_id, conversation_id));

-- ---------------------------------------------------------------------------
-- SEND_QUEUE — leitura de mensagem por caminho lateral.
-- ---------------------------------------------------------------------------
-- `send_queue.content` guarda o TEXTO da mensagem. Sem policy por papel aqui,
-- trancar `messages` nao adianta nada: o agent leria a conversa inteira do tenant
-- por esta tabela. O agent tambem PRECISA inserir aqui — e o que a tela de
-- Atendimento faz ao responder (api.ts:1866) — entao INSERT entra, limitado as
-- conversas que ele ja enxerga.
drop policy if exists "Members manage tenant send_queue" on public.send_queue;

create policy "Owners admins manage tenant send_queue"
  on public.send_queue for all to authenticated
  using      (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]))
  with check (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

create policy "Agents manage own send_queue"
  on public.send_queue for all to authenticated
  using      (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
              and public.agent_sees_conversation(tenant_id, conversation_id))
  with check (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
              and public.agent_sees_conversation(tenant_id, conversation_id));

-- ---------------------------------------------------------------------------
-- APPOINTMENTS — herda do contato (nao tem deal_id).
-- ---------------------------------------------------------------------------
drop policy if exists "Members manage tenant appointments" on public.appointments;

create policy "Owners admins manage tenant appointments"
  on public.appointments for all to authenticated
  using      (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]))
  with check (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

create policy "Agents manage own appointments"
  on public.appointments for all to authenticated
  using      (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
              and public.agent_sees_contact(tenant_id, contact_id))
  with check (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
              and public.agent_sees_contact(tenant_id, contact_id));

-- ---------------------------------------------------------------------------
-- DEAL_ACTIVITIES — o unico que pendura direto no deal.
-- ---------------------------------------------------------------------------
drop policy if exists "Members manage tenant deal_activities" on public.deal_activities;

create policy "Owners admins manage tenant deal_activities"
  on public.deal_activities for all to authenticated
  using      (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]))
  with check (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

create policy "Agents manage own deal_activities"
  on public.deal_activities for all to authenticated
  using      (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
              and public.agent_sees_deal_id(tenant_id, deal_id))
  with check (has_tenant_role(tenant_id, ARRAY['agent'::tenant_role])
              and public.agent_sees_deal_id(tenant_id, deal_id));

-- ---------------------------------------------------------------------------
-- META_* — Marketing/Relatorios. owner, admin e viewer leem; agent NAO.
-- ---------------------------------------------------------------------------
-- Continuam SELECT-only: quem escreve nelas e a `meta-ads-sync`, com service_role,
-- que nao passa por RLS. Trocar `is_tenant_member` por `has_tenant_role` e a
-- unica mudanca — e o `viewer` entra aqui porque e exatamente o que ele ve.
drop policy if exists "Members read tenant meta_ads" on public.meta_ads;
create policy "Owners admins viewers read tenant meta_ads"
  on public.meta_ads for select to authenticated
  using (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role, 'viewer'::tenant_role]));

drop policy if exists "Members read tenant meta_campaigns" on public.meta_campaigns;
create policy "Owners admins viewers read tenant meta_campaigns"
  on public.meta_campaigns for select to authenticated
  using (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role, 'viewer'::tenant_role]));

drop policy if exists "Members read tenant meta_campaign_window_insights" on public.meta_campaign_window_insights;
create policy "Owners admins viewers read tenant meta_campaign_window_insights"
  on public.meta_campaign_window_insights for select to authenticated
  using (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role, 'viewer'::tenant_role]));

-- ---------------------------------------------------------------------------
-- claim_meta_ad_account — NADA A FAZER, e o motivo importa.
-- ---------------------------------------------------------------------------
-- Ela e SECURITY DEFINER com EXECUTE para `authenticated`, o que parece um furo:
-- qualquer agent poderia chama-la e ela nao passa por RLS. Mas a tranca de papel
-- JA EXISTE dentro dela — confere `has_tenant_role(_tenant_id, {owner,admin})`
-- com o `auth.uid()` lido do JWT e levanta `forbidden` (PT403) antes de escrever
-- qualquer coisa. O agent ja esta barrado hoje.
--
-- POR QUE NAO MEXER. `revoke from authenticated` + `grant to service_role` seria
-- errado de duas formas: ela e chamada pelo NAVEGADOR com o JWT do usuario
-- (api.ts:2120), entao o revoke derrubaria tambem o admin e quebraria a tela de
-- Marketing; e "grant para admin/owner" nao existe no Postgres — `authenticated`
-- e role do banco, owner/admin/agent sao papeis nossos em `tenant_members`.
-- A conferencia por papel so pode morar no corpo, e e onde ela ja mora.
--
-- Reescrever esta funcao para "adicionar" a guarda teria apagado o que ela faz
-- de verdade: validacao do formato `act_<numero>`, o travamento por
-- `meta_ad_account_id IS NULL`, os erros nomeados `ad_account_already_set` e
-- `tenant_settings_not_found`, o INSERT em `tenant_ad_accounts` e o proprio tipo
-- de retorno. Fica como esta.
