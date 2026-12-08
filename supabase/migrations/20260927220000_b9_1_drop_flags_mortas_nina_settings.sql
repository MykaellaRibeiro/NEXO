-- ============================================================================
-- B9.1 — drop das quatro flags mortas de nina_settings.
--
-- adaptive_response_enabled, route_all_to_receiver_enabled,
-- async_booking_enabled e audio_response_enabled nao tem leitor:
--   * nina_settings_public ja nao as expoe (20260927200200);
--   * o nina-orchestrator (v55) le a linha com select('*') e nao usa nenhuma
--     pelo nome — liberado pela frente C;
--   * grep em src/ e supabase/functions: so types.ts (gerado) e comentarios;
--   * no banco (conferido antes desta migration): nenhuma funcao (prosrc nem
--     proargnames), view, matview ou policy cita as quatro. O que depende delas
--     e so o DEFAULT de cada coluna, que cai junto.
--
-- Sem CASCADE: se algo novo passar a depender de uma delas, o drop falha em vez
-- de levar esse algo junto em silencio.
-- ============================================================================

alter table public.nina_settings
  drop column if exists adaptive_response_enabled,
  drop column if exists route_all_to_receiver_enabled,
  drop column if exists async_booking_enabled,
  drop column if exists audio_response_enabled;
