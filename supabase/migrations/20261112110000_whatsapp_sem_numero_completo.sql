-- Codex R5 item 14, parte 2 (OK do tech lead, 12/11): `whatsapp_number` e
-- `whatsapp_phone_number_id` COMPLETOS deixam de sair para a API.
--   1. `nina_settings_public` recriada SEM as duas colunas (o resto igual, na mesma ordem:
--      `whatsapp_conectado`, `tem_whatsapp_phone_number_id` e `whatsapp_numero_final` — este
--      só para owner/admin — continuam). Tirar coluna de view exige drop + create; grants e
--      comentário são refeitos aqui.
--   2. revoke do SELECT de `authenticated` nas duas colunas da tabela. O UPDATE por coluna
--      fica como estava (não foi pedido); `whatsapp_business_account_id` fica (o assistente
--      ainda lê e regrava).
--
-- Conferido antes (12/11):
--   - o site publicado (nexoatt.lovable.app, publicado ~11:48 com 247da02) não pede as duas
--     colunas: assistente e Configurações > WhatsApp como qa (owner) e qa2 (agent), 0 leituras
--     com elas; 0 dos 67 JS baixados as citam;
--   - src/: 0 leituras (só texto estático em SystemRoadmap.tsx e os tipos gerados);
--   - nenhuma Edge lê a view; a única função que a lê (`atendimento_diario_ia`, INVOKER) usa
--     só `timezone`; nenhuma view depende dela. Edges e RPCs DEFINER leem a TABELA com
--     service_role/dono e não são afetadas.
--
-- Backup da view de antes: a definição está em 20261112010000_whatsapp_campos_prontos.sql (md5
-- do pg_get_viewdef no banco em 12/11: 862b066573ee165fb6df943324a96d7c, 48 colunas,
-- security_invoker=false). Para voltar: recriar a view daquela migration (drop + create +
-- grants + comentário) e `grant select (whatsapp_number, whatsapp_phone_number_id) on
-- public.nina_settings to authenticated`.
create temp table _comentario_da_view on commit drop as
  select obj_description('public.nina_settings_public'::regclass, 'pg_class') c;

drop view public.nina_settings_public;

create view public.nina_settings_public with (security_invoker = false) as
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
    agent_profile,
    agent_tested_at,
    whatsapp_connected_at,
    tem_whatsapp_phone_number_id,
    CASE WHEN has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]) THEN whatsapp_numero_final END AS whatsapp_numero_final
   FROM nina_settings
  WHERE is_tenant_member(tenant_id);

-- Grants iguais aos de antes: authenticated SELECT/REFERENCES/TRIGGER, service_role tudo, anon nada.
revoke all on public.nina_settings_public from public, anon;
grant select, references, trigger on public.nina_settings_public to authenticated;
grant all on public.nina_settings_public to service_role;

do $$
begin
  execute format('comment on view public.nina_settings_public is %L',
    coalesce((select c from _comentario_da_view), '')
    || ' 12/11 (Codex R5 item 14): sem whatsapp_number e whatsapp_phone_number_id completos; a tela usa whatsapp_numero_final (owner/admin) e tem_whatsapp_phone_number_id.');
end $$;

revoke select (whatsapp_number, whatsapp_phone_number_id) on public.nina_settings from authenticated;
