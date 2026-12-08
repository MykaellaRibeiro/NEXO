-- Lentidão (medição de 11/11, item 2): índices nas chaves estrangeiras sem índice.
--
-- `messages(reply_to_id) -> messages`: cada mensagem apagada fazia o banco varrer `messages`
-- inteira para conferir quem apontava para ela (13 ms e 3.765 páginas por linha; o DELETE em
-- lote de mensagens custava ~2 s por chamada, 110 chamadas = 219 s no dia medido).
-- `send_queue(message_id)`, `deals(contact_id)` e `deal_stage_history(deal_id)`: mesma falta
-- (exclusão em cascata e as leituras do funil por contato/negócio).
--
-- NA PRODUÇÃO os quatro foram criados ANTES desta migration com CREATE INDEX CONCURRENTLY
-- (fora de transação, sem travar escrita), com os mesmos nomes; aqui fica `if not exists`
-- para um banco novo montado das migrations ter os mesmos índices.
create index if not exists messages_reply_to_id_idx on public.messages (reply_to_id) where reply_to_id is not null;
create index if not exists send_queue_message_id_idx on public.send_queue (message_id);
create index if not exists deals_contact_id_idx on public.deals (contact_id);
create index if not exists deal_stage_history_deal_id_idx on public.deal_stage_history (deal_id);
