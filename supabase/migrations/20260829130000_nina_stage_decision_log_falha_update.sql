-- ============================================================================
-- nina_stage_decision_log: oitavo `outcome` — `falha_update`
-- ============================================================================
-- O vocabulário fechado de 20260829120000 tem sete valores, e nenhum deles
-- descreve o caso em que a decisão FOI mover e o UPDATE em `deals` falhou
-- (analyze-conversation, branch do `updateError`). Com sete valores esse caso
-- não gerava linha nenhuma: sobrava só um `console.error`, no mesmo log de edge
-- function que expira — que é exatamente a lacuna que esta tabela existe para
-- fechar. Um log de "por que esse card não moveu" que fica mudo justamente
-- quando a escrita falhou repete a forma do bug que ele deveria explicar.
--
-- Gravar 'movido' com `moved = false` seria a alternativa barata e é mentira em
-- tabela de auditoria: o valor precisa dizer que a decisão foi mover E que não
-- moveu. Daí `falha_update`, com `moved = false` e `confidence` preenchido —
-- distinguível de `confianca_baixa` (que não decidiu mover) e de `movido`.
--
-- MIGRATION NOVA, e não edição da 20260829120000: aquela já foi aplicada no
-- banco de construção, então editá-la deixaria o arquivo dizendo oito e o banco
-- valendo sete, com a diferença só corrigível na mão — o que a cadeia de
-- migrations existe para evitar. Produção é montada da cadeia inteira e chega
-- ao mesmo estado pelas duas migrations em sequência.
-- ============================================================================

ALTER TABLE public.nina_stage_decision_log
  DROP CONSTRAINT IF EXISTS nina_stage_decision_log_outcome_check;

ALTER TABLE public.nina_stage_decision_log
  ADD CONSTRAINT nina_stage_decision_log_outcome_check CHECK (outcome IN (
    'movido',
    'confianca_baixa',
    'tool_nao_chamada',
    'mesmo_estagio',
    'guarda_status_human',
    'sem_estagio_elegivel',
    'sem_deal',
    -- A decisão foi mover; o UPDATE em `deals` retornou erro. `moved` = false e
    -- `suggested_stage_id`/`confidence` preenchidos: o que se perdeu foi a
    -- escrita, não a decisão.
    'falha_update'
  ));