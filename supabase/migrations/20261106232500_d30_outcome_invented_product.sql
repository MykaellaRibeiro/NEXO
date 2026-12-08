-- ============================================================================
-- D30 · nina_stage_decision_log.outcome ganha 'invented_product' (§8 item 12)
-- ============================================================================
-- O guard `invented_product` (D30-mín) só registrava no log da function porque
-- o `outcome` tem vocabulário fechado. Aditiva: a lista viva (pg_get_constraintdef
-- em 06/11/2026, 14 valores) + 1. Nenhuma linha existente muda.
-- Quem grava: só o nina-orchestrator, quando o guard troca a resposta pelo texto fixo.
-- ============================================================================

alter table public.nina_stage_decision_log
  drop constraint nina_stage_decision_log_outcome_check;

alter table public.nina_stage_decision_log
  add constraint nina_stage_decision_log_outcome_check
  check (outcome = any (array[
    'movido', 'confianca_baixa', 'tool_nao_chamada', 'mesmo_estagio',
    'guarda_status_human', 'sem_estagio_elegivel', 'sem_deal', 'falha_update',
    'sem_fala_do_lead', 'off_hours_aviso_enviado', 'off_hours_silenciado',
    'handoff_bloqueado_qualificacao', 'handoff_fallback_owner', 'handoff_sem_responsavel',
    'invented_product'
  ]::text[]));
