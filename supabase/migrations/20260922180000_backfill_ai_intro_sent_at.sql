-- ============================================================================
-- B2.2 — backfill defensivo de conversations.ai_intro_sent_at.
--
-- O gate da apresentacao e `ai_intro_sent_at IS NULL`. Sem este backfill, no
-- primeiro turno depois do deploy TODA conversa viva do banco cairia como "o
-- lead nunca ouviu quem esta falando" e receberia uma apresentacao — inclusive a
-- conversa que ja trocou dezenas de mensagens. Da perspectiva do lead, a Nina se
-- apresentaria no meio do assunto.
--
-- O CRITERIO E "JA HOUVE FALA DA IA NESTA CONVERSA", e a marca disso e
-- `messages.from_type = 'nina'` (212 linhas no banco de construcao hoje). NAO se
-- usa a existencia da conversa nem a contagem de mensagens: conversa criada pelo
-- webhook com so a mensagem do lead, e que ainda nao foi respondida, DEVE receber
-- apresentacao — ela e exatamente o caso que este passo existe para atender.
--
-- O VALOR GRAVADO E `last_message_at`, nao `now()`. A coluna passa a valer como
-- "quando o lead ouviu a apresentacao"; carimbar todo mundo com o instante da
-- migration inventaria uma data que nao aconteceu e estragaria qualquer contagem
-- futura por periodo. `last_message_at` e NOT NULL, entao nao ha linha sem valor.
--
-- Idempotente pelo `ai_intro_sent_at IS NULL`: rodar de novo nao mexe em nada, e
-- nao sobrescreve carimbo que o orquestrador ja tenha feito.
--
-- Nenhuma coluna e criada ou alterada aqui. So dado.
-- ============================================================================

update public.conversations c
   set ai_intro_sent_at = c.last_message_at
 where c.ai_intro_sent_at is null
   and exists (
     select 1
       from public.messages m
      where m.conversation_id = c.id
        and m.from_type = 'nina'
   );
