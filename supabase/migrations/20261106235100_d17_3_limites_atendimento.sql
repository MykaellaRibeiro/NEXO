-- ============================================================================
-- D17.3 (backend do Passo 3 do onboarding, "Atendimento")
-- Limites no BANCO, valendo para todo escritor (front antigo e novo):
--   - off_hours_message e handoff_message: ate 500 caracteres;
--   - qualification_questions: no maximo 5 perguntas.
-- ============================================================================
-- ADITIVA: so CHECKs. Conferido em producao (06/11): maior mensagem tem 256
-- caracteres e o maior numero de perguntas e 4 — nenhuma linha viola. Quem
-- passar do limite recebe 23514 (check_violation); o api.ts traduz para
-- invalid_input. O front antigo que tentar gravar mais que isso recebe erro
-- em vez de gravar (nao quebra o que ja esta gravado).
-- ============================================================================

alter table public.nina_settings
  add constraint nina_settings_off_hours_message_500
  check (off_hours_message is null or char_length(off_hours_message) <= 500);

alter table public.nina_settings
  add constraint nina_settings_handoff_message_500
  check (handoff_message is null or char_length(handoff_message) <= 500);

alter table public.nina_settings
  add constraint nina_settings_qualification_questions_max5
  check (
    qualification_questions is null
    or jsonb_typeof(qualification_questions) <> 'array'
    or jsonb_array_length(qualification_questions) <= 5
  );
