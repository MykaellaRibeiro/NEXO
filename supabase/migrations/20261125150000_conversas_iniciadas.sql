-- e92 (b) (24/11): "conversas iniciadas" (WhatsApp/Messenger) vindas do anúncio, por campanha e janela.
--
-- Coluna NOVA e NULA, sem default: nada do que já é gravado muda (spend, impressions, clicks,
-- leads, leads_action_type). Escritor único: meta-ads-sync (service_role), com a mesma regra de
-- três estados do `leads` (null = sem insight ou `actions` ilegível; 0 = insight sem a ação;
-- n = a contagem da Meta), pela chave padrão `onsite_conversion.messaging_conversation_started_7d`.
-- A chave NÃO foi medida numa conta nossa antes (sem token nem conector): a sync loga os
-- action_type distintos por conta e o tech lead confere a Cliente E contra o Gerenciador.
-- ADD COLUMN nula sem default só mexe no catálogo (lock curto, sem reescrever a tabela).
--
-- ORDEM: esta migration ANTES de publicar a meta-ads-sync nova (o upsert com a coluna falharia
-- sem ela, em todas as empresas).
-- Teste: supabase/tests/conversas_iniciadas.sql

alter table public.meta_campaign_window_insights
  add column conversas_iniciadas bigint;  -- bigint como `leads`

comment on column public.meta_campaign_window_insights.conversas_iniciadas is
  'e92: conversas por mensagem iniciadas na janela (actions[onsite_conversion.messaging_conversation_started_7d]). NULL = sem insight ou actions ilegivel; 0 = insight sem a acao. Escritor unico: meta-ads-sync. Nao derivar de leads.';
