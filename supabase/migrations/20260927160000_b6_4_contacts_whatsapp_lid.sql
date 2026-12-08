-- ============================================================================
-- B6.4 — contacts.whatsapp_lid: o LID do WhatsApp (`<digitos>@lid`) do contato.
--
-- POR QUE: a Z-API as vezes manda o remetente SO pelo LID (`phone: "...@lid"`),
-- sem telefone em campo nenhum (zapi_webhook_log, 03/09). O unico jeito de
-- resolver e ter aprendido o par antes, num evento que traz `phone` normal E
-- `chatLid` juntos — e esse par mora aqui. Quem grava e o zapi-webhook
-- (service_role), so quando o campo esta vazio.
--
-- UNICO POR TENANT, parcial: dois contatos do mesmo tenant com o mesmo LID
-- fariam a resolucao escolher um no escuro. Entre tenants o mesmo LID pode
-- existir, e a busca e sempre por (tenant_id, whatsapp_lid).
--
-- SO BACKEND GRAVA. `authenticated` tinha UPDATE na TABELA inteira, e com grant
-- de tabela a coluna nova nasceria gravavel pelo front; REVOKE por coluna e
-- no-op enquanto o de tabela existe (20260927120000:11-12). Entao: REVOKE de
-- tabela + GRANT por coluna das 28 colunas que ja existiam — o front continua
-- gravando exatamente o que gravava — e `whatsapp_lid` fica de fora.
--
-- CONSEQUENCIA: coluna nova de `contacts` que o front grave em UPDATE direto
-- precisa entrar no grant por migration (como `tenants`/`nina_settings`,
-- AGENTS.md invariante 16). INSERT e SELECT nao mudam.
-- ============================================================================
alter table public.contacts add column whatsapp_lid text;

create unique index contacts_tenant_whatsapp_lid_uniq
  on public.contacts (tenant_id, whatsapp_lid)
  where whatsapp_lid is not null;

revoke update on public.contacts from authenticated;

grant update (
  blocked_at,
  blocked_reason,
  business_type,
  call_name,
  city,
  client_memory,
  created_at,
  email,
  employee_count_range,
  first_contact_date,
  followup_recovered_at,
  id,
  is_blocked,
  is_business,
  last_activity,
  marketing_investment_range,
  monthly_revenue_range,
  name,
  notes,
  phone_number,
  profile_picture_url,
  source,
  state,
  tags,
  tenant_id,
  updated_at,
  user_id,
  whatsapp_id
) on public.contacts to authenticated;
