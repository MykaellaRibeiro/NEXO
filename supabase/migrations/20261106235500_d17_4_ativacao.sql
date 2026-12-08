-- ============================================================================
-- D17.4 (backend do Passo 4 do onboarding) · parte da D16: ativação
-- nina_settings.agent_tested_at + view + onboarding_pendencias + activate_agent
-- ============================================================================
-- ADITIVA: coluna nova (nullable), view com a coluna no fim, 2 RPCs novas.
-- `complete_onboarding` NAO muda (o front antigo a chama, App.tsx:77; PLANO §8
-- item 25): a `activate_agent` confere as pendencias no servidor e, passando,
-- chama a propria `complete_onboarding` (escritor unico de
-- `tenants.onboarding_completed_at`) e liga `auto_response_enabled` e
-- `is_active`. `is_active` e a pausa que o proprio cliente liga e desliga
-- (`set_ai_paused`, owner/admin; AiPauseToggle.tsx:72), nao trava da Wolf:
-- ativar e um clique explicito do dono, entao tira a pausa.
--
-- "IA nao testada" AINDA NAO e pendencia: so passa a valer quando a
-- `agent-preview` existir (D13b), que e quem grava `agent_tested_at`. A D13b
-- recria `onboarding_pendencias` com a terceira regra.
--
-- Clientes que ja existem: nada aqui roda sozinho. So a `activate_agent`,
-- chamada pelo owner/admin, liga a IA.
-- ============================================================================

alter table public.nina_settings
  add column agent_tested_at timestamptz;

comment on column public.nina_settings.agent_tested_at is
  'Ultima vez que a IA foi testada pela agent-preview (D13b). Null = nunca testada.';

create or replace view public.nina_settings_public
with (security_invoker = false)
as
 SELECT id,
    tenant_id,
    user_id,
    is_active,
    auto_response_enabled,
    message_breaking_enabled,
    response_delay_min,
    response_delay_max,
    timezone,
    business_hours_start,
    business_hours_end,
    business_days,
    company_name,
    sdr_name,
    ai_model_mode,
    ai_scheduling_enabled,
    whatsapp_provider,
    whatsapp_phone_number_id,
    whatsapp_business_account_id,
    zapi_instance_id,
    COALESCE(zapi_instance_id, ''::text) <> ''::text AND COALESCE(zapi_token, ''::text) <> ''::text OR COALESCE(evolution_base_url, ''::text) <> ''::text AND COALESCE(evolution_instance_name, ''::text) <> ''::text AND COALESCE(evolution_api_key, ''::text) <> ''::text OR COALESCE(whatsapp_phone_number_id, ''::text) <> ''::text AND COALESCE(whatsapp_access_token, ''::text) <> ''::text AS whatsapp_conectado,
    system_prompt_override IS NOT NULL AS tem_prompt,
    elevenlabs_voice_id,
    elevenlabs_model,
    elevenlabs_stability,
    elevenlabs_similarity_boost,
    elevenlabs_style,
    elevenlabs_speaker_boost,
    elevenlabs_speed,
    elevenlabs_use_platform_account,
    created_at,
    updated_at,
    grouping_delay_seconds,
    evolution_base_url,
    evolution_instance_name,
    off_hours_message,
    handoff_message,
    followup_enabled,
    followup_delay_hours,
    followup_max_attempts,
    qualification_questions,
    whatsapp_connection_status,
    whatsapp_number,
    agent_profile,
    agent_tested_at
   FROM nina_settings
  WHERE is_tenant_member(tenant_id);

-- ----------------------------------------------------------------------------
-- onboarding_pendencias · o que falta para ativar, com o passo de cada item.
-- Leitura. Quem: owner/admin (a mesma regra da complete_onboarding).
-- Ordem fixa: WhatsApp primeiro, depois os campos do Passo 2 na ordem da tela.
-- Nenhuma linha = pode ativar.
-- ----------------------------------------------------------------------------
create or replace function public.onboarding_pendencias(p_tenant_id uuid)
returns table (motivo text, passo text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s record;
begin
  if auth.uid() is null
     or not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[], auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select ns.whatsapp_connection_status, ns.company_name, ns.sdr_name, ns.agent_profile, ns.system_prompt_override
    into s
    from public.nina_settings ns
   where ns.tenant_id = p_tenant_id;

  if not found then
    raise exception 'settings_not_found' using errcode = 'P0002';
  end if;

  if s.whatsapp_connection_status is distinct from 'connected' then
    motivo := 'WhatsApp não conectado'; passo := 'whatsapp'; return next;
  end if;
  if nullif(btrim(coalesce(s.company_name, '')), '') is null then
    motivo := 'Falta responder: Nome da empresa'; passo := 'ia'; return next;
  end if;
  if nullif(btrim(coalesce(s.sdr_name, '')), '') is null then
    motivo := 'Falta responder: Nome da IA'; passo := 'ia'; return next;
  end if;
  if nullif(btrim(coalesce(s.agent_profile ->> 'products', '')), '') is null then
    motivo := 'Falta responder: O que você vende'; passo := 'ia'; return next;
  end if;
  if nullif(btrim(coalesce(s.agent_profile ->> 'differentials', '')), '') is null then
    motivo := 'Falta responder: Por que escolher vocês'; passo := 'ia'; return next;
  end if;
  if nullif(btrim(coalesce(s.agent_profile ->> 'tone', '')), '') is null then
    motivo := 'Falta responder: Tom de voz'; passo := 'ia'; return next;
  end if;
  -- Perfil salvo sem o prompt gerado (o Continuar do Passo 2 parou no meio):
  -- ativar com o prompt padrao nao pode acontecer.
  if s.system_prompt_override is null then
    motivo := 'Falta salvar o passo Sua IA'; passo := 'ia'; return next;
  end if;
  -- D13b: 'Teste a IA antes de ativar' / passo 'testar' quando agent_tested_at is null.
  return;
end;
$$;

revoke all on function public.onboarding_pendencias(uuid) from public, anon;
grant execute on function public.onboarding_pendencias(uuid) to authenticated;

comment on function public.onboarding_pendencias(uuid) is
  'D17.4. O que falta para ativar a IA: (motivo, passo) com passo em whatsapp|ia (testar entra na D13b). '
  'owner/admin; senao 42501 forbidden. Sem linha de nina_settings: P0002. Nenhuma linha = pode ativar.';

-- ----------------------------------------------------------------------------
-- activate_agent · confere as pendencias NO SERVIDOR; havendo alguma, recusa
-- com a primeira (22023 'invalid_input: <motivo>'). Sem pendencia: conclui o
-- onboarding pela propria complete_onboarding e liga auto_response_enabled e
-- is_active (tira a pausa).
-- Idempotente. Devolve tenants.onboarding_completed_at.
-- ----------------------------------------------------------------------------
create or replace function public.activate_agent(p_tenant_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_motivo text;
  v_quando timestamptz;
begin
  -- A permissao (owner/admin) e conferida pela onboarding_pendencias abaixo e
  -- de novo pela complete_onboarding; aqui so falha cedo com o codigo certo.
  if auth.uid() is null
     or not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[], auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select p.motivo into v_motivo from public.onboarding_pendencias(p_tenant_id) p limit 1;
  if v_motivo is not null then
    raise exception 'invalid_input: %', v_motivo using errcode = '22023';
  end if;

  v_quando := public.complete_onboarding(p_tenant_id);

  update public.nina_settings ns
     set auto_response_enabled = true,
         is_active = true,
         updated_at = now()
   where ns.tenant_id = p_tenant_id;

  return v_quando;
end;
$$;

revoke all on function public.activate_agent(uuid) from public, anon;
grant execute on function public.activate_agent(uuid) to authenticated;

comment on function public.activate_agent(uuid) is
  'D17.4. Ativa a IA: recusa com a primeira pendencia de onboarding_pendencias (22023 invalid_input: <motivo>); '
  'sem pendencia, chama complete_onboarding e grava auto_response_enabled = true e is_active = true. owner/admin; senao 42501. '
  'Unico escritor que liga a IA no onboarding novo; nao roda sozinho para cliente nenhum.';
