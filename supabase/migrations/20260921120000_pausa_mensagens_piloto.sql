-- ============================================================================
-- B1 — colunas de pausa/mensagens, view e RPCs de config.
--
-- ESTA MIGRATION NAO MUDA O COMPORTAMENTO DE NENHUM TENANT.
-- As cinco colunas novas nascem NULL, sem default. NULL e o contrato de "faz o
-- que fazia antes": quem le tem que tratar ausencia como "nao ha mensagem
-- configurada", nao como "mensagem vazia".
--
-- O QUE NAO SE CRIA AQUI, DE PROPOSITO (inventario B0.1):
--   - `ai_paused`: a pausa da IA ja e `nina_settings.is_active`, lida em
--     nina-orchestrator/index.ts:203. Uma segunda chave seria o segundo escritor
--     da mesma banda.
--   - `business_hours` / `timezone`: ja existem em `nina_business_hours`
--     (20260917120000, uma linha por dia por tenant) e `nina_settings.timezone`.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- (a) nina_settings: as tres colunas de configuracao do cliente.
--
-- SEM DEFAULT E SEM NOT NULL. Um `DEFAULT ''` aqui seria o bug que o inventario
-- apontou: texto vazio nao se distingue de "nao configurado", e quem ler isso
-- como mensagem valida cala ou polui a conversa dos nove tenants de uma vez.
-- ----------------------------------------------------------------------------
alter table public.nina_settings
  add column if not exists off_hours_message text,
  add column if not exists handoff_message text,
  add column if not exists qualification_questions jsonb;


-- ----------------------------------------------------------------------------
-- (b) conversations: carimbos de "ja avisei este lead".
--
-- Nullable por natureza: NULL significa "ainda nao aconteceu nesta conversa".
-- Nenhum caminho de hoje le estas colunas — elas ficam disponiveis para o passo
-- que for usa-las.
-- ----------------------------------------------------------------------------
alter table public.conversations
  add column if not exists ai_intro_sent_at timestamptz,
  add column if not exists off_hours_notified_at timestamptz;


-- ----------------------------------------------------------------------------
-- (c) nina_settings_public: as MESMAS 38 colunas, na MESMA ordem, + 2 no fim.
--
-- `create or replace view` so aceita colunas acrescentadas NO FIM e com os
-- mesmos nome/ordem/tipo nas anteriores — por isso a lista abaixo e copia literal
-- do `pg_get_viewdef` de antes desta migration. Se alguem trocar a ordem, o
-- `replace` falha e a migration inteira volta atras; isso e a rede, nao um risco.
--
-- `security_invoker = true` e repetido porque a view ja era assim: sem ele, a
-- view passaria a rodar com os direitos do dono e a RLS de `nina_settings`
-- deixaria de valer para quem consulta.
--
-- NAO ENTRAM AQUI, e isso e o ponto da view existir: zapi_token,
-- zapi_client_token, whatsapp_access_token, whatsapp_verify_token,
-- elevenlabs_api_key, meta_access_token, meta_ad_account_id, evolution_api_key,
-- evolution_webhook_secret, system_prompt_override, test_system_prompt.
-- `qualification_questions` tambem fica de fora, conforme o passo.
-- ----------------------------------------------------------------------------
create or replace view public.nina_settings_public
with (security_invoker = true) as
  select
    id,
    tenant_id,
    user_id,
    is_active,
    auto_response_enabled,
    adaptive_response_enabled,
    message_breaking_enabled,
    response_delay_min,
    response_delay_max,
    timezone,
    business_hours_start,
    business_hours_end,
    business_days,
    async_booking_enabled,
    route_all_to_receiver_enabled,
    company_name,
    sdr_name,
    ai_model_mode,
    audio_response_enabled,
    ai_scheduling_enabled,
    whatsapp_provider,
    whatsapp_phone_number_id,
    whatsapp_business_account_id,
    zapi_instance_id,
    zapi_webhook_url,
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
    handoff_message
  from nina_settings
  where is_tenant_member(tenant_id);


-- ----------------------------------------------------------------------------
-- (d) set_ai_paused — pausar/despausar a IA do tenant da sessao.
--
-- SECURITY DEFINER: ESTA FUNCAO BYPASSA A RLS DE `nina_settings`. O isolamento
-- dela nao e a policy, e o `where tenant_id = v_tenant_id` do UPDATE mais a
-- checagem de papel logo acima. Por isso ela NAO aceita tenant_id como
-- argumento: o unico tenant que ela sabe escrever e o da sessao.
--
-- A resolucao do tenant reusa o caminho que o resto do app ja usa
-- (`current_tenant_id()`), e o papel reusa `has_tenant_role`, que e literalmente
-- a expressao da policy vigente de `nina_settings`. Nao ha segunda regra de
-- "quem e o meu tenant" neste banco.
--
-- O retorno inclui `tenant_id` de proposito: o front compara com o tenant que a
-- tela esta mostrando. No dia em que `current_tenant_id()` divergir do seletor
-- da tela, isso aparece na resposta em vez de virar escrita silenciosa no tenant
-- errado.
-- ----------------------------------------------------------------------------
create or replace function public.set_ai_paused(p_paused boolean)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant_id  uuid;
  v_is_active  boolean;
  v_updated_at timestamptz;
begin
  -- Falha fechada antes de qualquer escrita. `p_paused` nulo entra aqui porque
  -- `not null` e null: sem esta guarda, a chamada gravaria `is_active = null` e
  -- o gate do orquestrador (`if (!is_active)`) leria isso como IA pausada.
  if p_paused is null then
    raise exception 'p_paused nao pode ser nulo' using errcode = '22004';
  end if;

  v_tenant_id := public.current_tenant_id();

  if v_tenant_id is null
     or not public.has_tenant_role(v_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  update public.nina_settings
     set is_active  = not p_paused,
         updated_at = now()
   where tenant_id = v_tenant_id
  returning is_active, updated_at
       into v_is_active, v_updated_at;

  if not found then
    raise exception 'nina_settings inexistente para o tenant %', v_tenant_id
      using errcode = 'P0002';
  end if;

  return json_build_object(
    'tenant_id',  v_tenant_id,
    'ai_paused',  not v_is_active,
    'updated_at', v_updated_at
  );
end;
$$;

comment on function public.set_ai_paused(boolean) is
  'Pausa/despausa a IA do tenant da sessao gravando nina_settings.is_active = not p_paused. '
  'SECURITY DEFINER: bypassa RLS; o isolamento e o where tenant_id resolvido por '
  'current_tenant_id() mais has_tenant_role(owner,admin). Nao aceita tenant_id como '
  'argumento. Devolve tenant_id para o chamador conferir contra a tela.';


-- ----------------------------------------------------------------------------
-- (e) update_nina_client_settings — lista FECHADA de tres colunas.
--
-- SECURITY DEFINER: mesma observacao de bypass de RLS acima.
--
-- SENTINELA DOS ARGUMENTOS — e a regra inteira desta funcao:
--
--   argumento NULL          -> a coluna FICA COMO ESTA (nao e alteracao)
--   argumento string vazia  -> a coluna passa a ser NULL (o cliente limpou)
--   argumento com texto     -> grava o texto
--
-- NAO se usa `coalesce(p_arg, coluna)` aqui: com coalesce nao existe jeito de
-- limpar uma mensagem, porque o valor que limparia (NULL) e o mesmo que o front
-- manda quando nao quer mexer no campo. Os dois pedidos sao diferentes e
-- precisam de simbolos diferentes na chamada.
--
-- `btrim` entra no teste da string vazia para que um campo com so espacos, que e
-- o que um textarea devolve quando o usuario apaga tudo, conte como limpar e nao
-- como "mensagem feita de espacos".
--
-- Chamada com os tres argumentos NULL nao emite UPDATE nenhum: nem as colunas
-- nem `updated_at` sao tocados, e o retorno traz o estado atual.
-- ----------------------------------------------------------------------------
create or replace function public.update_nina_client_settings(
  p_off_hours_message text,
  p_handoff_message   text,
  p_sdr_name          text
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant_id  uuid;
  v_off_hours  text;
  v_handoff    text;
  v_sdr_name   text;
  v_updated_at timestamptz;
begin
  v_tenant_id := public.current_tenant_id();

  if v_tenant_id is null
     or not public.has_tenant_role(v_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_off_hours_message is null
     and p_handoff_message is null
     and p_sdr_name is null then
    -- Nada pedido, nada escrito. Sem esta saida, `updated_at` andaria a cada
    -- salvamento que nao mudou nada.
    select off_hours_message, handoff_message, sdr_name, updated_at
      into v_off_hours, v_handoff, v_sdr_name, v_updated_at
      from public.nina_settings
     where tenant_id = v_tenant_id;

    if not found then
      raise exception 'nina_settings inexistente para o tenant %', v_tenant_id
        using errcode = 'P0002';
    end if;
  else
    update public.nina_settings
       set off_hours_message = case
             when p_off_hours_message is null          then off_hours_message
             when btrim(p_off_hours_message) = ''      then null
             else p_off_hours_message
           end,
           handoff_message = case
             when p_handoff_message is null            then handoff_message
             when btrim(p_handoff_message) = ''        then null
             else p_handoff_message
           end,
           sdr_name = case
             when p_sdr_name is null                   then sdr_name
             when btrim(p_sdr_name) = ''               then null
             else p_sdr_name
           end,
           updated_at = now()
     where tenant_id = v_tenant_id
    returning off_hours_message, handoff_message, sdr_name, updated_at
         into v_off_hours, v_handoff, v_sdr_name, v_updated_at;

    if not found then
      raise exception 'nina_settings inexistente para o tenant %', v_tenant_id
        using errcode = 'P0002';
    end if;
  end if;

  return json_build_object(
    'tenant_id',         v_tenant_id,
    'off_hours_message', v_off_hours,
    'handoff_message',   v_handoff,
    'sdr_name',          v_sdr_name,
    'updated_at',        v_updated_at
  );
end;
$$;

comment on function public.update_nina_client_settings(text, text, text) is
  'Grava off_hours_message, handoff_message e sdr_name do tenant da sessao. Lista fechada: '
  'nenhuma outra coluna de nina_settings e alcancavel por aqui. Sentinela: argumento NULL '
  'deixa a coluna como esta; string vazia (ou so espacos) grava NULL; texto grava o texto. '
  'SECURITY DEFINER: bypassa RLS; o isolamento e o where tenant_id resolvido por '
  'current_tenant_id() mais has_tenant_role(owner,admin). Devolve tenant_id para o chamador '
  'conferir contra a tela.';


-- ----------------------------------------------------------------------------
-- (f) Execucao so para quem tem sessao.
--
-- O Postgres concede EXECUTE a PUBLIC em funcao nova por padrao — e PUBLIC
-- inclui `anon`, o papel da chave publica do navegador antes do login. O revoke
-- abaixo nao e formalidade: sem ele, estas duas RPCs ficariam chamaveis sem
-- autenticacao, e a checagem de papel dentro delas dependeria de
-- `current_tenant_id()` devolver null para barrar. Duas barreiras, nao uma.
--
-- `service_role` fica de fora de proposito: nenhuma Edge Function chama estas
-- RPCs, e o que roda com service_role ja bypassa RLS por conta propria.
-- ----------------------------------------------------------------------------
revoke all on function public.set_ai_paused(boolean) from public;
grant execute on function public.set_ai_paused(boolean) to authenticated;

revoke all on function public.update_nina_client_settings(text, text, text) from public;
grant execute on function public.update_nina_client_settings(text, text, text) to authenticated;
