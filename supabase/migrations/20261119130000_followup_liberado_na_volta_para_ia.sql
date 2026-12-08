-- e72 (19/11): conversa devolvida para a IA não recebia mais follow-up.
--
-- A volta para 'nina' (botão IA, ou qualquer outro caminho) não limpa `handoff_at`, e as duas
-- travas do follow-up exigiam `handoff_at IS NULL`: o relógio (followup_relogio) e a varredura
-- (followup-sweeper:419 e :471). `handoff_at` NÃO muda de sentido (o último handoff): os
-- relatórios leem a coluna (inicio_da_primeira_resposta, relatorio_periodo, insight_metricas,
-- dashboard_attention, mark_human_first_reply) e ficam iguais.
--
--   1. conversations.ia_retomada_em: quando a conversa voltou para a IA. Escritor único: o
--      gatilho mark_conversation_handoff, na virada para 'nina' de conversa que teve handoff;
--      a mesma virada apaga o vencimento de antes do handoff (followup_next_at), senão ele
--      dispararia antes de a IA falar (o handoff não limpa o vencimento; só mensagem humana).
--   2. conversations.followup_liberado (gerada): a regra num lugar só —
--      nunca teve handoff, OU voltou para a IA depois do último handoff. Um novo handoff
--      regrava handoff_at (> ia_retomada_em) e a conversa sai do follow-up sozinha.
--   3. followup_relogio passa a ler followup_liberado em vez de `handoff_at IS NOT NULL`.
--      O follow-up só volta depois que a IA falar de novo (o relógio arma em mensagem da Nina).
--   A varredura (followup-sweeper) troca o filtro na Edge, publicada depois desta migration.
--
-- Recuperação por follow-up (decisão de 19/11): um novo handoff depois de follow-up enviado
-- após a volta conta como recuperação, uma vez por lead (followup_recovered_at IS NULL), como
-- já é hoje. O código da recuperação não muda; só o comentário que dizia que não havia
-- follow-up depois de handoff.
--
-- As conversas que já estão de volta na IA (2 em 19/11) ficam com ia_retomada_em nulo, ou seja,
-- como hoje (sem follow-up), até decisão da usuária. Tabela pequena (~4 mil linhas): a coluna
-- gerada reescreve a tabela dentro da transação do push.
--
-- Corpos: cópia do pg_get_functiondef no ar em 19/11 (md5 8b25b5ff… e ada6107d…), mudando só
-- o marcado com e72.
-- Teste: supabase/tests/followup_liberado.sql

alter table public.conversations
  add column if not exists ia_retomada_em timestamptz;

alter table public.conversations
  add column if not exists followup_liberado boolean
  generated always as (coalesce(handoff_at is null or ia_retomada_em > handoff_at, false)) stored;

comment on column public.conversations.ia_retomada_em is
  'Quando a conversa voltou para a IA (status -> nina). Escrita só pelo gatilho mark_conversation_handoff. Não apaga handoff_at (histórico dos relatórios).';
comment on column public.conversations.followup_liberado is
  'Gerada: handoff_at IS NULL OR ia_retomada_em > handoff_at. Única regra de "o follow-up pode agir nesta conversa" (followup_relogio e followup-sweeper).';

CREATE OR REPLACE FUNCTION public.mark_conversation_handoff()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF OLD.status <> 'human' AND NEW.status = 'human' THEN
    NEW.handoff_at := now();
    NEW.human_first_reply_at := NULL;
    -- B2.5: sem origem no UPDATE = uma pessoa assumiu. 'ai' e 'stage' ficam.
    NEW.handoff_origin := coalesce(NEW.handoff_origin, 'human');

    -- RECUPERACAO POR FOLLOW-UP.
    --
    -- `NEW.followup_last_sent_at` e lido do proprio NEW, sem ida ao banco: num
    -- UPDATE, as colunas nao mexidas carregam o valor atual, e nem o front nem o
    -- orquestrador tocam essa coluna no UPDATE do handoff.
    --
    -- e72 (19/11): desde que a conversa devolvida para a IA volta ao follow-up
    -- (followup_liberado), pode haver follow-up DEPOIS de um handoff anterior. Um novo
    -- handoff depois dele conta como recuperacao, uma vez por lead (decisao de 19/11);
    -- a regra "uma vez" continua sendo `followup_recovered_at IS NULL` abaixo.
    IF NEW.followup_last_sent_at IS NOT NULL THEN
      IF NEW.contact_id IS NULL OR NEW.tenant_id IS NULL THEN
        RAISE WARNING '[followup_recuperacao] conversa % virou para human com follow-up enviado, mas contact_id ou tenant_id e NULL — recuperacao NAO registrada.', NEW.id;
      ELSE
        BEGIN
          -- `followup_recovered_at IS NULL` e a regra de "uma vez por lead"
          -- APLICADA NA ESCRITA. Segundo handoff do mesmo contato, ou handoff de
          -- uma segunda conversa dele, casa zero linhas — e isso e o desfecho
          -- certo, nao erro.
          UPDATE public.contacts
          SET followup_recovered_at = now()
          WHERE id = NEW.contact_id
            AND tenant_id = NEW.tenant_id
            AND followup_recovered_at IS NULL;
        EXCEPTION WHEN OTHERS THEN
          -- O HANDOFF SEGUE. Ver o cabecalho: derrubar o UPDATE aqui deixaria o
          -- lead lendo "o vendedor assume" numa conversa que continua com a Nina.
          RAISE WARNING '[followup_recuperacao] falha ao marcar recuperacao do contato % (tenant %, conversa %): % — HANDOFF PRESERVADO, marca perdida.',
            NEW.contact_id, NEW.tenant_id, NEW.id, SQLERRM;
        END;
      END IF;
    END IF;
  END IF;

  -- e72: volta para a IA de uma conversa que teve handoff. handoff_at fica (historico) e
  -- followup_liberado passa a valer. O vencimento de antes do handoff sai: o follow-up so
  -- volta depois que a IA falar de novo (o relogio arma na proxima mensagem da Nina). Conversa
  -- que nunca teve handoff (pausada e retomada) nao muda.
  IF OLD.status <> 'nina' AND NEW.status = 'nina' AND NEW.handoff_at IS NOT NULL THEN
    NEW.ia_retomada_em := now();
    NEW.followup_next_at := NULL;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.followup_relogio()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_delay integer;
  v_conv  record;
BEGIN
  SELECT c.status, c.followup_liberado, c.tenant_id
    INTO v_conv
  FROM public.conversations c
  WHERE c.id = NEW.conversation_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Mensagem de um tenant nao mexe no relogio da conversa de outro. Conversa sem
  -- tenant tambem nao: sem tenant nao ha de quem ser o relogio.
  IF v_conv.tenant_id IS NULL OR NEW.tenant_id IS DISTINCT FROM v_conv.tenant_id THEN
    RAISE WARNING 'followup_relogio: mensagem % (tenant %) aponta conversa % (tenant %) — relogio intacto',
      NEW.id, NEW.tenant_id, NEW.conversation_id, v_conv.tenant_id;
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

  -- e72: `followup_liberado` (nunca teve handoff, ou voltou para a IA depois do ultimo)
  -- em vez de `handoff_at IS NOT NULL`.
  IF v_conv.status <> 'nina' OR NOT v_conv.followup_liberado THEN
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
$function$;
