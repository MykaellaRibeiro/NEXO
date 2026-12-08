-- ============================================================================
-- B2.1 — mais um desfecho em nina_stage_decision_log.outcome.
--
-- Mesmo padrao de 20260921180000: a lista e fechada por CHECK, entao registrar um
-- desfecho novo e recriar a constraint com o mesmo nome, mantendo todos os
-- valores anteriores e acrescentando um.
--
-- A linha de handoff bloqueado entra com `moved = false` e as tres colunas de
-- etapa nulas, como as de fora do horario.
--
-- Nenhuma coluna e criada, removida ou tem NOT NULL alterado aqui. So a lista.
-- ============================================================================

alter table public.nina_stage_decision_log
  drop constraint nina_stage_decision_log_outcome_check;

alter table public.nina_stage_decision_log
  add constraint nina_stage_decision_log_outcome_check
  check (outcome = any (array[
    -- Os nove originais.
    'movido',
    'confianca_baixa',
    'tool_nao_chamada',
    'mesmo_estagio',
    'guarda_status_human',
    'sem_estagio_elegivel',
    'sem_deal',
    'falha_update',
    'sem_fala_do_lead',
    -- Os dois do gate de fora do horario (20260921180000).
    'off_hours_aviso_enviado',
    'off_hours_silenciado',
    -- O de agora.
    'handoff_bloqueado_qualificacao'
  ]));
