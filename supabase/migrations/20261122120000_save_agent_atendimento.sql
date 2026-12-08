-- e55b (22/11): os 8 campos opcionais do atendimento na tela do gerador de prompt do front de
-- hoje (Configurações > IA, PromptGeneratorSheet), que não salva o resto do perfil.
--
--   1. validar_atendimento(jsonb) → jsonb: as regras das 8 chaves (contrato e55), copiadas da
--      save_agent_profile de 20261118200000 sem mudar ordem nem frase. Devolve só as chaves
--      preenchidas, sem espaço nas pontas; link só com quem_agenda = 'link'. Interna: sem grant.
--   2. save_agent_profile passa a chamar a validar_atendimento no mesmo ponto onde estavam as
--      regras. Comportamento igual: supabase/tests/save_agent_profile_igual.sql (44 entradas,
--      aceitas e recusadas, mesmas mensagens; esperado capturado da função de antes).
--   3. save_agent_atendimento(p_tenant_id, p_atendimento): grava SÓ as 8 chaves no agent_profile
--      (as 8 saem e entram as validadas; chave vazia ou ausente = fora). O resto do perfil fica.
--      Mesma permissão da save_agent_profile (pode_configurar: owner/admin da empresa, ou
--      service_role). DEFINER, roda como quem chamou pela API (authenticated).
--      Teste: supabase/tests/save_agent_atendimento.sql
--
-- Corpo da save_agent_profile: cópia do pg_get_functiondef no ar em 22/11 (md5 14485445…),
-- mudando só o marcado com e55b.

create or replace function public.validar_atendimento(p jsonb)
 returns jsonb
 language plpgsql
 immutable
 set search_path to ''
as $function$
declare
  v_chave text;
  v_quem_agenda text;
  v_link text;
  v_urg_quando text;
  v_urg_acao text;
  v_antigo_reconhecer text;
  v_antigo_tratar text;
  v_endereco text;
  v_pagamento text;
begin
  -- Tipo das 8 chaves (a save_agent_profile já conferiu o tipo de todas antes de chegar aqui,
  -- na ordem dela; esta volta só vale para a save_agent_atendimento).
  foreach v_chave in array array['quem_agenda','link_agendamento','urgencia_quando','urgencia_acao','cliente_antigo_reconhecer','cliente_antigo_tratar','endereco','formas_pagamento'] loop
    if jsonb_typeof(p -> v_chave) not in ('string', 'null') then
      raise exception 'invalid_input: % precisa ser texto', v_chave using errcode = '22023';
    end if;
  end loop;

  v_quem_agenda       := nullif(btrim(coalesce(p ->> 'quem_agenda', '')), '');
  v_link              := nullif(btrim(coalesce(p ->> 'link_agendamento', '')), '');
  v_urg_quando        := nullif(btrim(coalesce(p ->> 'urgencia_quando', '')), '');
  v_urg_acao          := nullif(btrim(coalesce(p ->> 'urgencia_acao', '')), '');
  v_antigo_reconhecer := nullif(btrim(coalesce(p ->> 'cliente_antigo_reconhecer', '')), '');
  v_antigo_tratar     := nullif(btrim(coalesce(p ->> 'cliente_antigo_tratar', '')), '');
  v_endereco          := nullif(btrim(coalesce(p ->> 'endereco', '')), '');
  v_pagamento         := nullif(btrim(coalesce(p ->> 'formas_pagamento', '')), '');

  -- Regras copiadas da save_agent_profile de 20261118200000, mesma ordem e mesmas frases.
  if v_quem_agenda is not null and v_quem_agenda not in ('equipe', 'link') then
    raise exception 'invalid_input: Quem marca o horário tem valor desconhecido (%)', v_quem_agenda using errcode = '22023';
  end if;
  if v_quem_agenda = 'link' then
    if v_link is null then
      raise exception 'invalid_input: Link de agendamento é obrigatório quando o cliente marca pelo link' using errcode = '22023';
    end if;
    if length(v_link) > 300 then
      raise exception 'invalid_input: Link de agendamento passa de 300 caracteres' using errcode = '22023';
    end if;
    if v_link !~ '^https://[^[:space:]/]+\.[^[:space:]]+$' then
      raise exception 'invalid_input: Link de agendamento precisa começar com https://' using errcode = '22023';
    end if;
  else
    v_link := null; -- link só vale com quem_agenda = 'link'
  end if;
  if v_urg_quando is not null and length(v_urg_quando) > 500 then
    raise exception 'invalid_input: O que é urgente passa de 500 caracteres' using errcode = '22023';
  end if;
  if v_urg_acao is not null and length(v_urg_acao) > 500 then
    raise exception 'invalid_input: O que fazer no caso urgente passa de 500 caracteres' using errcode = '22023';
  end if;
  if v_antigo_reconhecer is not null and length(v_antigo_reconhecer) > 500 then
    raise exception 'invalid_input: Como reconhecer o cliente antigo passa de 500 caracteres' using errcode = '22023';
  end if;
  if v_antigo_tratar is not null and length(v_antigo_tratar) > 500 then
    raise exception 'invalid_input: Como tratar o cliente antigo passa de 500 caracteres' using errcode = '22023';
  end if;
  if v_endereco is not null and length(v_endereco) > 300 then
    raise exception 'invalid_input: Endereço passa de 300 caracteres' using errcode = '22023';
  end if;
  if v_pagamento is not null and length(v_pagamento) > 300 then
    raise exception 'invalid_input: Formas de pagamento passa de 300 caracteres' using errcode = '22023';
  end if;

  return jsonb_strip_nulls(jsonb_build_object(
    'quem_agenda', v_quem_agenda,
    'link_agendamento', v_link,
    'urgencia_quando', v_urg_quando,
    'urgencia_acao', v_urg_acao,
    'cliente_antigo_reconhecer', v_antigo_reconhecer,
    'cliente_antigo_tratar', v_antigo_tratar,
    'endereco', v_endereco,
    'formas_pagamento', v_pagamento
  ));
end;
$function$;

CREATE OR REPLACE FUNCTION public.save_agent_profile(p_tenant_id uuid, p_company_name text, p_sdr_name text, p_profile jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_permitidas constant text[] := array['role', 'products', 'differentials', 'conversion_action', 'tone', 'personality', 'never_say', 'proporcao_cliente',
    'quem_agenda', 'link_agendamento', 'urgencia_quando', 'urgencia_acao', 'cliente_antigo_reconhecer', 'cliente_antigo_tratar', 'endereco', 'formas_pagamento'];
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
  v_proporcao numeric;
  v_atendimento jsonb; -- e55b: as 8 chaves do atendimento, validadas por validar_atendimento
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
    if v_chave = 'proporcao_cliente' then
      continue; -- número, conferido abaixo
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

  -- item 21: ausente ou null = 7; senão só número inteiro de 1 a 9 (texto "7" não vale)
  if jsonb_typeof(p_profile -> 'proporcao_cliente') = 'number' then
    v_proporcao := (p_profile ->> 'proporcao_cliente')::numeric;
  elsif coalesce(jsonb_typeof(p_profile -> 'proporcao_cliente'), 'null') = 'null' then
    v_proporcao := 7;
  end if;
  if v_proporcao is null or v_proporcao <> trunc(v_proporcao) or v_proporcao not between 1 and 9 then
    raise exception 'invalid_input: Quanto o cliente fala precisa ser um número inteiro de 1 a 9' using errcode = '22023';
  end if;

  -- e55: campos opcionais do atendimento. A Nina não agenda: só equipe ou link.
  -- e55b (22/11): as regras das 8 chaves moram em validar_atendimento (a mesma da
  -- save_agent_atendimento), no mesmo ponto e na mesma ordem de antes.
  v_atendimento := public.validar_atendimento(p_profile);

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
           'never_say', v_never_say,
           'proporcao_cliente', v_proporcao::int
         )) || v_atendimento,
         updated_at    = now()
   where ns.tenant_id = p_tenant_id;

  if not found then
    raise exception 'settings_not_found' using errcode = 'P0002';
  end if;
end;
$function$;

create or replace function public.save_agent_atendimento(p_tenant_id uuid, p_atendimento jsonb)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_oito constant text[] := array['quem_agenda','link_agendamento','urgencia_quando','urgencia_acao','cliente_antigo_reconhecer','cliente_antigo_tratar','endereco','formas_pagamento'];
  v_chave text;
  v_atendimento jsonb;
begin
  if p_tenant_id is null or not public.pode_configurar(p_tenant_id, auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_atendimento is null or jsonb_typeof(p_atendimento) <> 'object' then
    raise exception 'invalid_input: o atendimento precisa ser um objeto' using errcode = '22023';
  end if;
  for v_chave in select jsonb_object_keys(p_atendimento) loop
    if not (v_chave = any (v_oito)) then
      raise exception 'invalid_input: campo desconhecido (%)', v_chave using errcode = '22023';
    end if;
  end loop;

  v_atendimento := public.validar_atendimento(p_atendimento);

  -- Só as 8 chaves: saem todas e entram as validadas (vazia = fora). O resto do perfil
  -- (role, products, tone, proporcao_cliente...) fica como está.
  update public.nina_settings ns
     set agent_profile = (coalesce(ns.agent_profile, '{}'::jsonb) - v_oito) || v_atendimento,
         updated_at    = now()
   where ns.tenant_id = p_tenant_id;

  if not found then
    raise exception 'settings_not_found' using errcode = 'P0002';
  end if;
end;
$function$;

revoke all on function public.validar_atendimento(jsonb) from public, anon, authenticated;
revoke all on function public.save_agent_atendimento(uuid, jsonb) from public, anon;
grant execute on function public.save_agent_atendimento(uuid, jsonb) to authenticated, service_role;
