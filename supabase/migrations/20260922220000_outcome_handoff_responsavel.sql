-- ============================================================================
-- B2.3 — dois desfechos novos em nina_stage_decision_log.outcome.
--
-- Mesmo padrao de 20260921180000 e 20260922120000: a lista e fechada por CHECK,
-- entao registrar desfecho novo e recriar a constraint com o mesmo nome,
-- mantendo todos os valores anteriores e acrescentando os de agora.
--
-- Os dois dizem coisas DIFERENTES sobre o cadastro do tenant, e e por isso que
-- sao dois e nao um:
--   'handoff_fallback_owner'  -> a conversa TEM dono, mas nao pelo rodizio: nao
--                                havia vendedor sorteavel e ela foi para o owner
--                                do tenant ou para o admin do time.
--   'handoff_sem_responsavel' -> a conversa ficou SEM dono. Nao houve fallback
--                                nenhum porque nao ha ninguem em team_members —
--                                e isso e cadastro faltando, nao comportamento
--                                esperado. E a linha que a CS precisa ver.
--
-- As duas entram com `moved = false` e as tres colunas de etapa nulas, como as
-- de fora do horario e a de handoff bloqueado. Nenhuma coluna e criada, removida
-- ou tem NOT NULL alterado aqui. So a lista.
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
    -- O do guard de qualificacao (20260922120000).
    'handoff_bloqueado_qualificacao',
    -- Os dois de agora.
    'handoff_fallback_owner',
    'handoff_sem_responsavel'
  ]));
