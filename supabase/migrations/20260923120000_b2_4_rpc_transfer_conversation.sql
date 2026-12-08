-- ============================================================================
-- B2.4 — RPC transfer_conversation: troca de responsável atômica e registrada.
--
-- O QUE SUBSTITUI: `api.assignConversation` (src/services/api.ts:2408-2426) faz
-- DOIS round-trips sem transação — grava `conversations.assigned_user_id`, depois
-- `deals.owner_id`. Se o segundo falha, a conversa fica com o novo responsável e
-- o card com o antigo, e ninguém descobre até doer. Uma função plpgsql roda
-- dentro da transação do chamador: ou os três efeitos acontecem, ou nenhum.
--
-- O FURO QUE ISTO FECHA: hoje nada verifica o VALOR gravado. A RLS de
-- `conversations` e `deals` filtra a LINHA ALVO, não o `assigned_user_id` que
-- entra nela — dá para gravar `team_members.id` de outro cliente num card do seu
-- tenant. A RPC exige que `p_to_member_id` seja de `team_members` do MESMO tenant.
--
-- TODOS OS DEALS DO CONTATO, não só o mais recente: é o comportamento de hoje e
-- fica. Hoje nenhum contato tem mais de um deal, então na prática é o mesmo; com
-- dois, deixar um com o dono antigo cria divergência silenciosa entre a conversa
-- e o card. `conversation_transfers` mesmo assim grava UMA linha por
-- transferência (com o deal mais recente), não uma por deal.
--
-- O TEMPO NA ETAPA NÃO MUDA. `stage_entered_at` só é escrito no caminho de
-- `stage_id`: dos 6 triggers de `deals`, `trg_deal_stage_history`,
-- `trg_deal_stage_ia_off` e `trg_deal_stage_notify` são `UPDATE OF stage_id`
-- (attnum 17), e `deals_deriva_lost_reason` é `OF lost_reason_id, lost_reason`.
-- O UPDATE abaixo toca SÓ `owner_id`, então o único trigger que dispara é
-- `update_deals_updated_at`. Não incluir `stage_id` no SET é o que garante isso.
--
-- ATENÇÃO (SECURITY DEFINER / bypassa RLS): a RPC é SECURITY DEFINER porque
-- precisa escrever em `conversation_transfers`, onde `authenticated` não tem
-- INSERT. Por isso ela NÃO confia em nada que venha de fora: o tenant é lido da
-- própria conversa, o chamador é conferido com `is_tenant_member`, e o
-- destinatário é conferido contra esse mesmo tenant. Nenhum id de tenant vem por
-- parâmetro.
-- ============================================================================


-- ---------------------------------------------------------------------------
-- a) conversation_transfers — quem passou para quem, e quando
--
-- IMUTÁVEL, pelo mesmo motivo de `notes` (20260923010000): registro de quem
-- transferiu é história, não estado atual. Duas barreiras, não uma — sem GRANT
-- de UPDATE/DELETE e sem policy de UPDATE/DELETE.
--
-- `conversation_id` e `deal_id` ficam SEM foreign key, de propósito e pelo mesmo
-- motivo de `notes`: o registro da transferência sobrevive à conversa e ao deal
-- que a originaram. CASCADE apagaria a história junto; RESTRICT impediria apagar
-- o deal. As duas são piores que um ponteiro que pode envelhecer.
--
-- `from_member_id` e `to_member_id` são `team_members.id` — o mesmo vocabulário
-- de `conversations.assigned_user_id` e `deals.owner_id`. `actor_user_id` é
-- `auth.users.id`, como `notes.author_id`: responsável é papel do time,
-- transferível; quem executou a transferência é quem estava logado, e isso não
-- se transfere.
-- ---------------------------------------------------------------------------
create table if not exists public.conversation_transfers (
  id              uuid        primary key default gen_random_uuid(),
  tenant_id       uuid        not null references public.tenants(id) on delete cascade,
  conversation_id uuid        not null,
  deal_id         uuid        null,
  from_member_id  uuid        null,
  to_member_id    uuid        not null,
  actor_user_id   uuid        not null,
  reason          text        null,
  created_at      timestamptz not null default now()
);

-- A leitura é sempre (tenant, conversa, mais recente primeiro): o índice tem a
-- forma da consulta.
create index if not exists conversation_transfers_tenant_conv_created_idx
  on public.conversation_transfers (tenant_id, conversation_id, created_at desc);

comment on table public.conversation_transfers is
  'Histórico de troca de responsável de conversa. Imutável: sem policy de UPDATE ou DELETE. '
  'from_member_id/to_member_id são team_members.id; actor_user_id é auth.users.id. '
  'Escrita só por transfer_conversation (SECURITY DEFINER).';
comment on column public.conversation_transfers.deal_id is
  'O deal MAIS RECENTE do contato no momento da transferência. A RPC atualiza todos os deals '
  'do contato, mas grava UMA linha por transferência — este id é o representante, não a lista.';

alter table public.conversation_transfers enable row level security;

-- Falha fechada: sem GRANT não há caminho, sem policy não há linha.
revoke all on table public.conversation_transfers from public, anon, authenticated;
grant select on table public.conversation_transfers to authenticated;

drop policy if exists conversation_transfers_select_do_tenant on public.conversation_transfers;
create policy conversation_transfers_select_do_tenant
  on public.conversation_transfers
  for select
  to authenticated
  using (public.is_tenant_member(tenant_id));

-- Nenhuma policy de INSERT, UPDATE ou DELETE. INSERT só pela RPC SECURITY
-- DEFINER; UPDATE e DELETE não existem para ninguém — é negado por ausência.


-- ---------------------------------------------------------------------------
-- b) RPC transfer_conversation
--
-- CÓDIGOS DE ERRO, distintos de propósito para o front conseguir separar:
--   42501  sem sessão, ou chamador não é membro do tenant da conversa
--   P0002  conversa não encontrada
--   23502  conversa sem tenant_id (deals/conversations ainda têm a coluna
--          NULLABLE por herança do modelo antigo — registrado em docs)
--   22023  p_to_member_id nulo, ou de team_members de OUTRO tenant
--
-- ATOMICIDADE: plpgsql roda na transação do chamador. Qualquer RAISE aqui
-- desfaz os UPDATEs já feitos nesta chamada — não há estado intermediário
-- possível, que é exatamente o que os dois round-trips de hoje não garantem.
-- ---------------------------------------------------------------------------
create or replace function public.transfer_conversation(
  p_conversation_id uuid,
  p_to_member_id    uuid,
  p_reason          text default null
)
returns json
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_tenant   uuid;
  v_contato  uuid;
  v_from     uuid;
  v_to_name  text;
  v_deal_ids uuid[];
  v_deal_id  uuid;
begin
  if v_uid is null then
    raise exception 'sem sessao' using errcode = '42501';
  end if;

  -- O tenant vem da CONVERSA, nunca de parâmetro. Tudo abaixo é derivado dele.
  select c.tenant_id, c.contact_id, c.assigned_user_id
    into v_tenant, v_contato, v_from
    from public.conversations c
   where c.id = p_conversation_id;

  if not found then
    raise exception 'conversa % nao encontrada', p_conversation_id
      using errcode = 'P0002';
  end if;

  if v_tenant is null then
    raise exception 'conversa % sem tenant_id', p_conversation_id
      using errcode = '23502',
            hint = 'conversations.tenant_id e NULLABLE por heranca do modelo antigo';
  end if;

  -- O chamador precisa ser do tenant da conversa. Como esta função bypassa RLS,
  -- esta linha é a ÚNICA coisa entre um usuário qualquer e a conversa de outro
  -- cliente. Mesma forma de 1 argumento usada nas policies de `notes`
  -- (is_tenant_member(_tenant_id, _user_id default auth.uid())).
  if not public.is_tenant_member(v_tenant) then
    raise exception 'sem acesso ao tenant desta conversa'
      using errcode = '42501';
  end if;

  if p_to_member_id is null then
    raise exception 'p_to_member_id obrigatorio'
      using errcode = '22023';
  end if;

  -- O DESTINATÁRIO PRECISA SER DO MESMO TENANT. É o furo que assignConversation
  -- deixa aberto: lá a RLS confere a linha alvo, não o valor gravado.
  select m.name
    into v_to_name
    from public.team_members m
   where m.id = p_to_member_id
     and m.tenant_id = v_tenant;

  if not found then
    raise exception 'membro % nao pertence ao tenant desta conversa', p_to_member_id
      using errcode = '22023';
  end if;

  -- ---- efeito 1: a conversa
  update public.conversations
     set assigned_user_id = p_to_member_id
   where id = p_conversation_id
     and tenant_id = v_tenant;

  -- ---- efeito 2: TODOS os deals do contato naquele tenant.
  -- SET toca só owner_id: sem stage_id, sem stage_entered_at.
  -- Zero deal atualizado é RESULTADO VÁLIDO (contato sem deal), não erro — o
  -- front distingue pelo array vazio em deal_ids.
  if v_contato is not null then
    with upd as (
      update public.deals d
         set owner_id = p_to_member_id
       where d.contact_id = v_contato
         and d.tenant_id  = v_tenant
      returning d.id, d.created_at
    )
    select coalesce(array_agg(u.id order by u.created_at desc), '{}'::uuid[])
      into v_deal_ids
      from upd u;
  else
    v_deal_ids := '{}'::uuid[];
  end if;

  v_deal_id := case when coalesce(array_length(v_deal_ids, 1), 0) > 0
                    then v_deal_ids[1]
                    else null
               end;

  -- ---- efeito 3: o registro. UMA linha por transferência.
  insert into public.conversation_transfers (
    tenant_id, conversation_id, deal_id, from_member_id, to_member_id, actor_user_id, reason
  ) values (
    v_tenant,
    p_conversation_id,
    v_deal_id,
    v_from,
    p_to_member_id,
    v_uid,
    nullif(btrim(coalesce(p_reason, '')), '')
  );

  return json_build_object(
    'tenant_id',       v_tenant,
    'conversation_id', p_conversation_id,
    'deal_id',         v_deal_id,
    'deal_ids',        to_json(v_deal_ids),
    'from_member_id',  v_from,
    'to_member_id',    p_to_member_id,
    'to_member_name',  v_to_name
  );
end;
$$;

revoke all on function public.transfer_conversation(uuid, uuid, text) from public;
grant execute on function public.transfer_conversation(uuid, uuid, text) to authenticated;

comment on function public.transfer_conversation(uuid, uuid, text) is
  'Troca o responsável da conversa e de TODOS os deals do contato, e registra em '
  'conversation_transfers — tudo na mesma transação. Recusa membro de outro tenant (22023). '
  'Nao toca stage_id nem stage_entered_at.';
