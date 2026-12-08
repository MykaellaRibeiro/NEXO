-- ============================================================================
-- B4 (extensao) — PROMPT E CONEXAO DE WHATSAPP SO DA WOLF DEPOIS DA PRIMEIRA VEZ
--
-- Mesma decisao de produto dos criterios de etapa (`20260923040000`): o cliente
-- VE, nao edita. Duas coisas entram na lista — o prompt da IA
-- (`system_prompt_override`, `test_system_prompt`) e as dez colunas de conexao.
--
-- ----------------------------------------------------------------------------
-- POR QUE NAO E "TRAVA SE A COLUNA TIVER VALOR", QUE ERA O DESENHO INICIAL
-- ----------------------------------------------------------------------------
-- `OnboardingWizard.tsx:597` diz, no proprio codigo: "`saveSettings` roda em
-- TODO passo do wizard". Ele e chamado em `:850`, `:859` e `:902`, e o payload
-- de `:674-691` inclui INCONDICIONALMENTE `whatsapp_phone_number_id`,
-- `whatsapp_business_account_id`, `zapi_instance_id` e
-- `system_prompt_override` — as quatro sao reescritas a cada passo.
--
-- Regravar o MESMO valor seria inocuo (o guard devolveria ele mesmo). O que
-- quebraria e a CORRECAO dentro do proprio onboarding: quem digita a instancia
-- errada no passo 1, avanca (a coluna deixa de ser vazia) e volta para
-- consertar, teria a correcao revertida em silencio, sem erro na tela e sem
-- saida. No prompt e pior, porque o wizard recarrega o valor do banco em
-- `:443`: editar o textarea depois do primeiro save nao colaria.
--
-- Hoje sao 6 de 9 tenants com prompt preenchido e 2 com `zapi_instance_id`,
-- entao a trava pegaria quase todo mundo no primeiro dia.
--
-- ----------------------------------------------------------------------------
-- A JANELA DE 7 DIAS, E O QUE ELA REALMENTE E
-- ----------------------------------------------------------------------------
-- O guard libera enquanto `nina_settings.created_at` tiver menos de 7 dias. O
-- wizard inteiro cabe nisso com folga, a correcao continua possivel durante a
-- implantacao, e os tenants antigos travam na hora — que e o objetivo.
--
-- E UMA APROXIMACAO DE "ONBOARDING EM ANDAMENTO", e nao a coisa certa. O certo
-- e `nina_settings.onboarding_completed_at`, carimbada pelo front ao concluir o
-- wizard, com o guard liberando enquanto for NULL. Nao da para fazer aqui: quem
-- carimbaria a coluna e o front, e `src/` esta vedado neste passo — a coluna
-- nasceria sempre NULL e o guard nunca travaria nada. Divida registrada em
-- docs/NEXO-2.0-PASSO-A-PASSO.md.
--
-- `nina_settings` e 1:1 com tenant e ja existe para os 9, entao linha nova so
-- nasce com tenant novo — exatamente o caso que a janela deve cobrir.
--
-- ----------------------------------------------------------------------------
-- A ORDEM DOS TRIGGERS
-- ----------------------------------------------------------------------------
-- BEFORE UPDATE em `nina_settings` hoje: `set_updated_at` e
-- `update_nina_settings_updated_at` — DUPLICADOS, os dois chamando
-- `update_updated_at_column`. O Postgres dispara BEFORE em ordem alfabetica, e
-- `nina_settings_guard_client_update` < `set_updated_at` < `update_...`, entao o
-- guard roda primeiro. Conferido no banco, nao deduzido.
-- ============================================================================


-- ============================================================================
-- (a) O GUARD
-- ============================================================================
-- Mesmo padrao de `pipeline_stages_guard_client_update`: reverte em SILENCIO, e
-- nao levanta excecao. `ApiSettings.tsx:426-427` e o wizard mandam a conexao
-- inteira num UPDATE so, junto de campos que o cliente PODE mudar — excecao
-- faria ele perder tambem o que tinha direito de salvar.
create or replace function public.nina_settings_guard_client_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- SERVICE_ROLE, CRON E EDGE FUNCTIONS PASSAM. Antes de `is_platform_admin()`,
  -- que devolveria false com `auth.uid()` nulo e trataria o orquestrador como
  -- cliente. Conferido: nenhuma das 20 Edge Functions atribui as colunas desta
  -- lista (so leem); a unica que escreve em `nina_settings` nessa familia e
  -- `evolution-setup-webhook:125-127`, que grava `evolution_webhook_secret` —
  -- fora da lista — com SERVICE_ROLE_KEY, logo sem `sub` no JWT.
  if auth.uid() is null then
    return new;
  end if;

  if public.is_platform_admin() then
    return new;
  end if;

  -- A JANELA. Enquanto a linha e nova, o cliente monta e CORRIGE a vontade.
  if OLD.created_at > now() - interval '7 days' then
    return new;
  end if;

  -- DAQUI PARA BAIXO E CLIENTE, FORA DA JANELA.
  --
  -- A reversao e CONDICIONAL AO VALOR ANTIGO: so trava o que ja esta
  -- preenchido. Coluna vazia continua editavel mesmo depois dos 7 dias — e o
  -- caso do cliente que so foi conectar o WhatsApp no segundo mes, e recusar
  -- isso seria travar uma primeira configuracao que nunca aconteceu.
  --
  -- `coalesce(btrim(...),'') <> ''` e nao `is not null`: string vazia e o que o
  -- wizard grava em campo em branco (`?.trim() || null` as vezes vira `''` no
  -- caminho do `ApiSettings`), e trata-la como "preenchido" travaria a coluna
  -- num valor que nao vale nada.

  -- ---- prompt ----
  if coalesce(btrim(OLD.system_prompt_override), '') <> '' then
    new.system_prompt_override := old.system_prompt_override;
  end if;

  if coalesce(btrim(OLD.test_system_prompt), '') <> '' then
    new.test_system_prompt := old.test_system_prompt;
  end if;

  -- ---- conexao: Z-API ----
  if coalesce(btrim(OLD.zapi_instance_id), '') <> '' then
    new.zapi_instance_id := old.zapi_instance_id;
  end if;

  if coalesce(btrim(OLD.zapi_token), '') <> '' then
    new.zapi_token := old.zapi_token;
  end if;

  if coalesce(btrim(OLD.zapi_client_token), '') <> '' then
    new.zapi_client_token := old.zapi_client_token;
  end if;

  if coalesce(btrim(OLD.zapi_webhook_url), '') <> '' then
    new.zapi_webhook_url := old.zapi_webhook_url;
  end if;

  -- ---- conexao: Evolution ----
  if coalesce(btrim(OLD.evolution_base_url), '') <> '' then
    new.evolution_base_url := old.evolution_base_url;
  end if;

  if coalesce(btrim(OLD.evolution_instance_name), '') <> '' then
    new.evolution_instance_name := old.evolution_instance_name;
  end if;

  if coalesce(btrim(OLD.evolution_api_key), '') <> '' then
    new.evolution_api_key := old.evolution_api_key;
  end if;

  -- ---- conexao: Cloud API ----
  if coalesce(btrim(OLD.whatsapp_phone_number_id), '') <> '' then
    new.whatsapp_phone_number_id := old.whatsapp_phone_number_id;
  end if;

  if coalesce(btrim(OLD.whatsapp_business_account_id), '') <> '' then
    new.whatsapp_business_account_id := old.whatsapp_business_account_id;
  end if;

  -- `whatsapp_provider` E ENUM (cloud_api|zapi|evolution), nao text: nao ha
  -- `btrim` nem string vazia, entao o teste e so o nulo. Consequencia que vale
  -- dizer: a coluna tem DEFAULT 'cloud_api' (20260714152224:11), entao ela nunca
  -- esta nula num tenant semeado e o canal trava junto com o resto. Isso e o
  -- desejado — trocar de provedor depois de conectado e operacao da Wolf — mas
  -- nao e o mesmo criterio das outras dez.
  if OLD.whatsapp_provider is not null then
    new.whatsapp_provider := old.whatsapp_provider;
  end if;

  return new;
end;
$$;

comment on function public.nina_settings_guard_client_update() is
  'Reverte, em SILENCIO, as colunas de prompt (system_prompt_override, test_system_prompt) e '
  'as 10 de conexao de WhatsApp quando quem edita e o cliente. Tres saidas antes da reversao: '
  'auth.uid() IS NULL (service_role/cron/Edge), is_platform_admin(), e created_at com menos '
  'de 7 DIAS — a janela de onboarding, porque OnboardingWizard.tsx:597 reescreve essas '
  'colunas em TODO passo do wizard e travar no primeiro save impediria a pessoa de corrigir o '
  'que digitou errado. A reversao so vale para coluna JA PREENCHIDA: vazia continua editavel, '
  'que e a primeira conexao e o primeiro prompt. whatsapp_provider e enum, entao o criterio e '
  'so nulo. A janela e aproximacao de onboarding_completed_at — divida registrada.';

drop trigger if exists nina_settings_guard_client_update on public.nina_settings;
create trigger nina_settings_guard_client_update
  before update on public.nina_settings
  for each row
  execute function public.nina_settings_guard_client_update();


-- ============================================================================
-- (b) nina_settings_public
-- ============================================================================
-- SAI `zapi_webhook_url`. ENTRAM `whatsapp_conectado` e `tem_prompt`: o front
-- precisa saber SE esta conectado e SE ha prompt, nao COMO nem QUAL.
--
-- `zapi_instance_id` FICA. Tirar nao daria ganho de seguranca — e identificador,
-- nao credencial — e `ApiSettings.tsx` tem campo obrigatorio para ele na tela.
--
-- `DROP` + `CREATE` e nao `CREATE OR REPLACE`: replace so aceita ACRESCENTAR
-- coluna no fim, e aqui uma sai e duas entram no meio. O preco e que os GRANTs
-- caem junto e precisam ser refeitos abaixo.
--
-- `security_invoker = true` PRESERVADO do original. Sem isso a view passaria a
-- rodar como `postgres` e BYPASSARIA a RLS de `nina_settings` — o `WHERE
-- is_tenant_member` continuaria filtrando por tenant, mas a policy
-- "Owners admins manage tenant nina_settings" (que restringe a owner/admin)
-- deixaria de valer, e um `agent` passaria a ler a configuracao inteira.
drop view if exists public.nina_settings_public;

create view public.nina_settings_public
with (security_invoker = true)
as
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

    -- No lugar de `zapi_webhook_url`, as duas derivadas.
    --
    -- CONECTADO = existe um CONJUNTO COMPLETO de credenciais de ALGUM provedor,
    -- e nao "o provider declarado tem algo". A diferenca importa: sete dos nove
    -- tenants estao com `whatsapp_provider = 'cloud_api'` por DEFAULT da coluna,
    -- sem nunca terem configurado Cloud API — olhar so o provider declarado
    -- diria "cloud_api" para quem na verdade esta no Evolution ou em lugar
    -- nenhum. Por isso o OR entre os tres, independente do provider.
    (
      (coalesce(zapi_instance_id, '') <> '' and coalesce(zapi_token, '') <> '')
      or (coalesce(evolution_base_url, '') <> ''
          and coalesce(evolution_instance_name, '') <> ''
          and coalesce(evolution_api_key, '') <> '')
      or (coalesce(whatsapp_phone_number_id, '') <> ''
          and coalesce(whatsapp_access_token, '') <> '')
    ) as whatsapp_conectado,

    -- `system_prompt_override IS NOT NULL`, como especificado. NULL e o estado
    -- que faz o orquestrador cair no prompt do sistema
    -- (nina-orchestrator/index.ts:211).
    (system_prompt_override is not null) as tem_prompt,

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
  from public.nina_settings
  where public.is_tenant_member(tenant_id);

comment on view public.nina_settings_public is
  'Leitura de nina_settings para o cliente, sem credencial nenhuma. security_invoker=true: a '
  'RLS de nina_settings vale para quem chama, e o WHERE is_tenant_member e filtro adicional. '
  'zapi_webhook_url SAIU (nao e mais exposta); zapi_instance_id FICA, porque e identificador '
  'e a tela de API tem campo para ele. whatsapp_conectado e tem_prompt substituem o que o '
  'front precisa saber: SE esta conectado e SE ha prompt, nunca COMO nem QUAL. '
  'whatsapp_conectado ignora whatsapp_provider de proposito — a coluna tem default cloud_api '
  'e mentiria para quem nunca configurou.';

-- Os GRANTs, que o DROP levou. SELECT e o unico uso real: as quatro telas que
-- tocam a view (useCompanySettings:50, AiPauseToggle:38, DefaultMessagesEditor:33
-- e o ApiSettings, que na verdade le a TABELA BASE) so fazem `.select(...)`.
--
-- INSERT/UPDATE/DELETE nao voltam, e nao e esquecimento: com `whatsapp_conectado`
-- e `tem_prompt` a view deixou de ser auto-atualizavel, entao aqueles privilegios
-- (herdados dos default privileges do Supabase) so poderiam produzir erro. `anon`
-- nao recebe nada — no original ele tambem nao tinha SELECT.
grant select on public.nina_settings_public to authenticated, service_role;


-- ============================================================================
-- (c) get_tenant_connection_for_platform(p_tenant_id)
-- ============================================================================
-- OS TRES SEGREDOS NAO SAEM DAQUI. `zapi_token`, `zapi_client_token` e
-- `evolution_api_key` viram booleanos de presenca, no mesmo padrao das colunas
-- geradas `tem_*` que o proprio banco ja tem e que `ApiSettings.tsx:266-278`
-- consulta.
--
-- O admin da Wolf precisa saber SE ha credencial, nao QUAL e: para trocar ele
-- chama `update_tenant_connection`, que nao exige ler o valor atual. Mandar os
-- tres para o navegador so para exibir e o vazamento que o B1 passou o passo
-- inteiro fechando.
create or replace function public.get_tenant_connection_for_platform(p_tenant_id uuid)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin uuid := auth.uid();
  v_out   json;
begin
  if not public.is_platform_admin() then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_tenant_id is null then
    raise exception 'get_tenant_connection_for_platform: p_tenant_id e obrigatorio'
      using errcode = '22004';
  end if;

  if not exists (select 1 from public.nina_settings ns where ns.tenant_id = p_tenant_id) then
    raise exception 'tenant % nao tem linha em nina_settings', p_tenant_id using errcode = 'P0002';
  end if;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin, p_tenant_id, 'get_tenant_connection', null);

  select json_build_object(
    'tenant_id',                    p_tenant_id,
    'whatsapp_provider',            ns.whatsapp_provider,
    'zapi_instance_id',             ns.zapi_instance_id,
    'zapi_webhook_url',             ns.zapi_webhook_url,
    'evolution_base_url',           ns.evolution_base_url,
    'evolution_instance_name',      ns.evolution_instance_name,
    'whatsapp_phone_number_id',     ns.whatsapp_phone_number_id,
    'whatsapp_business_account_id', ns.whatsapp_business_account_id,
    -- Presenca, nunca valor.
    'tem_zapi_token',               ns.tem_zapi_token,
    'tem_zapi_client_token',        ns.tem_zapi_client_token,
    'tem_evolution_api_key',        ns.tem_evolution_api_key,
    -- O prompt SAI EM CLARO: nao e credencial, e a Wolf precisa ler o texto
    -- para revisar o playbook, que e a razao de ela ter tomado a coluna.
    'system_prompt_override',       ns.system_prompt_override,
    -- Para a tela saber se o cliente ainda esta na janela em que pode editar.
    'created_at',                   ns.created_at,
    'dentro_da_janela',             ns.created_at > now() - interval '7 days'
  )
    into v_out
    from public.nina_settings ns
   where ns.tenant_id = p_tenant_id;

  return v_out;
end;
$$;

comment on function public.get_tenant_connection_for_platform(uuid) is
  'Conexao de WhatsApp e prompt de UM tenant, para a equipe da Wolf. Exige '
  'is_platform_admin(); p_tenant_id e seletor. NAO devolve zapi_token, zapi_client_token nem '
  'evolution_api_key — os tres saem como booleanos tem_*, porque para trocar a credencial '
  'nao e preciso ler a atual. system_prompt_override sai em claro: nao e credencial. '
  'Grava log. Erros: 42501, 22004, P0002.';

revoke all on function public.get_tenant_connection_for_platform(uuid) from public;
grant execute on function public.get_tenant_connection_for_platform(uuid) to authenticated;


-- ============================================================================
-- (d) update_tenant_connection(p_tenant_id, p_fields)
-- ============================================================================
-- LISTA FECHADA, e chave fora dela e IGNORADA em silencio (nao e erro, como
-- pedido). O `case when p_fields ? 'col'` coluna a coluna evita SQL dinamico:
-- nao ha string de comando montada com nome vindo de fora, entao nao ha
-- superficie de injecao por nome de coluna.
--
-- O LOG GRAVA OS NOMES DAS COLUNAS, NUNCA OS VALORES. Tres das dez sao segredo,
-- e um log de plataforma que guardasse `zapi_token` seria o mesmo vazamento com
-- outro nome — so que permanente e fora da tabela que tem RLS.
create or replace function public.update_tenant_connection(
  p_tenant_id uuid,
  p_fields    jsonb
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin    uuid := auth.uid();
  v_alterados text[];
  v_prov     text;
begin
  if not public.is_platform_admin() then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_tenant_id is null then
    raise exception 'update_tenant_connection: p_tenant_id e obrigatorio' using errcode = '22004';
  end if;

  if p_fields is null or jsonb_typeof(p_fields) <> 'object' then
    raise exception 'update_tenant_connection: p_fields tem de ser um objeto JSON, recebi %',
      coalesce(jsonb_typeof(p_fields), 'null')
      using errcode = '22023';
  end if;

  -- O enum e validado ANTES da escrita, para a mensagem sair legivel em vez de
  -- um erro de cast do Postgres.
  if p_fields ? 'whatsapp_provider' then
    v_prov := p_fields ->> 'whatsapp_provider';
    if v_prov is null or v_prov not in ('cloud_api', 'zapi', 'evolution') then
      raise exception 'update_tenant_connection: whatsapp_provider invalido (%). '
                      'Aceitos: cloud_api, zapi, evolution', coalesce(v_prov, 'null')
        using errcode = '22023';
    end if;
  end if;

  -- Os NOMES que de fato serao tocados, para o log. Interseccao entre o que veio
  -- e a lista fechada — chave desconhecida nao entra aqui nem no UPDATE.
  select coalesce(array_agg(k order by k), '{}')
    into v_alterados
    from jsonb_object_keys(p_fields) k
   where k in ('zapi_instance_id', 'zapi_token', 'zapi_client_token', 'zapi_webhook_url',
               'whatsapp_provider', 'evolution_base_url', 'evolution_instance_name',
               'evolution_api_key', 'whatsapp_phone_number_id', 'whatsapp_business_account_id');

  if array_length(v_alterados, 1) is null then
    raise exception 'update_tenant_connection: nenhuma chave reconhecida em p_fields. '
                    'Aceitas: zapi_instance_id, zapi_token, zapi_client_token, zapi_webhook_url, '
                    'whatsapp_provider, evolution_base_url, evolution_instance_name, '
                    'evolution_api_key, whatsapp_phone_number_id, whatsapp_business_account_id'
      using errcode = '22023';
  end if;

  update public.nina_settings ns
     set zapi_instance_id = case when p_fields ? 'zapi_instance_id'
           then nullif(btrim(coalesce(p_fields ->> 'zapi_instance_id', '')), '') else ns.zapi_instance_id end,
         zapi_token = case when p_fields ? 'zapi_token'
           then nullif(btrim(coalesce(p_fields ->> 'zapi_token', '')), '') else ns.zapi_token end,
         zapi_client_token = case when p_fields ? 'zapi_client_token'
           then nullif(btrim(coalesce(p_fields ->> 'zapi_client_token', '')), '') else ns.zapi_client_token end,
         zapi_webhook_url = case when p_fields ? 'zapi_webhook_url'
           then nullif(btrim(coalesce(p_fields ->> 'zapi_webhook_url', '')), '') else ns.zapi_webhook_url end,
         whatsapp_provider = case when p_fields ? 'whatsapp_provider'
           then (p_fields ->> 'whatsapp_provider')::public.whatsapp_provider else ns.whatsapp_provider end,
         evolution_base_url = case when p_fields ? 'evolution_base_url'
           then nullif(btrim(coalesce(p_fields ->> 'evolution_base_url', '')), '') else ns.evolution_base_url end,
         evolution_instance_name = case when p_fields ? 'evolution_instance_name'
           then nullif(btrim(coalesce(p_fields ->> 'evolution_instance_name', '')), '') else ns.evolution_instance_name end,
         evolution_api_key = case when p_fields ? 'evolution_api_key'
           then nullif(btrim(coalesce(p_fields ->> 'evolution_api_key', '')), '') else ns.evolution_api_key end,
         whatsapp_phone_number_id = case when p_fields ? 'whatsapp_phone_number_id'
           then nullif(btrim(coalesce(p_fields ->> 'whatsapp_phone_number_id', '')), '') else ns.whatsapp_phone_number_id end,
         whatsapp_business_account_id = case when p_fields ? 'whatsapp_business_account_id'
           then nullif(btrim(coalesce(p_fields ->> 'whatsapp_business_account_id', '')), '') else ns.whatsapp_business_account_id end
   where ns.tenant_id = p_tenant_id;

  if not found then
    raise exception 'tenant % nao tem linha em nina_settings', p_tenant_id using errcode = 'P0002';
  end if;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin, p_tenant_id, 'update_tenant_connection', array_to_string(v_alterados, ', '));

  return json_build_object(
    'tenant_id',        p_tenant_id,
    'colunas_alteradas', to_jsonb(v_alterados),
    'count',            array_length(v_alterados, 1)
  );
end;
$$;

comment on function public.update_tenant_connection(uuid, jsonb) is
  'Grava as colunas de conexao de WhatsApp de QUALQUER tenant. Exige is_platform_admin(). '
  'Lista FECHADA de 10 chaves; chave fora dela e ignorada em silencio, e p_fields sem nenhuma '
  'chave reconhecida levanta 22023. String vazia vira NULL. O log guarda os NOMES das colunas '
  'alteradas, NUNCA os valores — tres delas sao segredo. O retorno tambem nao traz valor. '
  'Erros: 42501, 22004, 22023 (p_fields nao e objeto / provider invalido / nenhuma chave '
  'reconhecida), P0002.';

revoke all on function public.update_tenant_connection(uuid, jsonb) from public;
grant execute on function public.update_tenant_connection(uuid, jsonb) to authenticated;


-- ============================================================================
-- (e) update_tenant_system_prompt(p_tenant_id, p_prompt)
-- ============================================================================
create or replace function public.update_tenant_system_prompt(
  p_tenant_id uuid,
  p_prompt    text
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin uuid := auth.uid();
  v_texto text;
begin
  if not public.is_platform_admin() then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_tenant_id is null then
    raise exception 'update_tenant_system_prompt: p_tenant_id e obrigatorio' using errcode = '22004';
  end if;

  -- VAZIO VIRA NULL, e isso e uma operacao valida e util: NULL faz o
  -- orquestrador cair no prompt do sistema (nina-orchestrator/index.ts:211), que
  -- e como a Wolf DESFAZ um override ruim sem ter de inventar um texto novo.
  v_texto := nullif(btrim(coalesce(p_prompt, '')), '');

  update public.nina_settings ns
     set system_prompt_override = v_texto
   where ns.tenant_id = p_tenant_id;

  if not found then
    raise exception 'tenant % nao tem linha em nina_settings', p_tenant_id using errcode = 'P0002';
  end if;

  -- O TAMANHO, NUNCA O TEXTO. O prompt nao e credencial, mas e o playbook
  -- comercial do cliente, e um log de plataforma nao e lugar para copia dele.
  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin, p_tenant_id, 'update_system_prompt',
          case when v_texto is null then 'limpo (NULL)'
               else length(v_texto)::text || ' caracteres' end);

  return json_build_object(
    'tenant_id', p_tenant_id,
    'length',    coalesce(length(v_texto), 0),
    'cleared',   v_texto is null
  );
end;
$$;

comment on function public.update_tenant_system_prompt(uuid, text) is
  'Grava nina_settings.system_prompt_override de QUALQUER tenant. Exige is_platform_admin(). '
  'Texto vazio ou so espaco vira NULL, que e como se DESFAZ um override: o orquestrador cai '
  'no prompt do sistema (nina-orchestrator/index.ts:211). O log guarda o TAMANHO, nunca o '
  'texto. O retorno traz length e cleared, tambem sem o texto. '
  'Erros: 42501, 22004, P0002.';

revoke all on function public.update_tenant_system_prompt(uuid, text) from public;
grant execute on function public.update_tenant_system_prompt(uuid, text) to authenticated;
