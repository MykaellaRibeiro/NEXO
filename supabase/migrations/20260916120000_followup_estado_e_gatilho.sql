-- ============================================================================
-- FOLLOW-UP AUTOMATICO — o ESTADO e o GATILHO. (Passo 1 de 5.)
-- ============================================================================
-- O QUE ESTE ARQUIVO FAZ E O QUE ELE NAO FAZ
--
-- Aqui ficam: as colunas que guardam onde cada conversa esta na cadencia, o
-- liga/desliga por tenant, a trigger que mantem o relogio, e o indice que o cron
-- vai usar. NAO ha nada que dispare sozinho — o agendamento e a porta que ele
-- chama sao os passos 2 e 5. Ate la, estas colunas so acumulam verdade.
--
-- ----------------------------------------------------------------------------
-- POR QUE COLUNAS EM `conversations`, E NAO TABELA NOVA NEM DERIVACAO
-- ----------------------------------------------------------------------------
-- O estado e 1:1 com a conversa e a tabela ja carrega `tenant_id`, `status` e
-- `handoff_at` — as tres condicoes de disparo. Tabela nova seria um join a mais
-- para responder a mesma pergunta.
--
-- DERIVAR DAS MENSAGENS NAO FUNCIONA, e vale registrar por que: a resposta da
-- Nina e quebrada em varios chunks (`breakMessageIntoChunks`, orchestrator:2001),
-- entao UMA resposta vira N linhas em `messages`. Contar mensagens `nina`
-- seguidas contaria pedaco de mensagem, nao tentativa de follow-up.
--
-- ----------------------------------------------------------------------------
-- O RELOGIO E CRU AQUI. O EXPEDIENTE E RESOLVIDO NA FUNCTION.
-- ----------------------------------------------------------------------------
-- `followup_next_at` guarda "ultima mensagem da Nina + N horas", e mais nada. O
-- adiamento para o proximo horario util NAO e calculado neste arquivo de
-- proposito: `_shared/next-business-slot.ts` ja e a fonte unica de "quando o
-- tenant atende", com teste. Reimplementar fuso, `business_days` e virada de dia
-- em SQL criaria uma segunda verdade sobre expediente — a armadilha declarada
-- deste projeto — e as duas discordariam no primeiro feriado de fuso.
--
-- A divisao fica: o banco diz QUANDO VENCEU; a function decide se AGORA DA, e
-- quando nao da, reescreve `followup_next_at` para o proximo slot. Nenhum
-- calendario em dois lugares.
--
-- ----------------------------------------------------------------------------
-- POR QUE A TRIGGER, E NAO CADA ESCRITOR AGENDANDO
-- ----------------------------------------------------------------------------
-- Zerar o contador quando o lead responde e a regra que MAIS FACILMENTE se perde:
-- quem escreve mensagem no futuro (um canal novo, uma importacao, um teste) nao
-- vai lembrar de zerar, e o sintoma e a Nina cobrando resposta de quem acabou de
-- responder — em producao, na frente do lead. `AFTER INSERT` em `messages` vale
-- para todo mundo, inclusive para os caminhos que rodam com service_role e
-- portanto ignoram RLS.
--
-- ----------------------------------------------------------------------------
-- `nina_processing_queue.message_id` VIRA NULLABLE
-- ----------------------------------------------------------------------------
-- Um follow-up e um turno SEM mensagem nova do lead: nao ha `message_id` que o
-- descreva. O indice unico `nina_processing_queue_message_id_uniq` continua
-- valendo e continua fazendo seu trabalho — em btree, NULLs sao distintos entre
-- si, entao varias linhas de follow-up convivem, e a protecao contra enfileirar
-- DUAS VEZES a mesma mensagem do lead (o conserto de duplicidade de 14/09)
-- permanece exatamente como estava.

-- ----------------------------------------------------------------------------
-- 1. ESTADO POR CONVERSA
-- ----------------------------------------------------------------------------
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS followup_count        integer     NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS followup_next_at      timestamptz,
  ADD COLUMN IF NOT EXISTS followup_last_sent_at timestamptz;

COMMENT ON COLUMN public.conversations.followup_count IS
  'Quantos follow-ups ja sairam nesta rodada. Zera quando o lead responde (trg_followup_relogio). Comparado com nina_settings.followup_max_attempts.';
COMMENT ON COLUMN public.conversations.followup_next_at IS
  'Quando o proximo follow-up VENCE, cru: ultima mensagem da Nina + nina_settings.followup_delay_hours. NULL = nao ha follow-up agendado. O adiamento para horario util e feito pela Edge Function (next-business-slot.ts), nunca aqui.';
COMMENT ON COLUMN public.conversations.followup_last_sent_at IS
  'Quando saiu o ultimo follow-up. So para diagnostico — a cadencia e decidida por followup_next_at e followup_count.';

-- ----------------------------------------------------------------------------
-- 2. LIGA/DESLIGA E PARAMETROS, POR TENANT
-- ----------------------------------------------------------------------------
-- PADRAO DESLIGADO, e isso nao e cautela decorativa: ligado por default, todo
-- tenant que ja existe comecaria a cobrar leads antigos na primeira varredura,
-- sem ninguem ter pedido.
ALTER TABLE public.nina_settings
  ADD COLUMN IF NOT EXISTS followup_enabled      boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS followup_max_attempts integer NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS followup_delay_hours  integer NOT NULL DEFAULT 26;

-- Limites conferidos no banco, nao so na tela: a tela e uma porta, `service_role`
-- e outra. 0 tentativas desliga por outro caminho que nao o toggle, e delay 0
-- faria a Nina responder a si mesma em loop na varredura seguinte.
ALTER TABLE public.nina_settings
  DROP CONSTRAINT IF EXISTS nina_settings_followup_max_attempts_check;
ALTER TABLE public.nina_settings
  ADD CONSTRAINT nina_settings_followup_max_attempts_check
  CHECK (followup_max_attempts BETWEEN 1 AND 10);

ALTER TABLE public.nina_settings
  DROP CONSTRAINT IF EXISTS nina_settings_followup_delay_hours_check;
ALTER TABLE public.nina_settings
  ADD CONSTRAINT nina_settings_followup_delay_hours_check
  CHECK (followup_delay_hours BETWEEN 1 AND 720);

COMMENT ON COLUMN public.nina_settings.followup_enabled IS
  'Liga o follow-up automatico do tenant. Padrao false: nenhum tenant existente passa a cobrar lead sem alguem ligar.';

-- ----------------------------------------------------------------------------
-- 3. A FILA ACEITA TURNO SEM MENSAGEM
-- ----------------------------------------------------------------------------
ALTER TABLE public.nina_processing_queue
  ALTER COLUMN message_id DROP NOT NULL;

COMMENT ON COLUMN public.nina_processing_queue.message_id IS
  'Mensagem do lead que originou o turno. NULL num follow-up, que e turno sem mensagem nova — nesse caso o marcador esta em context_data->>''kind'' = ''followup''. O indice unico continua barrando enfileirar a MESMA mensagem duas vezes (NULLs sao distintos em btree).';

-- ----------------------------------------------------------------------------
-- 4. O RELOGIO
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.followup_relogio()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
-- DEFINER com search_path aberto e escalada: quem criasse uma `conversations`
-- num schema a frente na busca faria esta funcao escrever na dele.
SET search_path = public, pg_temp
AS $$
DECLARE
  v_delay integer;
  v_conv  record;
BEGIN
  SELECT c.status, c.handoff_at, c.tenant_id
    INTO v_conv
  FROM public.conversations c
  WHERE c.id = NEW.conversation_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- MENSAGEM DO LEAD: zera a rodada inteira.
  --
  -- `followup_next_at = NULL` e nao "agora + N": o relogio conta da ULTIMA
  -- MENSAGEM DA NINA, e a Nina ainda nao respondeu esta. Quando ela responder, o
  -- ramo de baixo agenda. Deixar um vencimento aqui faria a cadencia contar a
  -- partir da fala do lead, que e o oposto da regra.
  IF NEW.from_type = 'user' THEN
    UPDATE public.conversations
    SET followup_count   = 0,
        followup_next_at = NULL
    WHERE id = NEW.conversation_id
      AND (followup_count <> 0 OR followup_next_at IS NOT NULL);
    RETURN NULL;
  END IF;

  -- PESSOA ASSUMIU A FALA: a Nina nao cobra em cima de atendimento humano. Nao
  -- zera o contador (a rodada continua sendo a mesma se ela voltar), so tira o
  -- vencimento do caminho.
  IF NEW.from_type = 'human' THEN
    UPDATE public.conversations
    SET followup_next_at = NULL
    WHERE id = NEW.conversation_id
      AND followup_next_at IS NOT NULL;
    RETURN NULL;
  END IF;

  -- MENSAGEM DA NINA: (re)agenda.
  --
  -- As TRES condicoes de disparo sao conferidas aqui, e nao so na varredura: uma
  -- conversa que ja foi para o vendedor nao deve nem ficar com vencimento
  -- marcado, senao um toggle ligado depois a faria cobrar um lead que ja esta com
  -- gente. A terceira condicao (estagio com is_ai_managed) e do deal, muda sem
  -- passar por aqui, e por isso e conferida na varredura — este ponto so garante
  -- que a linha nao nasce agendada quando ja e obvio que nao deve.
  IF NEW.from_type <> 'nina' THEN
    RETURN NULL;
  END IF;

  IF v_conv.status <> 'nina' OR v_conv.handoff_at IS NOT NULL THEN
    RETURN NULL;
  END IF;

  SELECT s.followup_delay_hours INTO v_delay
  FROM public.nina_settings s
  WHERE s.tenant_id = v_conv.tenant_id;

  -- Sem linha de settings, o default da coluna. Tenant sem configuracao nao e
  -- motivo para a conversa ficar sem relogio — o toggle e que decide se alguem
  -- vai ler este vencimento.
  v_delay := COALESCE(v_delay, 26);

  -- NAO checamos `followup_enabled` aqui DE PROPOSITO: o vencimento e um fato do
  -- relogio, nao uma decisao de produto. Assim, ligar o toggle passa a valer para
  -- as conversas que ja estao em andamento, em vez de so para as que receberem
  -- mensagem depois.
  --
  -- Uma resposta da Nina vira N linhas (chunks) e portanto N execucoes desta
  -- trigger, todas gravando o mesmo `now() + delay` com segundos de diferenca. A
  -- ultima vence, que e exatamente "contar a partir da ultima mensagem dela".
  UPDATE public.conversations
  SET followup_next_at = NEW.created_at + make_interval(hours => v_delay)
  WHERE id = NEW.conversation_id;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.followup_relogio() IS
  'Mantem o relogio do follow-up em conversations: mensagem do lead zera contador e vencimento; mensagem humana tira o vencimento; mensagem da Nina agenda ultima_mensagem + followup_delay_hours. Nao aplica horario comercial — isso e da Edge Function.';

DROP TRIGGER IF EXISTS trg_followup_relogio ON public.messages;
CREATE TRIGGER trg_followup_relogio
  AFTER INSERT ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION public.followup_relogio();

-- ----------------------------------------------------------------------------
-- 5. O INDICE DA VARREDURA
-- ----------------------------------------------------------------------------
-- PARCIAL: a varredura so pergunta por linhas COM vencimento marcado, e essas sao
-- minoria permanente (conversa em andamento, nao o historico inteiro). Um indice
-- cheio carregaria todas as conversas ja encerradas para sempre.
CREATE INDEX IF NOT EXISTS idx_conversations_followup_due
  ON public.conversations (followup_next_at)
  WHERE followup_next_at IS NOT NULL;
