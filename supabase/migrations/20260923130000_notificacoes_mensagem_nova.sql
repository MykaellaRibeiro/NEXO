-- ============================================================================
-- Sexto kind: 'new_message' — o lead respondeu numa conversa que já é humana.
--
-- QUEM É O LEAD: `messages.from_type` é o enum `message_from`, e seus três
-- valores são 'user', 'nina' e 'human'. O NOME ENGANA: **'user' é o lead no
-- WhatsApp**, não o usuário do CRM; quem é do CRM é 'human' (o vendedor) e
-- 'nina' (a IA). Não existe 'contact', e não existe coluna `direction`. As duas
-- funções que já vivem em `messages` confirmam a leitura: `followup_relogio`
-- comenta "MENSAGEM DO LEAD" no ramo que trata este valor, e
-- `mark_human_first_reply` usa `from_type = 'human'` para marcar a resposta do
-- vendedor. Filtrar por 'contact', que é o que o vocabulário sugere, faria o
-- trigger nunca disparar.
--
-- O TENANT VEM DA CONVERSA, não de `messages.tenant_id`. A coluna em `messages`
-- é NULLABLE e tem 1 linha nula em 723 — o INSERT por service_role sem
-- auth.uid() (o caminho do webhook) já escapou do `trg_set_tenant_id` uma vez. A
-- conversa é a fonte confiável, e é dela que sai também o destinatário, então
-- ler as duas coisas da mesma linha mantém tenant e destinatário coerentes.
--
-- ESTE É O QUARTO TRIGGER AFTER INSERT DE `messages`, o caminho mais quente do
-- sistema (o webhook do WhatsApp passa por aqui). Duas decisões vêm daí:
--   * O filtro mais barato vem primeiro. `from_type <> 'user'` sai antes de
--     qualquer query — as mensagens da Nina e do vendedor (213 de 723) custam
--     uma comparação de enum e nada mais.
--   * A consulta anti-inundação tem índice PARCIAL próprio. Sem ele, ela varreria
--     `notifications` a cada mensagem de lead.
-- NENHUM RAISE NESTE CORPO. Nenhum SELECT é INTO STRICT: sem linha, a variável
-- fica nula e o fluxo segue. Mensagem de lead não pode falhar porque a
-- notificação não achou destinatário.
--
-- ATENÇÃO (SECURITY DEFINER / bypassa RLS): o destinatário é derivado do
-- tenant_id da conversa e validado contra ele. Nada vem de parâmetro.
-- ============================================================================


-- ---------------------------------------------------------------------------
-- a) CHECK de notifications.kind — de 5 para 6 valores
-- ---------------------------------------------------------------------------
alter table public.notifications
  drop constraint if exists notifications_kind_check;

alter table public.notifications
  add constraint notifications_kind_check
  check (kind in (
    'stage_moved',
    'conversation_assigned',
    'note_created',
    'task_created',
    'stage_created',
    'new_message'
  ));


-- ---------------------------------------------------------------------------
-- b) índice do anti-inundação
--
-- PARCIAL de propósito: a pergunta é sempre "existe aviso NÃO LIDO desta conversa
-- para esta pessoa?". Indexar só as linhas 'new_message' com read_at nulo mantém
-- o índice do tamanho da fila de não-lidas, não do histórico inteiro — e ele
-- encolhe sozinho quando a pessoa lê.
-- ---------------------------------------------------------------------------
create index if not exists notifications_new_message_nao_lida_idx
  on public.notifications (conversation_id, recipient_user_id)
  where kind = 'new_message' and read_at is null;


-- ---------------------------------------------------------------------------
-- c) trigger de mensagem nova
-- ---------------------------------------------------------------------------
create or replace function public.notificar_mensagem_nova()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_conv         record;
  v_destinatario uuid;
  v_contato      text;
begin
  -- FILTRO MAIS BARATO PRIMEIRO: só a mensagem VINDA DO LEAD.
  -- 'nina' é a IA e 'human' é o vendedor — nenhum dos dois gera aviso.
  if new.from_type::text <> 'user' then
    return null;
  end if;

  select c.tenant_id, c.contact_id, c.assigned_user_id, c.status
    into v_conv
    from public.conversations c
   where c.id = new.conversation_id;

  if not found or v_conv.tenant_id is null then
    return null;
  end if;

  -- Só atendimento humano. Em 'nina' quem responde é a IA, e em 'paused' ninguém
  -- deve ser chamado para agir.
  if v_conv.status::text <> 'human' then
    return null;
  end if;

  -- Sem responsável não há a quem avisar. NÃO existe fallback para o owner aqui,
  -- ao contrário de note_created e stage_moved: nota e movimento de card são
  -- eventos pontuais, mensagem de lead é fluxo contínuo — mandar o fluxo de
  -- todas as conversas órfãs para uma pessoa só é exatamente a inundação que o
  -- resto desta função existe para evitar.
  if v_conv.assigned_user_id is null then
    return null;
  end if;

  -- assigned_user_id é team_members.id; recipient_user_id é auth.users.id.
  -- O filtro por tenant garante que o responsável é do mesmo cliente da conversa.
  select m.user_id
    into v_destinatario
    from public.team_members m
   where m.id = v_conv.assigned_user_id
     and m.tenant_id = v_conv.tenant_id;

  if v_destinatario is null then
    return null;
  end if;

  -- Coerência com os outros cinco kinds: não avisa quem fez a ação. No caminho
  -- real do webhook `auth.uid()` é nulo (service_role) e isto nunca corta nada;
  -- vale para import ou teste que grave mensagem de lead com sessão aberta.
  if auth.uid() is not null and auth.uid() = v_destinatario then
    return null;
  end if;

  -- ANTI-INUNDAÇÃO: já existe aviso NÃO LIDO desta conversa para esta pessoa?
  -- Então ela já sabe que a conversa está esperando, e um segundo aviso não
  -- acrescenta nada. Uma conversa ativa vale 1 notificação, não 30. Quando ela
  -- ler, a próxima mensagem volta a avisar.
  if exists (
      select 1
        from public.notifications n
       where n.kind              = 'new_message'
         and n.conversation_id   = new.conversation_id
         and n.recipient_user_id = v_destinatario
         and n.read_at is null
  ) then
    return null;
  end if;

  select ct.name into v_contato from public.contacts ct where ct.id = v_conv.contact_id;

  insert into public.notifications (
    tenant_id, recipient_user_id, kind, title, body, conversation_id, contact_id, meta
  ) values (
    v_conv.tenant_id,
    v_destinatario,
    'new_message',
    'Nova mensagem de ' || coalesce(nullif(btrim(v_contato), ''), 'contato sem nome'),
    left(coalesce(new.content, ''), 140),
    new.conversation_id,
    v_conv.contact_id,
    jsonb_build_object(
      'message_id',       new.id,
      'conversation_id',  new.conversation_id,
      'contact_id',       v_conv.contact_id,
      'from_type',        new.from_type,
      'message_type',     new.type,
      'assigned_member_id', v_conv.assigned_user_id,
      'sent_at',          new.sent_at
    )
  );

  return null;
end;
$$;

revoke all on function public.notificar_mensagem_nova() from public;

comment on function public.notificar_mensagem_nova() is
  'AFTER INSERT em messages. Só from_type=''user'' (o LEAD) em conversa status=''human'' com '
  'assigned_user_id. Um aviso por conversa enquanto houver não-lida (anti-inundação). '
  'Tenant e destinatário saem da conversa, não de messages.tenant_id.';

drop trigger if exists trg_message_new_notify on public.messages;
-- A ordem entre os quatro triggers de messages é indiferente aqui: este lê
-- `status` e `assigned_user_id` da conversa, e nenhum dos outros três escreve
-- essas duas colunas (mark_human_first_reply escreve human_first_reply_at,
-- update_conversation_last_message escreve last_message_at, followup_relogio
-- escreve followup_next_at).
create trigger trg_message_new_notify
  after insert on public.messages
  for each row
  execute function public.notificar_mensagem_nova();
