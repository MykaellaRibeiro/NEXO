-- ============================================================================
-- nono outcome: `sem_fala_do_lead` — o card não sai de Novos Leads sem o lead
-- ============================================================================
-- POR QUE ESTA MIGRATION EXISTE
--
-- Com a abordagem (a Nina falando primeiro, ~30s depois do formulário), o
-- `analyze-conversation` passou a rodar sobre conversas em que SÓ A NINA falou:
-- o `nina-orchestrator` dispara a análise no mesmo fluxo que envia a abordagem,
-- e o filtro de histórico aceita um histórico só de 'assistant'. O modelo então
-- classificava o lead a partir da fala da própria Nina mais o que veio do
-- formulário, devolvia confiança > 70, e o card saía de Novos Leads para
-- Qualificação com score 35 sem o lead ter dito uma palavra.
--
-- A guarda nova barra só o MOVIMENTO. A memória e os insights continuam sendo
-- gravados: o que a análise extraiu do formulário é útil e não se perde.
--
-- SEM ESTA MIGRATION A GUARDA FICA MUDA. O CHECK de 20260829120000 lista os
-- oito outcomes por extenso; um nono valor é RECUSADO, o INSERT do log falha, e
-- o código trata a falha sem derrubar a análise (`Falha ao gravar
-- nina_stage_decision_log — análise mantida`). Ou seja: o card pararia certo e
-- a linha que EXPLICA por que ele parou não existiria — exatamente o silêncio
-- que aquela tabela foi criada para eliminar. O código e o CHECK sobem juntos.
--
-- DROP + ADD, e não um CHECK novo ao lado: dois CHECKs sobre a mesma coluna
-- valeriam em AND, e o antigo continuaria recusando o valor novo — a migration
-- passaria e a guarda seguiria muda, que é o pior desfecho possível aqui.
-- ============================================================================

ALTER TABLE public.nina_stage_decision_log
  DROP CONSTRAINT IF EXISTS nina_stage_decision_log_outcome_check;

ALTER TABLE public.nina_stage_decision_log
  ADD CONSTRAINT nina_stage_decision_log_outcome_check
  CHECK (outcome = ANY (ARRAY[
    'movido',
    'confianca_baixa',
    'tool_nao_chamada',
    'mesmo_estagio',
    'guarda_status_human',
    'sem_estagio_elegivel',
    'sem_deal',
    'falha_update',
    -- NOVO. A análise rodou, o modelo sugeriu estágio com confiança, e o
    -- movimento foi barrado porque o lead ainda não falou nesta conversa.
    -- `confidence` e `suggested_stage_id` ficam PREENCHIDOS na linha: o que se
    -- registra é uma decisão de não mover, não uma análise que não aconteceu.
    'sem_fala_do_lead'
  ]));

-- As 8 linhas já gravadas continuam válidas: o array novo contém o antigo
-- inteiro, então o ADD CONSTRAINT valida a tabela existente sem reescrever nada.

COMMENT ON COLUMN public.nina_stage_decision_log.outcome IS
  'Desfecho da decisão de estágio, nomeado no próprio branch que a toma (analyze-conversation). Nove valores. `sem_fala_do_lead` = a conversa só tem a abordagem da Nina e o card foi mantido onde estava; a guarda distingue abordagem de fala real por `messages.metadata->>abordagem`, e NÃO por `whatsapp_message_id IS NULL` — os arneses de replay gravam fala de lead legítima sem id de provedor, e usar o NULL travaria o card justamente nos testes.';