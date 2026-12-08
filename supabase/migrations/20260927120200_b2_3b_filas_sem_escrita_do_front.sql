-- ============================================================================
-- B2.3b (3/3) — filas e conversation_states sem escrita do front; UPDATE nas
-- duas filas não troca conversa/contato por outro tenant.
-- ============================================================================


-- ---------------------------------------------------------------------------
-- a) message_grouping_queue, message_processing_queue, nina_processing_queue,
--    conversation_states: authenticated perde INSERT/UPDATE/DELETE.
--
-- A BRECHA: as quatro têm policy ALL com `is_tenant_member(tenant_id)`
-- (20260715050511 e anteriores), então QUALQUER membro — viewer inclusive —
-- enfileira, altera ou apaga item da fila da IA e o estado da conversa.
--
-- REVOKE E NÃO POLICY POR PAPEL, porque ninguém escreve aqui com JWT de
-- usuário (medido no B2.3b passo 1): as functions (evolution/zapi/whatsapp-
-- webhook, message-grouper, followup-sweeper, nina-orchestrator,
-- simulate-audio-webhook, _shared/gravar-lead.ts) usam service_role, e as
-- funções SQL que escrevem (claim_*_batch, get_or_create_conversation_state,
-- update_conversation_state, reiniciar_historico_do_contato) são SECURITY
-- DEFINER. As duas SECURITY INVOKER (`cleanup_processed_message_queue`,
-- `cleanup_processed_queues`) não têm chamador. O front não lê nem escreve
-- nenhuma das quatro. Dar escrita a owner/admin/agent seria abrir caminho que
-- ninguém usa.
--
-- SELECT fica como está (policy de membro). `service_role` tem grant próprio.
-- A restritiva de INSERT do B2.3a em nina_processing_queue continua no lugar:
-- sem o grant ela não é alcançada, e volta a valer se o grant voltar.
-- ---------------------------------------------------------------------------
revoke insert, update, delete on public.message_grouping_queue   from authenticated;
revoke insert, update, delete on public.message_processing_queue from authenticated;
revoke insert, update, delete on public.nina_processing_queue    from authenticated;
revoke insert, update, delete on public.conversation_states      from authenticated;


-- ---------------------------------------------------------------------------
-- b) UPDATE nas duas filas: mesma regra do INSERT (20260927110000).
--
-- A restritiva do B2.3a cobre só INSERT: um owner do tenant A pega uma linha
-- legítima de A e troca `conversation_id`/`contact_id` para os de B — o sender
-- (service_role) trabalha a conversa do outro cliente. USING vale para a linha
-- antes, WITH CHECK para a linha depois; as duas com o mesmo EXISTS.
--
-- Em send_queue é trava real (authenticated mantém UPDATE pela tabela). Em
-- nina_processing_queue é defesa em profundidade, pelo revoke de (a).
-- ---------------------------------------------------------------------------
drop policy if exists "Update exige conversa e contato do tenant" on public.send_queue;
create policy "Update exige conversa e contato do tenant"
  on public.send_queue as restrictive for update to authenticated
  using (
    exists (select 1 from public.conversations c
             where c.id = send_queue.conversation_id
               and c.tenant_id = send_queue.tenant_id)
    and exists (select 1 from public.contacts k
                 where k.id = send_queue.contact_id
                   and k.tenant_id = send_queue.tenant_id)
  )
  with check (
    exists (select 1 from public.conversations c
             where c.id = send_queue.conversation_id
               and c.tenant_id = send_queue.tenant_id)
    and exists (select 1 from public.contacts k
                 where k.id = send_queue.contact_id
                   and k.tenant_id = send_queue.tenant_id)
  );

drop policy if exists "Update exige conversa e contato do tenant" on public.nina_processing_queue;
create policy "Update exige conversa e contato do tenant"
  on public.nina_processing_queue as restrictive for update to authenticated
  using (
    exists (select 1 from public.conversations c
             where c.id = nina_processing_queue.conversation_id
               and c.tenant_id = nina_processing_queue.tenant_id)
    and exists (select 1 from public.contacts k
                 where k.id = nina_processing_queue.contact_id
                   and k.tenant_id = nina_processing_queue.tenant_id)
  )
  with check (
    exists (select 1 from public.conversations c
             where c.id = nina_processing_queue.conversation_id
               and c.tenant_id = nina_processing_queue.tenant_id)
    and exists (select 1 from public.contacts k
                 where k.id = nina_processing_queue.contact_id
                   and k.tenant_id = nina_processing_queue.tenant_id)
  );
