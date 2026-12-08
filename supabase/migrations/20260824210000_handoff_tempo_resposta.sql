-- ============================================================================
-- Passo B6 — tempo de resposta do handoff
-- ============================================================================
-- Duas perguntas que hoje não têm resposta no banco: QUANDO a conversa virou
-- humana, e QUANDO o humano respondeu depois disso. A segunda era derivável
-- (`messages.created_at` de `from_type = 'human'`); a primeira não existia em
-- lugar nenhum — `conversations.updated_at` não serve, porque
-- `update_conversation_last_message` (`20260304184800:44-46`) faz `UPDATE` na
-- conversa a cada mensagem inserida, então `updated_at` mede a última mensagem,
-- não a virada. Por isso as duas colunas: uma captura o que não existe, a outra
-- congela o par para que a métrica seja uma subtração de duas colunas da MESMA
-- linha, sem varrer `messages` no dashboard.
--
-- POR QUE TRIGGER, E NÃO ESCRITA NO CAMINHO QUE JÁ EXISTE
-- Quem vira o status hoje é UM caminho só, e ele é no front:
-- `src/services/api.ts:894-905` (`updateConversationStatus`), um `UPDATE` direto
-- via PostgREST, chamado pelo botão "Assumir conversa"
-- (`src/components/ChatInterface.tsx:430-438`). Nenhuma Edge Function e nenhum
-- RPC escreve `'human'` — os únicos `status` que o servidor escreve são o
-- `'nina'` da criação da conversa (`zapi-webhook:417`, `whatsapp-webhook:297`).
-- O trigger pega qualquer escritor: o front de hoje, uma function futura, um
-- `UPDATE` manual. O custo é que a regra fica implícita — não aparece em quem
-- chamou o `UPDATE` —, e é para isso que existem os `COMMENT` abaixo.
--
-- RE-HANDOFF SOBRESCREVE: A MÉTRICA É O ÚLTIMO CICLO
-- Conversa pode voltar para `nina` e virar `human` de novo. Nesse caso
-- `handoff_at` é re-estampado e `human_first_reply_at` volta a NULL, para que o
-- segundo ciclo seja medido contra a segunda virada e não contra a primeira.
-- Histórico de ciclos anteriores NÃO é guardado — se um dia for preciso, é
-- tabela de eventos, não mais coluna aqui.
--
-- RECURSÃO — CONFERIDA, NÃO PRESUMIDA
-- O `UPDATE` do trigger B dispara, em `conversations`:
--   - o trigger A (BEFORE UPDATE, abaixo): a guarda é
--     `OLD.status <> 'human' AND NEW.status = 'human'`, e o `SET` do trigger B
--     não toca `status` — logo `NEW.status = OLD.status = 'human'` e a guarda é
--     falsa. Não re-estampa, não recorre.
--   - os triggers de `updated_at`: são DOIS na tabela, `set_updated_at`
--     (`20260304184800:77-78`) e `update_conversations_updated_at`
--     (`20260126171556:24-28`), os dois só mexem em `NEW.updated_at` e não
--     emitem `UPDATE` nenhum (`20260304184800:63-71`). Inofensivo.
-- O trigger B é `AFTER INSERT ON messages`: `UPDATE` em `conversations` não tem
-- como re-disparar ele. Efeito colateral real e único: mais um evento de realtime
-- em `conversations` por mensagem humana — o handler do front lê só
-- `status`/`is_active`/`assigned_team` (`src/hooks/useConversations.ts:242-250`),
-- então é re-render à toa, não bug.
--
-- SECURITY DEFINER = ESTE CÓDIGO NÃO É FILTRADO POR RLS
-- Os dois seguem o vizinho (`20260304184800:37-42`): `SECURITY DEFINER` com
-- `search_path = public`. Isso significa que o `UPDATE` do trigger B roda como
-- dono da função e passa por cima de policy — é o mesmo poder do `service_role`.
-- O que segura o vazamento aqui é o alvo: `WHERE id = NEW.conversation_id`, a
-- conversa da própria mensagem que acabou de ser inserida, cuja inserção já
-- passou pela RLS de `messages`. Não há filtro por `tenant_id` porque não há
-- escolha de linha a fazer — a linha é a da FK.
--
-- AS COLUNAS APARECEM PARA O FRONT SEM MAIS NADA
-- Elas ficam na TABELA `conversations`, que o front já lê. As duas únicas views
-- da cadeia são `contacts_with_stats` e `nina_settings_public`; a primeira toca
-- `conversations` mas enumera só `conv.contact_id` no join
-- (`20251209154733:39-41`) — nenhuma coluna de `conversations` na lista de
-- saída. Nada a acrescentar em view. O GRANT é de tabela inteira
-- (`GRANT ALL ON ALL TABLES`, `20260819170000:59`), então coluna nova é herdada.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. As duas colunas
-- ----------------------------------------------------------------------------
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS handoff_at timestamptz;
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS human_first_reply_at timestamptz;

COMMENT ON COLUMN public.conversations.handoff_at IS
  'Instante em que esta conversa passou para atendimento humano (status virou human). NULL = nunca virou. Re-handoff SOBRESCREVE: o valor é sempre a ULTIMA virada, e a metrica mede o ultimo ciclo. Preenchido pelo trigger mark_conversation_handoff_trigger, nao por quem faz o UPDATE.';

COMMENT ON COLUMN public.conversations.human_first_reply_at IS
  'Instante da PRIMEIRA mensagem de from_type=human depois de handoff_at (messages.created_at, nao sent_at — whatsapp-sender reescreve sent_at no envio real). NULL = handoff sem resposta ainda. Volta a NULL em cada novo handoff. human_first_reply_at - handoff_at = tempo de resposta do ultimo ciclo.';

-- ----------------------------------------------------------------------------
-- 2. Trigger A — a virada estampa handoff_at
-- ----------------------------------------------------------------------------
-- BEFORE UPDATE de propósito: muda o próprio NEW e pronto. Nenhum `UPDATE`
-- extra, nenhuma segunda escrita na linha, nenhum caminho de recursão.
-- `status` é NOT NULL (`20251126124558:101`), então `<>` não tem armadilha de
-- NULL. O reset de `human_first_reply_at` é o que faz o ciclo novo medir contra
-- a virada nova.
CREATE OR REPLACE FUNCTION public.mark_conversation_handoff()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status <> 'human' AND NEW.status = 'human' THEN
    NEW.handoff_at := now();
    NEW.human_first_reply_at := NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mark_conversation_handoff_trigger ON public.conversations;
CREATE TRIGGER mark_conversation_handoff_trigger
  BEFORE UPDATE ON public.conversations
  FOR EACH ROW
  EXECUTE FUNCTION public.mark_conversation_handoff();

-- ----------------------------------------------------------------------------
-- 3. Trigger B — a primeira resposta humana do ciclo estampa human_first_reply_at
-- ----------------------------------------------------------------------------
-- As três guardas do WHERE são o desenho inteiro, e cada uma responde por uma
-- coisa:
--   `handoff_at IS NOT NULL`        — conversa que nunca virou não tem o que
--                                     medir. Cobre o caso do vendedor que digita
--                                     ANTES de clicar em "Assumir": aquela
--                                     mensagem não conta como resposta de handoff.
--   `human_first_reply_at IS NULL`  — só a PRIMEIRA. Da segunda em diante o
--                                     WHERE não casa e o `UPDATE` afeta 0 linhas.
--   `NEW.created_at >= handoff_at`  — só depois da virada. `>=` e não `>` porque
--                                     virada e mensagem podem cair no mesmo
--                                     instante (`now()` é o timestamp da
--                                     transação: virar e responder no mesmo
--                                     request dá igualdade, não diferença).
-- Sem `IF ... THEN UPDATE` para o caso não-humano por economia? Não: o `IF` está
-- aí porque a esmagadora maioria das mensagens é `user`/`nina`, e sem ele toda
-- mensagem do sistema pagaria um `UPDATE` em `conversations` para não fazer nada.
CREATE OR REPLACE FUNCTION public.mark_human_first_reply()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.from_type = 'human' THEN
    UPDATE public.conversations
    SET human_first_reply_at = NEW.created_at
    WHERE conversations.id = NEW.conversation_id
      AND conversations.handoff_at IS NOT NULL
      AND conversations.human_first_reply_at IS NULL
      AND NEW.created_at >= conversations.handoff_at;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mark_human_first_reply_trigger ON public.messages;
CREATE TRIGGER mark_human_first_reply_trigger
  AFTER INSERT ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION public.mark_human_first_reply();