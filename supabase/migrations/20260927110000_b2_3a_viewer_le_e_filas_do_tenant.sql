-- ============================================================================
-- B2.3a (1/2) — viewer lê o tenant; INSERT nas filas exige conversa e contato
-- do mesmo tenant da linha.
-- ============================================================================


-- ---------------------------------------------------------------------------
-- a) VIEWER LÊ TUDO DO TENANT (decisão de 25/09, docs/ROADMAP-CORRECAO.md:8).
--
-- Substitui "viewer — Marketing/Relatorios em leitura. Nada de pipeline"
-- (20260911150000:13). Só SELECT: nenhuma escrita nova para viewer. As policies
-- existentes (owner/admin ALL, agent com dono) ficam intactas; esta soma por OR
-- e só alcança linhas do tenant onde a pessoa é viewer.
--
-- FORA DE PROPÓSITO, e continuam sem leitura para viewer:
--   nina_settings      — carrega meta_access_token, zapi_token, elevenlabs_api_key.
--   tenant_invites     — convite de acesso, é gestão de membro (owner/admin).
--   lead_capture_codes — configuração de captura, não dado de negócio.
--   send_queue         — fila de envio; o texto já é lido por `messages`.
-- ---------------------------------------------------------------------------
drop policy if exists "Viewers read tenant contacts" on public.contacts;
create policy "Viewers read tenant contacts"
  on public.contacts for select to authenticated
  using (has_tenant_role(tenant_id, ARRAY['viewer'::tenant_role]));

drop policy if exists "Viewers read tenant conversations" on public.conversations;
create policy "Viewers read tenant conversations"
  on public.conversations for select to authenticated
  using (has_tenant_role(tenant_id, ARRAY['viewer'::tenant_role]));

drop policy if exists "Viewers read tenant messages" on public.messages;
create policy "Viewers read tenant messages"
  on public.messages for select to authenticated
  using (has_tenant_role(tenant_id, ARRAY['viewer'::tenant_role]));

drop policy if exists "Viewers read tenant deals" on public.deals;
create policy "Viewers read tenant deals"
  on public.deals for select to authenticated
  using (has_tenant_role(tenant_id, ARRAY['viewer'::tenant_role]));

drop policy if exists "Viewers read tenant deal_activities" on public.deal_activities;
create policy "Viewers read tenant deal_activities"
  on public.deal_activities for select to authenticated
  using (has_tenant_role(tenant_id, ARRAY['viewer'::tenant_role]));

drop policy if exists "Viewers read tenant appointments" on public.appointments;
create policy "Viewers read tenant appointments"
  on public.appointments for select to authenticated
  using (has_tenant_role(tenant_id, ARRAY['viewer'::tenant_role]));


-- ---------------------------------------------------------------------------
-- b) INSERT NAS FILAS: conversa e contato do MESMO tenant_id da linha.
--
-- A BRECHA (B1.1 e B1-fix item 1): as policies de INSERT checam só o papel no
-- `tenant_id` da linha. Um owner do tenant A insere em `send_queue` com
-- `tenant_id` = A e `conversation_id` de B — a policy passa, e o sender (que
-- roda com service_role) trabalha uma conversa de outro cliente.
--
-- AS RESTRICTIVE, e não DROP + recriação: policy permissiva soma com OR, então
-- uma permissiva nova não trancaria nada; restrictive entra com AND sobre TODAS
-- as permissivas da tabela (owner/admin, agent, membro), inclusive as que vierem
-- depois. As permissivas atuais continuam decidindo QUEM insere; esta decide
-- COM O QUÊ.
--
-- O `tenant_id` comparado é o da linha DEPOIS dos triggers BEFORE: o WITH CHECK
-- é avaliado depois de `trg_set_tenant_id` (send_queue) preencher o NULL. Com
-- `tenant_id` NULL, `c.tenant_id = NULL` é falso e a linha é recusada.
--
-- Os EXISTS rodam com a RLS de quem insere: só conta conversa/contato que a
-- pessoa enxerga, o que para agent é o mesmo recorte da permissiva dele.
--
-- service_role (orquestrador, grouper, sweeper) não passa por RLS: nada muda para
-- as functions. O front (api.ts:2430) manda `conversation.contact_id` e
-- `conversation.tenant_id` da própria conversa, e passa.
-- ---------------------------------------------------------------------------
drop policy if exists "Insert exige conversa e contato do tenant" on public.send_queue;
create policy "Insert exige conversa e contato do tenant"
  on public.send_queue as restrictive for insert to authenticated
  with check (
    exists (select 1 from public.conversations c
             where c.id = send_queue.conversation_id
               and c.tenant_id = send_queue.tenant_id)
    and exists (select 1 from public.contacts k
                 where k.id = send_queue.contact_id
                   and k.tenant_id = send_queue.tenant_id)
  );

drop policy if exists "Insert exige conversa e contato do tenant" on public.nina_processing_queue;
create policy "Insert exige conversa e contato do tenant"
  on public.nina_processing_queue as restrictive for insert to authenticated
  with check (
    exists (select 1 from public.conversations c
             where c.id = nina_processing_queue.conversation_id
               and c.tenant_id = nina_processing_queue.tenant_id)
    and exists (select 1 from public.contacts k
                 where k.id = nina_processing_queue.contact_id
                   and k.tenant_id = nina_processing_queue.tenant_id)
  );
