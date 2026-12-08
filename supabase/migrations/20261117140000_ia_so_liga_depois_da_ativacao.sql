-- ============================================================================
-- F181 · a IA só liga depois da conferência (decisão do tech lead, 17/11: a + b)
-- ============================================================================
-- ANTES: empresa nova nascia com a IA LIGADA (seed_tenant_defaults gravava
-- is_active = true e auto_response_enabled vinha do default true), e
-- set_ai_paused(false) ligava qualquer empresa com prompt salvo, mesmo sem nunca
-- ter passado pela conferência do activate_agent (onboarding_pendencias).
--
-- AGORA:
--   * nina_settings.ativada_em (timestamptz, nula) = quando a IA passou pela
--     conferência. Só o activate_agent grava (now(), toda vez que passa).
--   * seed de empresa nova: is_active = false e auto_response_enabled = false.
--   * set_ai_paused(false) com ativada_em nula recusa: 22023
--     'ia_nunca_ativada: ...' (antes do sem_prompt). Pausar continua sempre
--     liberado.
--   * nina_settings_public ganha ativada_em no fim (a tela le o estado da IA
--     por ela); na tabela, sem grant para authenticated.
--   * retroativo: ativada_em = now() para empresa com IA ligada hoje
--     (is_active = true) OU onboarding_completed_at preenchido. Em 17/11, antes
--     de aplicar: as 16 linhas de nina_settings (todas as empresas) entram;
--     nenhuma empresa com IA ligada fica sem marca.
--
-- CHAMADORES (17/11, main, front/D04, Edges, scripts, RUNBOOK-VIRADA):
--   set_ai_paused: AiPauseToggle.tsx:73 (main) e api.pausarIa (front/D04,
--     api.ts:4875) — ligar de empresa sem marca passa a receber 22023
--     ia_nunca_ativada (pausaDaIA.ts só traduz sem_prompt: cai na frase genérica
--     até o front mapear). RUNBOOK-VIRADA passo 12 liga pelo interruptor: as 5
--     migradas (id-16, 2b166c9e, a8fdec38, 1d92cc66, id-38) têm onboarding_completed_at (scripts/migracao/contas/main.ts:157),
--     então ficam marcadas pelo retroativo.
--   activate_agent: api.activateAgent (main e front/D04, api.ts:4650), usado só
--     por PassoTestar.tsx:99 (front/D04). Contrato de retorno igual.
--   Edges: nenhuma chama as duas RPCs.
--   FORA DESTA MIGRATION (§8 181): authenticated tem UPDATE direto em
--     nina_settings.is_active/auto_response_enabled, e o OnboardingWizard do
--     front no ar (main, OnboardingWizard.tsx:740) liga a IA por ali, sem
--     activate_agent e sem ativada_em.
--
-- BACKUP (md5 do prosrc no banco antes desta migration):
--   set_ai_paused        d3310b9e829586accedaa5fa1d02bbdb (= 20261110190000)
--   activate_agent       a03805c69e69d5bab5e80de3264200d0 (= 20261106235500)
--   seed_tenant_defaults 960f2283e05cb6112e8ce43ab81b5939 (= 20261106233000)
-- Para voltar: reaplicar as três definições dessas migrations e
--   alter table public.nina_settings drop column ativada_em;
-- ============================================================================

-- 1 · a marca
alter table public.nina_settings add column ativada_em timestamptz null;

comment on column public.nina_settings.ativada_em is
  'F181 (17/11): quando a IA passou pela conferencia do activate_agent. Nula = nunca ativada: set_ai_paused(false) recusa com ia_nunca_ativada.';

-- 2 · retroativo: IA ligada hoje OU onboarding concluído
update public.nina_settings ns
   set ativada_em = now()
  from public.tenants t
 where t.id = ns.tenant_id
   and ns.ativada_em is null
   and (ns.is_active = true or t.onboarding_completed_at is not null);

-- 3 · seed: empresa nova nasce com a IA desligada (só o bloco 2.1 muda)
CREATE OR REPLACE FUNCTION public.seed_tenant_defaults(_tenant_id uuid, _user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF _tenant_id IS NULL THEN
    RETURN;
  END IF;

  IF _user_id IS NULL THEN
    RAISE NOTICE '[seed_tenant_defaults] tenant % PULADO: sem dono (created_by nulo e nenhum tenant_members). Confira docs/testes/verifica-seed.sql', _tenant_id;
    RETURN;
  END IF;

  -- 2.1 settings do tenant. F181 (17/11): IA DESLIGADA ate o activate_agent.
  IF NOT EXISTS (SELECT 1 FROM public.nina_settings WHERE tenant_id = _tenant_id) THEN
    INSERT INTO public.nina_settings (tenant_id, user_id, is_active, auto_response_enabled, whatsapp_verify_token)
    VALUES (_tenant_id, _user_id, false, false, encode(extensions.gen_random_bytes(24), 'hex'));
  END IF;

  -- 2.2 estagios do Kanban (D20: com `kind`)
  IF NOT EXISTS (
    SELECT 1 FROM public.pipeline_stages
     WHERE tenant_id = _tenant_id AND is_active = true
  ) THEN
    INSERT INTO public.pipeline_stages
      (tenant_id, user_id, title, color, position, is_system, is_active, is_ai_managed, ai_trigger_criteria, kind)
    VALUES
      (_tenant_id, _user_id, 'Novos Leads',     'border-blue-500',   0,   false, true, false,
       'Estágio inicial - todo novo contato começa aqui automaticamente', 'open'),
      (_tenant_id, _user_id, 'Em Qualificação', 'border-yellow-500', 1,   false, true, true,
       'Mover quando: lead responde mensagens, demonstra interesse inicial, faz perguntas sobre produto/serviço, ou menciona necessidade/problema que podemos resolver', 'open'),
      (_tenant_id, _user_id, 'Oportunidade',    'border-purple-500', 2,   false, true, true,
       'Mover quando: lead demonstra intenção de compra, pede preços/propostas/orçamentos, agenda reunião ou demonstração, ou confirma interesse em fechar negócio', 'open'),
      (_tenant_id, _user_id, 'Fechamento',      'border-orange-500', 3,   false, true, false,
       'Negociação final - requer intervenção humana para fechar o deal', 'open'),
      (_tenant_id, _user_id, 'Ganho',           'border-green-500',  100, true,  true, false,
       'Deal fechado com sucesso - cliente confirmou compra', 'won'),
      (_tenant_id, _user_id, 'Perdido',         'border-red-500',    101, true,  true, false,
       'Deal perdido - cliente desistiu ou escolheu concorrente', 'lost');
  END IF;

  -- 2.3 motivos de perda de fabrica (D21: + `contato_apagado`, inativo)
  INSERT INTO public.deal_lost_reasons (tenant_id, label, system_key, position, is_active)
  VALUES
    (_tenant_id, 'Sem resposta',    'sem_resposta',    0,  true),
    (_tenant_id, 'Sem interesse',   'sem_interesse',   1,  true),
    (_tenant_id, 'Contato apagado', 'contato_apagado', 99, false)
  ON CONFLICT (tenant_id, system_key) DO NOTHING;

  -- 2.4 horario por dia: os 7 dias sempre, seg-sex 09-18 aberto, sabado e
  -- domingo fechados.
  INSERT INTO public.nina_business_hours (tenant_id, weekday, opens_at, closes_at, is_closed)
  SELECT _tenant_id,
         d.weekday,
         CASE WHEN d.weekday BETWEEN 1 AND 5 THEN TIME '09:00' END,
         CASE WHEN d.weekday BETWEEN 1 AND 5 THEN TIME '18:00' END,
         NOT (d.weekday BETWEEN 1 AND 5)
  FROM generate_series(0, 6) AS d(weekday)
  ON CONFLICT (tenant_id, weekday) DO NOTHING;
END;
$function$;

-- 4 · activate_agent: grava a marca quando passa (o resto igual a 20261106235500)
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
         ativada_em = now(),  -- F181: passou pela conferencia
         updated_at = now()
   where ns.tenant_id = p_tenant_id;

  return v_quando;
end;
$$;

-- 5 · set_ai_paused: ligar exige a marca (o resto igual a 20261110190000)
create or replace function public.set_ai_paused(p_tenant_id uuid, p_paused boolean)
 returns json
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_is_active  boolean;
  v_updated_at timestamptz;
  v_tem_prompt boolean;
  v_ativada    boolean;
begin
  -- `p_paused` nulo gravaria is_active = null, que o orquestrador le como pausa.
  if p_paused is null then
    raise exception 'p_paused nao pode ser nulo' using errcode = '22004';
  end if;
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception 'papel_negado: so owner ou admin pausa a IA' using errcode = '42501';
  end if;

  -- Ligar exige a IA ja ativada pela conferencia (F181) e prompt salvo. `for
  -- update`: o que foi conferido e o da linha que o UPDATE abaixo grava.
  -- Pausar nunca e recusado aqui.
  if not p_paused then
    select ns.ativada_em is not null,
           ns.system_prompt_override is not null and btrim(ns.system_prompt_override) <> ''
      into v_ativada, v_tem_prompt
      from public.nina_settings ns
     where ns.tenant_id = p_tenant_id
       for update;
    if not found then
      raise exception 'nina_settings inexistente para o tenant %', p_tenant_id
        using errcode = 'P0002';
    end if;
    if not v_ativada then
      raise exception 'ia_nunca_ativada: a IA desta empresa ainda nao passou pela ativacao' using errcode = '22023';
    end if;
    if not v_tem_prompt then
      raise exception 'sem_prompt: a empresa nao tem prompt salvo' using errcode = '22023';
    end if;
  end if;

  update public.nina_settings
     set is_active             = not p_paused,
         -- Pausar nao mexe aqui; ligar liga a resposta automatica junto.
         auto_response_enabled = case when p_paused then auto_response_enabled else true end,
         updated_at            = now()
   where tenant_id = p_tenant_id
  returning is_active, updated_at
       into v_is_active, v_updated_at;

  if not found then
    raise exception 'nina_settings inexistente para o tenant %', p_tenant_id
      using errcode = 'P0002';
  end if;

  return json_build_object(
    'tenant_id',  p_tenant_id,
    'ai_paused',  not v_is_active,
    'updated_at', v_updated_at
  );
end;
$function$;

-- 6 · a tela le a marca pela view (o front le o estado da IA por ela: api.fetchEstadoDaIa).
--     Mesma definicao de 20261113200000 + ativada_em no fim; grants iguais.
create or replace view public.nina_settings_public with (security_invoker = false) as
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
    CASE WHEN has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]) THEN whatsapp_numero_final END AS whatsapp_numero_final,
    whatsapp_provider = 'cloud_api'::whatsapp_provider AND COALESCE(whatsapp_phone_number_id, ''::text) <> ''::text AND COALESCE(whatsapp_access_token, ''::text) <> ''::text AS whatsapp_api_oficial,
    ativada_em
   FROM nina_settings
  WHERE is_tenant_member(tenant_id);

revoke all on public.nina_settings_public from public, anon, authenticated;
grant select on public.nina_settings_public to authenticated;

-- create or replace mantém o ACL; repetido para a cadeia ficar explícita.
revoke all on function public.set_ai_paused(uuid, boolean) from public, anon;
grant execute on function public.set_ai_paused(uuid, boolean) to authenticated, service_role;
revoke all on function public.activate_agent(uuid) from public, anon;
grant execute on function public.activate_agent(uuid) to authenticated;
