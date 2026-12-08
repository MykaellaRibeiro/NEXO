-- ============================================================================
-- e55 parte 2 (tech lead, 18/11): agent_profile ganha 8 chaves OPCIONAIS do
-- atendimento, que o modelo não tem onde buscar. A IA funciona sem nenhuma delas;
-- as perguntas de qualificação e o horário (nina_business_hours) não mudam.
--   quem_agenda                'equipe' | 'link'  (ausente = equipe; a Nina NÃO agenda,
--                                                  AGENTS.md regra 12: 'ia' é recusado)
--   link_agendamento           https://…, até 300; obrigatório com quem_agenda = 'link';
--                                                  com 'equipe' ou ausente NÃO é gravado
--   urgencia_quando            até 500  (o que é caso urgente)
--   urgencia_acao              até 500  (o que fazer)
--   cliente_antigo_reconhecer  até 500
--   cliente_antigo_tratar      até 500
--   endereco                   até 300
--   formas_pagamento           até 300
-- Texto vazio ou só espaço = ausente (jsonb_strip_nulls), como as chaves de antes.
-- ============================================================================
-- NÃO É ADITIVA: SUBSTITUI save_agent_profile(uuid, text, text, jsonb).
-- Definição anterior = 20261111170000_agent_profile_proporcao_cliente.sql (conferida
-- no banco antes desta, 18/11: corpo igual ao arquivo; md5(prosrc)
-- 9c9d0f941ccea076be97a2dff31c6de0). Mudança: as 8 chaves na lista, as regras
-- acima e as 8 no jsonb_build_object. Assinatura, SECURITY DEFINER, search_path,
-- pode_configurar, erros de antes e grants: iguais. Coluna, view e dados
-- existentes não mudam (hoje agent_profile = {} nas 16 empresas).
-- Para voltar: reaplicar a função de 20261111170000 (quem salvou com as chaves
-- novas fica com elas no JSON; a generate-prompt de antes não as lê).
-- ============================================================================

comment on column public.nina_settings.agent_profile is
  'Passo 2 do onboarding (D17.2). Chaves: role, products, differentials, conversion_action, tone, personality, never_say, proporcao_cliente (inteiro 1-9, padrão 7; item 21); opcionais do atendimento (e55): quem_agenda (equipe|link), link_agendamento, urgencia_quando, urgencia_acao, cliente_antigo_reconhecer, cliente_antigo_tratar, endereco, formas_pagamento. Escrito so por save_agent_profile. Vazio ({}) para quem nunca salvou.';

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
  v_quem_agenda text;
  v_link text;
  v_urg_quando text;
  v_urg_acao text;
  v_antigo_reconhecer text;
  v_antigo_tratar text;
  v_endereco text;
  v_pagamento text;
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
  v_quem_agenda       := nullif(btrim(coalesce(p_profile ->> 'quem_agenda', '')), '');
  v_link              := nullif(btrim(coalesce(p_profile ->> 'link_agendamento', '')), '');
  v_urg_quando        := nullif(btrim(coalesce(p_profile ->> 'urgencia_quando', '')), '');
  v_urg_acao          := nullif(btrim(coalesce(p_profile ->> 'urgencia_acao', '')), '');
  v_antigo_reconhecer := nullif(btrim(coalesce(p_profile ->> 'cliente_antigo_reconhecer', '')), '');
  v_antigo_tratar     := nullif(btrim(coalesce(p_profile ->> 'cliente_antigo_tratar', '')), '');
  v_endereco          := nullif(btrim(coalesce(p_profile ->> 'endereco', '')), '');
  v_pagamento         := nullif(btrim(coalesce(p_profile ->> 'formas_pagamento', '')), '');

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
           'proporcao_cliente', v_proporcao::int,
           'quem_agenda', v_quem_agenda,
           'link_agendamento', v_link,
           'urgencia_quando', v_urg_quando,
           'urgencia_acao', v_urg_acao,
           'cliente_antigo_reconhecer', v_antigo_reconhecer,
           'cliente_antigo_tratar', v_antigo_tratar,
           'endereco', v_endereco,
           'formas_pagamento', v_pagamento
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
  'D17.2 + item 21 + e55. Grava company_name, sdr_name e agent_profile do tenant num UPDATE so. Exige pode_configurar; '
  'senao 42501 forbidden. Campo invalido: 22023 invalid_input com a frase do campo. Sem linha: P0002. '
  'conversion_action ausente = passar_para_equipe; proporcao_cliente ausente = 7 (inteiro 1-9). '
  'e55: 8 chaves opcionais do atendimento; quem_agenda so equipe|link (a Nina nao agenda); link_agendamento https e so com link. '
  'Nao toca system_prompt_override. Devolve void.';
