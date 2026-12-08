-- ============================================================================
-- D17.2 (backend do Passo 2 do onboarding, "Sua IA")
-- nina_settings.agent_profile + view + RPC save_agent_profile
-- ============================================================================
-- ADITIVA: coluna nova com default, view com a coluna nova no fim, RPC nova.
-- Nada apagado nem renomeado.
--
-- CHAVES = os campos do FLUXO §4 Passo 2, que sao os do `generate-prompt` e do
-- `extract-playbook` de hoje (BACKEND §2.2.1, atualizado na D17.2):
--   role, products, differentials, conversion_action, tone, personality, never_say.
-- `company_name` e `sdr_name` (nome da IA) seguem nas colunas de sempre.
--
-- CLIENTES QUE JA EXISTEM: `agent_profile` comeca '{}' para todos. Nada aqui
-- gera nem toca `system_prompt_override`: prompt novo so quando o cliente
-- clicar (o front chama `generate-prompt` -> esta RPC -> `save_agent_prompt`).
--
-- VIEW: `create or replace` com a definicao viva de 20261106232000 (D11) NA
-- MESMA ORDEM e `agent_profile` no fim; mantem ACL e `security_invoker = false`.
-- ============================================================================

alter table public.nina_settings
  add column agent_profile jsonb not null default '{}'::jsonb;

comment on column public.nina_settings.agent_profile is
  'Passo 2 do onboarding (D17.2). Chaves: role, products, differentials, conversion_action, tone, personality, never_say. Escrito so por save_agent_profile. Vazio ({}) para quem nunca salvou.';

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
    agent_profile
   FROM nina_settings
  WHERE is_tenant_member(tenant_id);

-- ----------------------------------------------------------------------------
-- save_agent_profile · grava empresa, nome da IA e o perfil num UPDATE so.
-- Quem: pode_configurar (a mesma regra da save_agent_prompt, H06b).
-- Erros: 42501 forbidden; 22023 'invalid_input: <frase em pt-BR com o campo>';
-- P0002 settings_not_found. Devolve void.
-- ----------------------------------------------------------------------------
create or replace function public.save_agent_profile(
  p_tenant_id uuid,
  p_company_name text,
  p_sdr_name text,
  p_profile jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_permitidas constant text[] := array['role', 'products', 'differentials', 'conversion_action', 'tone', 'personality', 'never_say'];
  v_chave text;
  v_empresa text := nullif(btrim(coalesce(p_company_name, '')), '');
  v_ia text := nullif(btrim(coalesce(p_sdr_name, '')), '');
  v_role text;
  v_products text;
  v_differentials text;
  v_conversion text;
  v_tone text;
  v_personality text;
  v_never_say text;
begin
  if p_tenant_id is null or not public.pode_configurar(p_tenant_id, auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_empresa is null then
    raise exception 'invalid_input: Nome da empresa é obrigatório' using errcode = '22023';
  end if;
  if length(v_empresa) > 120 then
    raise exception 'invalid_input: Nome da empresa passa de 120 caracteres' using errcode = '22023';
  end if;
  if v_ia is null then
    raise exception 'invalid_input: Nome da IA é obrigatório' using errcode = '22023';
  end if;
  if length(v_ia) > 60 then
    raise exception 'invalid_input: Nome da IA passa de 60 caracteres' using errcode = '22023';
  end if;

  if p_profile is null or jsonb_typeof(p_profile) <> 'object' then
    raise exception 'invalid_input: o perfil precisa ser um objeto' using errcode = '22023';
  end if;
  for v_chave in select jsonb_object_keys(p_profile) loop
    if not (v_chave = any (v_permitidas)) then
      raise exception 'invalid_input: campo desconhecido (%)', v_chave using errcode = '22023';
    end if;
    if jsonb_typeof(p_profile -> v_chave) not in ('string', 'null') then
      raise exception 'invalid_input: % precisa ser texto', v_chave using errcode = '22023';
    end if;
  end loop;

  v_role          := nullif(btrim(coalesce(p_profile ->> 'role', '')), '');
  v_products      := nullif(btrim(coalesce(p_profile ->> 'products', '')), '');
  v_differentials := nullif(btrim(coalesce(p_profile ->> 'differentials', '')), '');
  v_conversion    := coalesce(nullif(btrim(coalesce(p_profile ->> 'conversion_action', '')), ''), 'passar_para_equipe');
  v_tone          := nullif(btrim(coalesce(p_profile ->> 'tone', '')), '');
  v_personality   := nullif(btrim(coalesce(p_profile ->> 'personality', '')), '');
  v_never_say     := nullif(btrim(coalesce(p_profile ->> 'never_say', '')), '');

  if v_role is not null and length(v_role) > 80 then
    raise exception 'invalid_input: Cargo passa de 80 caracteres' using errcode = '22023';
  end if;
  if v_products is null then
    raise exception 'invalid_input: O que você vende é obrigatório' using errcode = '22023';
  end if;
  if length(v_products) > 2000 then
    raise exception 'invalid_input: O que você vende passa de 2000 caracteres' using errcode = '22023';
  end if;
  if v_differentials is null then
    raise exception 'invalid_input: Por que escolher vocês é obrigatório' using errcode = '22023';
  end if;
  if length(v_differentials) > 2000 then
    raise exception 'invalid_input: Por que escolher vocês passa de 2000 caracteres' using errcode = '22023';
  end if;
  if v_conversion not in ('passar_para_equipe', 'enviar_proposta', 'qualificar_lead') then
    raise exception 'invalid_input: Quando o cliente quiser comprar tem valor desconhecido (%)', v_conversion using errcode = '22023';
  end if;
  if v_tone is null then
    raise exception 'invalid_input: Tom de voz é obrigatório' using errcode = '22023';
  end if;
  if v_tone not in ('formal', 'consultivo', 'descontraido') then
    raise exception 'invalid_input: Tom de voz tem valor desconhecido (%)', v_tone using errcode = '22023';
  end if;
  if v_personality is not null and length(v_personality) > 500 then
    raise exception 'invalid_input: Personalidade passa de 500 caracteres' using errcode = '22023';
  end if;
  if v_never_say is not null and length(v_never_say) > 500 then
    raise exception 'invalid_input: Palavras que ela nunca usa passa de 500 caracteres' using errcode = '22023';
  end if;

  update public.nina_settings ns
     set company_name  = v_empresa,
         sdr_name      = v_ia,
         agent_profile = jsonb_strip_nulls(jsonb_build_object(
           'role', v_role,
           'products', v_products,
           'differentials', v_differentials,
           'conversion_action', v_conversion,
           'tone', v_tone,
           'personality', v_personality,
           'never_say', v_never_say
         )),
         updated_at    = now()
   where ns.tenant_id = p_tenant_id;

  if not found then
    raise exception 'settings_not_found' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.save_agent_profile(uuid, text, text, jsonb) from public, anon;
grant execute on function public.save_agent_profile(uuid, text, text, jsonb) to authenticated;

comment on function public.save_agent_profile(uuid, text, text, jsonb) is
  'D17.2. Grava company_name, sdr_name e agent_profile do tenant num UPDATE so. Exige pode_configurar; '
  'senao 42501 forbidden. Campo invalido: 22023 invalid_input com a frase do campo. Sem linha: P0002. '
  'conversion_action ausente = passar_para_equipe. Nao toca system_prompt_override. Devolve void.';
