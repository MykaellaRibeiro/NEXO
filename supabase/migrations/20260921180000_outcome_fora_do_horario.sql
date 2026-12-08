-- ============================================================================
-- B1.4 — dois desfechos novos em nina_stage_decision_log.outcome.
--
-- A tabela tinha a lista FECHADA em nove valores. O gate de fora do horario
-- precisa registrar dois desfechos que nao estao la, e sem isto o insert
-- levantaria 23514 e o log simplesmente nao existiria.
--
-- A tabela passa a ter dois assuntos — decisao de etapa e aviso de fora do
-- horario — e isso e escolha registrada, nao descuido: as linhas de fora do
-- horario entram com `moved = false` e as tres colunas de etapa nulas, e o
-- motivo em texto vai em `reasoning`.
--
-- Nenhuma coluna e criada, removida ou tem NOT NULL alterado aqui. So a lista.
-- ============================================================================

alter table public.nina_stage_decision_log
  drop constraint nina_stage_decision_log_outcome_check;

alter table public.nina_stage_decision_log
  add constraint nina_stage_decision_log_outcome_check
  check (outcome = any (array[
    -- Os nove de antes, sem alteracao.
    'movido',
    'confianca_baixa',
    'tool_nao_chamada',
    'mesmo_estagio',
    'guarda_status_human',
    'sem_estagio_elegivel',
    'sem_deal',
    'falha_update',
    'sem_fala_do_lead',
    -- Os dois de agora.
    'off_hours_aviso_enviado',
    'off_hours_silenciado'
  ]));
