-- ============================================================================
-- B1.8 item 5 — idempotencia da resposta da Nina na send_queue.
--
-- Antes: o orquestrador inseria os chunks um a um, sem chave. Um item retomado
-- pela lease (ou rodado duas vezes) enfileirava a resposta de novo, e o lead
-- recebia duas. A retomada so conferia `metadata->>response_to_message_id`,
-- que e NULL em follow-up — o follow-up nao tinha cobertura nenhuma.
--
-- Agora cada chunk da Nina carrega o item da fila que o gerou e a sua posicao,
-- e o par e UNICO. O orquestrador grava todos os chunks numa instrucao so
-- (upsert com ignoreDuplicates) e, na retomada, fecha o item sem chamar a IA se
-- existir QUALQUER chunk daquele queue_item_id.
--
-- Linhas que nao sao da Nina (mensagem humana, aviso) ficam com os dois NULL, e
-- NULL nao colide em UNIQUE: nada muda para elas. Linhas antigas idem.
--
-- FK com ON DELETE SET NULL: a limpeza da fila nao apaga historico de envio.
-- ============================================================================

ALTER TABLE public.send_queue
  ADD COLUMN IF NOT EXISTS queue_item_id uuid REFERENCES public.nina_processing_queue(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS chunk_index integer;

ALTER TABLE public.send_queue
  ADD CONSTRAINT send_queue_queue_item_chunk_uniq UNIQUE (queue_item_id, chunk_index);

COMMENT ON COLUMN public.send_queue.queue_item_id IS
  'Item de nina_processing_queue que gerou este chunk. Com chunk_index, e a chave de idempotencia da resposta da Nina.';
