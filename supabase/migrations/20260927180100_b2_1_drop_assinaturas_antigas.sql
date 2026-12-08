-- ============================================================================
-- B2.1 migration C — DROP das assinaturas antigas das 5 RPCs.
--
-- Ficaram temporárias em 20260926190000 até os call sites trocarem. Conferido em
-- 27/09 (grep em src/, supabase/, tests/, scripts/ e em pg_proc): as 6 chamadas
-- mandam p_tenant_id — Kanban.tsx:676, LeadStageSelect.tsx:59,
-- AiPauseToggle.tsx:72, DefaultMessagesEditor.tsx:82 (args com p_tenant_id),
-- useFunnelStageCounts.ts:74, api.ts:2567 — e nenhuma função SQL chama as 5.
--
-- As antigas resolviam o tenant por current_tenant_id() (a empresa mais antiga)
-- ou só exigiam membership. Sem CASCADE: se algo ainda dependesse delas, o DROP
-- falha em vez de arrastar junto.
-- ============================================================================
drop function public.funnel_stage_counts(date, date);
drop function public.set_ai_paused(boolean);
drop function public.update_nina_client_settings(text, text, text);
drop function public.move_deal_stage(uuid, uuid);
drop function public.transfer_conversation(uuid, uuid, text);
