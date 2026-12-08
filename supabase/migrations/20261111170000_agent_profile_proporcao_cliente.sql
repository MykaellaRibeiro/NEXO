-- ============================================================================
-- Item 21 "quanto o cliente fala" (decisão do tech lead, 11/11)
-- agent_profile ganha a chave `proporcao_cliente` (inteiro 1–9, padrão 7):
-- de cada 10 partes da conversa, quantas são do cliente. A generate-prompt
-- transforma o número em instrução no prompt gerado; o orquestrador não muda.
-- ============================================================================
-- NÃO É ADITIVA: SUBSTITUI save_agent_profile(uuid, text, text, jsonb).
-- Definição anterior = 20261106235000_d17_2_agent_profile.sql:83-197 (conferida
-- no banco antes desta: md5(prosrc) 90d246b53159c6eb5a2403cd2ac8797a igual ao
-- arquivo). Mudança: a chave nova na lista, aceita só número inteiro 1..9 ou
-- null; ausente/null grava 7 (como conversion_action ausente grava o padrão).
-- Assinatura, SECURITY DEFINER, search_path, pode_configurar, erros e grants
-- iguais. Quem já salvou antes fica sem a chave até salvar de novo (o leitor
-- trata ausente = 7). Coluna, view e dados existentes: não mudam.
-- ============================================================================

comment on column public.nina_settings.agent_profile is
  'Passo 2 do onboarding (D17.2). Chaves: role, products, differentials, conversion_action, tone, personality, never_say, proporcao_cliente (inteiro 1-9, padrão 7; item 21). Escrito so por save_agent_profile. Vazio ({}) para quem nunca salvou.';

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
  v_permitidas constant text[] := array['role', 'products', 'differentials', 'conversion_action', 'tone', 'personality', 'never_say', 'proporcao_cliente'];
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
  'D17.2 + item 21. Grava company_name, sdr_name e agent_profile do tenant num UPDATE so. Exige pode_configurar; '
  'senao 42501 forbidden. Campo invalido: 22023 invalid_input com a frase do campo. Sem linha: P0002. '
  'conversion_action ausente = passar_para_equipe; proporcao_cliente ausente = 7 (inteiro 1-9). Nao toca system_prompt_override. Devolve void.';
