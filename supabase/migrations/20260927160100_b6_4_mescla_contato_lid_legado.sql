-- ============================================================================
-- B6.4 — mescla do contato legado criado por LID (por id literal).
--
-- O contato id-28 "Miguel" (tenant id-44) nasceu em 03/09 21:00:36 com
-- `phone_number = '000000000000000@lid'`: a EDICAO de uma mensagem chegou pela
-- Z-API so com o LID, 13s depois do evento com o telefone real, que criou o
-- contato certo 84641fa9 (5500000000000). A guarda do LID impede novos desde
-- entao; este e o unico no banco (27/09).
--
-- DEPENDENCIAS MEDIDAS em 27/09, antes deste arquivo:
--   conversations 1 (status 'nina', 0 mensagens, sem responsavel)
--   deals 1 (automatico: mesmo segundo do contato, valor 0, sem dono)
--   deal_stage_history 1 ('backfill_inferido')
--   messages 0 · notes 0 · deal_activities 0 · deal_events 0
--   conversation_transfers 0 · appointments 0 · notifications 0
-- Nada a mover para o 84641fa9: sai so o contato, e conversa, deal e historico
-- vao junto pelo ON DELETE CASCADE (appointments seria SET NULL, e tem 0).
-- `phone_number` e imutavel por trigger; apagar nao passa por ele.
--
-- Em banco sem estas linhas (producao montada das migrations) apaga 0.
-- ============================================================================
delete from public.contacts
 where id        = '00000000-0000-4000-8000-000000000037'
   and tenant_id = '00000000-0000-4000-8000-000000000030';
