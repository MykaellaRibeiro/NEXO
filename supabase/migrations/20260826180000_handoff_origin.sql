-- ============================================================================
-- B16 — handoff_origin: separa "humano assumiu" de "a IA encerrou sozinha"
-- ============================================================================
-- O B6 (20260824210000) criou `handoff_at` + `human_first_reply_at` e o par de
-- triggers que mede o tempo até a primeira resposta humana. Naquele momento o
-- ÚNICO escritor de `conversations.status = 'human'` era o front — o botão
-- "Assumir conversa" (`src/services/api.ts:1282`) — e por isso `handoff_at`
-- tinha um significado só: um vendedor viu a conversa e decidiu entrar.
--
-- O B16 acrescenta um segundo escritor: a própria Nina, pelo
-- `nina-orchestrator`, quando ela reconhece que a qualificação terminou. Sem
-- distinguir os dois, `human_first_reply_at - handoff_at` passa a somar duas
-- populações diferentes na mesma média:
--   - handoff humano: alguém JÁ ESTAVA olhando a conversa quando carimbou;
--     o tempo até a primeira resposta é curto por construção.
--   - handoff da IA: o vendedor PODE NÃO SABER que foi chamado. Ninguém é
--     notificado hoje — a conversa só para de responder e espera. O intervalo
--     pode ser de horas, ou não fechar nunca.
-- Misturar as duas infla a média e esconde justamente o caso que precisa de
-- alarme. A coluna existe para que a métrica possa ser lida separada.
--
-- POR QUE `text` NULL E NÃO ENUM: `conversation_status` já é enum e cresceu
-- errado antes; aqui o domínio é fechado por CHECK, que uma migration futura
-- altera sem `ALTER TYPE`. NULL é estado legítimo e significa duas coisas
-- distintas, que só o `handoff_at` separa:
--   - `handoff_at IS NULL`     -> a conversa nunca virou. Nada a registrar.
--   - `handoff_at IS NOT NULL` -> virou ANTES desta migration, ou virou pelo
--     front. Ver a limitação registrada abaixo.
--
-- LIMITAÇÃO CONHECIDA, REGISTRADA DE PROPÓSITO: este passo toca somente
-- `supabase/`. O front (`api.ts:1282`) continua gravando só `status` e NÃO
-- preenche `handoff_origin` — então handoff humano fica com a coluna NULL.
-- Hoje isso ainda separa as duas populações ('ai' vs NULL), mas por ausência,
-- não por afirmação: no dia em que um terceiro escritor aparecer sem preencher
-- a coluna, ele vira "humano" silenciosamente. O conserto é uma linha no
-- `updateConversationStatus` do front, e está fora do escopo deste passo.
--
-- O TRIGGER DE `handoff_at` NÃO MUDA. `mark_conversation_handoff()`
-- (20260824210000:89) é `BEFORE UPDATE` e sua guarda é só
-- `OLD.status <> 'human' AND NEW.status = 'human'` — não olha quem escreveu e
-- não depende de `auth.uid()`. O UPDATE do orquestrador roda com service_role,
-- que bypassa RLS mas NÃO bypassa trigger: o carimbo sai igual.
-- ----------------------------------------------------------------------------

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS handoff_origin text;

-- Domínio fechado por CHECK. NULL passa: é o estado das conversas que nunca
-- viraram e das que viraram pelo front.
ALTER TABLE public.conversations
  DROP CONSTRAINT IF EXISTS conversations_handoff_origin_check;

ALTER TABLE public.conversations
  ADD CONSTRAINT conversations_handoff_origin_check
  CHECK (handoff_origin IS NULL OR handoff_origin IN ('human', 'ai'));

COMMENT ON COLUMN public.conversations.handoff_origin IS
  'Quem passou a conversa para o humano. ''ai'' = a Nina encerrou sozinha '
  '(nina-orchestrator, ao chamar a tool encerrar_para_vendedor): o vendedor '
  'PODE NÃO SABER que foi chamado, porque ninguém o notifica — a conversa só '
  'para de responder. ''human'' = alguém clicou "Assumir conversa". NULL = a '
  'conversa nunca virou (handoff_at IS NULL), ou virou pelo front, que ainda '
  'não preenche esta coluna. Sem esta separação a métrica do B6 '
  '(human_first_reply_at - handoff_at) soma as duas populações e infla a média, '
  'escondendo exatamente o caso que precisa de alarme.';