-- ============================================================================
-- B1-fix r2 item 2 — followup_relogio so mexe na conversa do MESMO tenant.
--
-- A funcao e SECURITY DEFINER e achava a conversa so por `NEW.conversation_id`:
-- uma mensagem `user` de OUTRO tenant com o conversation_id forjado zerava
-- `followup_count`/`followup_next_at` da conversa alheia (provado no B1-fix
-- item 7; ROADMAP B2.3).
--
-- Corpo igual ao `pg_get_functiondef` vivo em 26/09/2026 (= 20260916120000:113)
-- com UMA mudanca: logo depois de achar a conversa, se o tenant dela for nulo ou
-- diferente de `NEW.tenant_id`, a funcao nao mexe em nada e levanta WARNING.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.followup_relogio()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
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
  'Mantem o relogio do follow-up em conversations: mensagem do lead zera contador e vencimento; mensagem humana tira o vencimento; mensagem da Nina agenda ultima_mensagem + followup_delay_hours. So age se NEW.tenant_id = tenant da conversa (senao WARNING e nada muda). Nao aplica horario comercial — isso e da Edge Function.';
