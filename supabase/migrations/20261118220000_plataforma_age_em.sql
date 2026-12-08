-- Conta de QA da Wolf só age em empresa de QA (achado da D, 18/11).
--
-- `is_platform_admin()` não olha `platform_admins.is_qa`: a conta de QA da Wolf (wolf-qa) passava
-- por tudo que libera a equipe Wolf, inclusive em empresa de cliente — conectar conta de anúncio,
-- trocar conexão/tokens do WhatsApp, prompt, perguntas, critério da IA, mexer nas etapas (até
-- Ganho/Perdido) e aprovar pedido de acesso à plataforma (virar admin de verdade).
--
-- Regra única: `plataforma_age_em(p_tenant_id)` = é da equipe Wolf E (não é a conta de QA OU a
-- empresa é is_qa). Empresa nula (ação global) = a conta de QA não age. Para os admins de verdade
-- nada muda. `is_platform_admin()` fica como está (o front e as Edges usam para "é da Wolf"; a
-- conta de QA segue vendo as telas da Wolf e agindo nas empresas de QA, como os e2e precisam).
--
-- Trocado (mesma assinatura, `create or replace` mantém dono e grants):
--   empresa do parâmetro: connect_/disconnect_meta_ad_account, update_tenant_connection,
--     update_tenant_system_prompt, update_tenant_qualification_questions, get_tenant_ai_config,
--     get_tenant_connection_for_platform, membros_equipe_wolf;
--   empresa da etapa: update_stage_ai_criteria (2a barreira depois de achar a etapa);
--   empresa da linha: gatilhos pipeline_stages_protege_sistema (old), deal_lost_reasons_system_key_
--     so_plataforma e tenant_members_empresa_arquivada (new); as 4 policies de pipeline_stages;
--   globais (a conta de QA recusada): decide_platform_access, list_platform_access_requests;
--   list_tenants_for_platform: a conta de QA vê só empresa is_qa;
--   create_tenant: empresa criada pela conta de QA nasce is_qa = true.
-- A Edge meta-list-adaccounts passa a chamar plataforma_age_em(null) (403 para a conta de QA:
-- a lista é a carteira de contas da agência inteira).
--
-- Teste: supabase/tests/plataforma_age_em.sql

create or replace function public.plataforma_age_em(p_tenant_id uuid)
 returns boolean
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select public.is_platform_admin()
     and (not public.is_platform_admin_qa()
          or exists (select 1 from public.tenants t where t.id = p_tenant_id and t.is_qa));
$function$;

revoke all on function public.plataforma_age_em(uuid) from public, anon;
grant execute on function public.plataforma_age_em(uuid) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.connect_meta_ad_account(p_tenant_id uuid, p_ad_account_id text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_conta text := btrim(coalesce(p_ad_account_id, ''));
begin
  if not public.plataforma_age_em(p_tenant_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_tenant_id is null or not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    raise exception 'invalid_input: empresa' using errcode = '22023';
  end if;
  if v_conta !~ '^(act_)?[0-9]{5,20}$' then
    raise exception 'invalid_input: conta de anúncio (act_ + números)' using errcode = '22023';
  end if;
  if v_conta !~ '^act_' then
    v_conta := 'act_' || v_conta;
  end if;

  insert into public.tenant_ad_accounts (tenant_id, ad_account_id, connected_at, connected_by)
  values (p_tenant_id, v_conta, now(), auth.uid())
  on conflict (tenant_id, ad_account_id) do update
     set connected_at = now(), connected_by = auth.uid(),
         disconnected_at = null, disconnected_by = null
   where public.tenant_ad_accounts.disconnected_at is not null;

  return v_conta;
end;
$function$;


CREATE OR REPLACE FUNCTION public.disconnect_meta_ad_account(p_tenant_id uuid, p_ad_account_id text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_conta text := btrim(coalesce(p_ad_account_id, ''));
begin
  if not public.plataforma_age_em(p_tenant_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_conta !~ '^act_' then
    v_conta := 'act_' || v_conta;
  end if;
  if not exists (select 1 from public.tenant_ad_accounts a where a.tenant_id = p_tenant_id and a.ad_account_id = v_conta) then
    raise exception 'not_found: conta não vinculada a esta empresa' using errcode = 'P0002';
  end if;

  -- Já desconectada: nada muda (idempotente). Dados ficam (ver o cabeçalho).
  update public.tenant_ad_accounts
     set disconnected_at = now(), disconnected_by = auth.uid()
   where tenant_id = p_tenant_id and ad_account_id = v_conta and disconnected_at is null;

  return v_conta;
end;
$function$;


CREATE OR REPLACE FUNCTION public.update_tenant_connection(p_tenant_id uuid, p_fields jsonb)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_admin    uuid := auth.uid();
  v_alterados text[];
  v_prov     text;
begin
  if not public.plataforma_age_em(p_tenant_id) then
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
$function$;


CREATE OR REPLACE FUNCTION public.update_tenant_system_prompt(p_tenant_id uuid, p_prompt text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_admin uuid := auth.uid();
  v_texto text;
begin
  if not public.plataforma_age_em(p_tenant_id) then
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
$function$;


CREATE OR REPLACE FUNCTION public.get_tenant_ai_config(p_tenant_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_admin uuid := auth.uid();
  v_out   json;
begin
  if not public.plataforma_age_em(p_tenant_id) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_tenant_id is null then
    raise exception 'get_tenant_ai_config: p_tenant_id e obrigatorio' using errcode = '22004';
  end if;

  if not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    raise exception 'tenant % nao encontrado', p_tenant_id using errcode = 'P0002';
  end if;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin, p_tenant_id, 'get_tenant_ai_config', null);

  select json_build_object(
    'tenant_id',               p_tenant_id,
    'qualification_questions', ns.qualification_questions,
    'sdr_name',                ns.sdr_name,
    'company_name',            ns.company_name,
    'stages', coalesce((
      select json_agg(json_build_object(
               'id',                  ps.id,
               'title',               ps.title,
               'position',            ps.position,
               'is_ai_managed',       ps.is_ai_managed,
               'ia_atende',           ps.ia_atende,
               'ai_trigger_criteria', ps.ai_trigger_criteria
             ) order by ps.position, ps.id)
        from public.pipeline_stages ps
       where ps.tenant_id = p_tenant_id
         and ps.is_active = true
    ), '[]'::json)
  )
    into v_out
    from public.nina_settings ns
   where ns.tenant_id = p_tenant_id;

  if v_out is null then
    select json_build_object(
      'tenant_id',               p_tenant_id,
      'qualification_questions', null,
      'sdr_name',                null,
      'company_name',            null,
      'stages', coalesce((
        select json_agg(json_build_object(
                 'id',                  ps.id,
                 'title',               ps.title,
                 'position',            ps.position,
                 'is_ai_managed',       ps.is_ai_managed,
                 'ia_atende',           ps.ia_atende,
                 'ai_trigger_criteria', ps.ai_trigger_criteria
               ) order by ps.position, ps.id)
          from public.pipeline_stages ps
         where ps.tenant_id = p_tenant_id
           and ps.is_active = true
      ), '[]'::json)
    ) into v_out;
  end if;

  return v_out;
end;
$function$;


CREATE OR REPLACE FUNCTION public.get_tenant_connection_for_platform(p_tenant_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_admin uuid := auth.uid();
  v_out   json;
begin
  if not public.plataforma_age_em(p_tenant_id) then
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
$function$;


CREATE OR REPLACE FUNCTION public.update_tenant_qualification_questions(p_tenant_id uuid, p_questions jsonb)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_admin    uuid := auth.uid();
  v_item     jsonb;
  v_i        int := 0;
  v_chave    text;
  v_platform boolean := public.plataforma_age_em(p_tenant_id);
begin
  if p_tenant_id is null then
    raise exception 'update_tenant_qualification_questions: p_tenant_id e obrigatorio'
      using errcode = '22004';
  end if;

  if not (v_platform
          or public.has_tenant_role(p_tenant_id, array['owner','admin']::tenant_role[])) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_questions is null then
    raise exception 'qualification_questions: esperado um array JSON, recebi null. '
                    'Para desligar a qualificacao, mande [] (array vazio).'
      using errcode = '22023';
  end if;

  -- 1. O TOPO TEM DE SER ARRAY. Pega `"texto"`, `123`, `{...}` e `true`.
  if jsonb_typeof(p_questions) <> 'array' then
    raise exception 'qualification_questions: esperado um array JSON, recebi %. '
                    'Formato: [{"key":"orcamento","question":"Qual o orcamento?","required":true}]',
                    jsonb_typeof(p_questions)
      using errcode = '22023';
  end if;

  -- 2. CADA ITEM, COM A POSICAO NA MENSAGEM. Sem o indice, "item invalido" numa
  -- lista de oito perguntas manda o admin procurar no escuro.
  for v_item in select * from jsonb_array_elements(p_questions) loop
    v_i := v_i + 1;

    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'qualification_questions: item % e %, esperado objeto. '
                      'Formato de cada item: {"key":"...","question":"...","required":true|false}',
                      v_i, jsonb_typeof(v_item)
        using errcode = '22023';
    end if;

    -- CHAVE DESCONHECIDA E ERRO, e nao campo ignorado: `{"chave":...}` em vez de
    -- `{"key":...}` passaria como "objeto valido sem key" e o admin levaria a
    -- culpa de um erro de digitacao que o banco viu e calou.
    select string_agg(k, ', ' order by k) into v_chave
      from jsonb_object_keys(v_item) k
     where k not in ('key', 'question', 'required');

    if v_chave is not null then
      raise exception 'qualification_questions: item % tem campo desconhecido (%). '
                      'Os campos aceitos sao exatamente key, question e required.',
                      v_i, v_chave
        using errcode = '22023';
    end if;

    if jsonb_typeof(v_item -> 'key') is distinct from 'string'
       or btrim(coalesce(v_item ->> 'key', '')) = '' then
      raise exception 'qualification_questions: item % precisa de "key" como texto nao vazio.', v_i
        using errcode = '22023';
    end if;

    if jsonb_typeof(v_item -> 'question') is distinct from 'string'
       or btrim(coalesce(v_item ->> 'question', '')) = '' then
      raise exception 'qualification_questions: item % precisa de "question" como texto nao vazio.', v_i
        using errcode = '22023';
    end if;

    -- `required` TEM de vir, e TEM de ser booleano JSON. O orquestrador testa
    -- `linha.required !== true`, entao a string "true" seria lida como falso —
    -- pergunta que o admin marcou como obrigatoria e nunca seria feita.
    if jsonb_typeof(v_item -> 'required') is distinct from 'boolean' then
      raise exception 'qualification_questions: item % precisa de "required" booleano '
                      '(true ou false, sem aspas). Recebi %.',
                      v_i, coalesce(jsonb_typeof(v_item -> 'required'), 'ausente')
        using errcode = '22023';
    end if;
  end loop;

  -- 3. A ESCRITA. `nina_settings` tem de existir: esta funcao NAO cria a linha,
  -- porque a tabela tem CHECK proprio de provider e um INSERT parcial daqui
  -- falharia de um jeito que nao tem nada a ver com qualificacao.
  update public.nina_settings ns
     set qualification_questions = p_questions
   where ns.tenant_id = p_tenant_id;

  if not found then
    raise exception 'tenant % nao tem linha em nina_settings — configure a Nina antes', p_tenant_id
      using errcode = 'P0002';
  end if;

  -- Log só para admin da plataforma: é a trilha de acesso da Wolf a tenant de
  -- cliente. Platform admin que também é owner do tenant continua registrado.
  if v_platform then
    insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
    values (v_admin, p_tenant_id, 'update_qualification_questions',
            jsonb_array_length(p_questions)::text || ' perguntas');
  end if;

  return json_build_object(
    'tenant_id', p_tenant_id,
    'count',     jsonb_array_length(p_questions)
  );
end;
$function$;


CREATE OR REPLACE FUNCTION public.membros_equipe_wolf(p_tenant_id uuid)
 RETURNS TABLE(user_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if p_tenant_id is null then
    raise exception 'invalid_input: informe p_tenant_id' using errcode = '22023';
  end if;
  if not (public.is_tenant_member(p_tenant_id) or public.plataforma_age_em(p_tenant_id)) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  return query
  select tm.user_id
    from public.tenant_members tm
    join public.platform_admins pa on pa.user_id = tm.user_id
   where tm.tenant_id = p_tenant_id;
end;
$function$;


CREATE OR REPLACE FUNCTION public.update_stage_ai_criteria(p_stage_id uuid, p_criteria text, p_is_ai_managed boolean, p_ia_atende boolean)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_admin     uuid := auth.uid();
  v_tenant_id uuid;
begin
  if not public.is_platform_admin() then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_stage_id is null or p_is_ai_managed is null or p_ia_atende is null then
    raise exception 'update_stage_ai_criteria: p_stage_id, p_is_ai_managed e p_ia_atende sao obrigatorios'
      using errcode = '22004';
  end if;

  select ps.tenant_id into v_tenant_id
    from public.pipeline_stages ps
   where ps.id = p_stage_id;

  if not found then
    raise exception 'etapa % nao encontrada', p_stage_id using errcode = 'P0002';
  end if;

  -- 18/11: a conta de QA da Wolf so mexe em etapa de empresa de QA.
  if not public.plataforma_age_em(v_tenant_id) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  -- Etapa gerenciada sem criterio e cadastro morto: analyze-conversation:156-163
  -- filtra por `ai_trigger_criteria not null`, entao ela nunca seria oferecida a
  -- IA e o admin sairia da tela achando que ligou.
  if p_is_ai_managed and btrim(coalesce(p_criteria, '')) = '' then
    raise exception 'etapa marcada como gerenciada pela IA precisa de criterio: '
                    'analyze-conversation ignora etapa com ai_trigger_criteria vazio'
      using errcode = '22023';
  end if;

  -- `is_ai_managed = true` COM `ia_atende = false` e recusado. A IA poderia mover
  -- o card para ca e, ao chegar, se desligaria sozinha — no mesmo turno, por
  -- decisao dela. Nao ha leitura util dessa combinacao, e deixar passar criaria
  -- um desligamento que ninguem pediu e que o log atribui a um movimento
  -- automatico. O inverso (`false`/`true`) e legitimo e comum: "Novos Leads".
  if p_is_ai_managed and not p_ia_atende then
    raise exception 'combinacao invalida: is_ai_managed=true com ia_atende=false faria a IA '
                    'mover o card para esta etapa e se desligar ao chegar'
      using errcode = '22023';
  end if;

  update public.pipeline_stages ps
     set ai_trigger_criteria = nullif(btrim(coalesce(p_criteria, '')), ''),
         is_ai_managed       = p_is_ai_managed,
         ia_atende           = p_ia_atende
   where ps.id = p_stage_id;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin, v_tenant_id, 'update_stage_ai_criteria', p_stage_id::text);

  return json_build_object(
    'stage_id',      p_stage_id,
    'tenant_id',     v_tenant_id,
    'is_ai_managed', p_is_ai_managed,
    'ia_atende',     p_ia_atende,
    'has_criteria',  nullif(btrim(coalesce(p_criteria, '')), '') is not null
  );
end;
$function$;


CREATE OR REPLACE FUNCTION public.pipeline_stages_protege_sistema()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  -- Sem usuario (service_role, cron, seed) ANTES de is_platform_admin(), que
  -- devolveria false sem sessao.
  if auth.uid() is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if public.plataforma_age_em(old.tenant_id) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op = 'DELETE' then
    if old.is_system then
      raise exception 'etapa_de_sistema: Ganho/Perdido nao podem ser excluidas' using errcode = '42501';
    end if;
    return old;
  end if;

  if new.tenant_id is distinct from old.tenant_id then
    raise exception 'etapa_protegida: a empresa da etapa nao muda' using errcode = '42501';
  end if;
  if new.is_system is distinct from old.is_system then
    raise exception 'etapa_protegida: is_system nao muda' using errcode = '42501';
  end if;
  -- D20: o tipo da etapa (aberta, ganho, perdido) e da plataforma.
  if new.kind is distinct from old.kind then
    raise exception 'etapa_protegida: o tipo da etapa nao muda' using errcode = '42501';
  end if;
  -- 17/11: ia_atende tambem e da plataforma (mesma mensagem e codigo).
  if new.ai_trigger_criteria is distinct from old.ai_trigger_criteria
     or new.is_ai_managed is distinct from old.is_ai_managed
     or new.ia_atende is distinct from old.ia_atende then
    raise exception 'etapa_protegida: criterio e gestao da IA sao alterados so pela plataforma' using errcode = '42501';
  end if;
  if old.is_system
     and (new.title is distinct from old.title or new.is_active is distinct from old.is_active) then
    raise exception 'etapa_de_sistema: Ganho/Perdido nao podem ser renomeadas nem desativadas' using errcode = '42501';
  end if;

  return new;
end;
$function$;


CREATE OR REPLACE FUNCTION public.deal_lost_reasons_system_key_so_plataforma()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if auth.uid() is null or public.plataforma_age_em(new.tenant_id) then
    return new;
  end if;
  if (tg_op = 'INSERT' and new.system_key is not null)
     or (tg_op = 'UPDATE' and new.system_key is distinct from old.system_key) then
    raise exception 'motivo_de_fabrica: a chave de fabrica (system_key) so muda pela plataforma'
      using errcode = '42501';
  end if;
  return new;
end;
$function$;


CREATE OR REPLACE FUNCTION public.tenant_members_empresa_arquivada()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if auth.uid() is null or public.plataforma_age_em(new.tenant_id) then
    return new;
  end if;
  if exists (select 1 from public.tenants t where t.id = new.tenant_id and t.deleted_at is not null) then
    raise exception 'empresa_arquivada: esta empresa esta arquivada' using errcode = '42501';
  end if;
  return new;
end;
$function$;


CREATE OR REPLACE FUNCTION public.decide_platform_access(p_request_id uuid, p_approve boolean)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_admin  uuid := auth.uid();
  v_req    public.platform_admin_requests%rowtype;
  v_status text;
begin
  if not public.plataforma_age_em(null) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_request_id is null or p_approve is null then
    raise exception 'decide_platform_access: p_request_id e p_approve sao obrigatorios'
      using errcode = '22004';
  end if;

  -- `FOR UPDATE` TRAVA A LINHA ATE O FIM DA TRANSACAO. Sem ele, dois admins
  -- clicando em "aprovar" ao mesmo tempo leriam os dois `status='pending'`,
  -- passariam os dois pela checagem e gravariam os dois — duas linhas de log
  -- para uma decisao, e a segunda sem nada a decidir. Com o lock, a segunda
  -- espera, le `approved` e cai no erro de "ja decidida", que e a resposta certa.
  select * into v_req
    from public.platform_admin_requests r
   where r.id = p_request_id
     for update;

  if not found then
    raise exception 'solicitacao % nao encontrada', p_request_id using errcode = 'P0002';
  end if;

  if v_req.user_id = v_admin then
    raise exception 'voce nao pode decidir a propria solicitacao de acesso'
      using errcode = '42501';
  end if;

  if v_req.status <> 'pending' then
    raise exception 'solicitacao % ja foi decidida (status=%)', p_request_id, v_req.status
      using errcode = '22023';
  end if;

  v_status := case when p_approve then 'approved' else 'denied' end;

  -- APROVAR CRIA O ADMIN. `on conflict do nothing` porque a pessoa pode ter sido
  -- posta na tabela por INSERT manual entre o pedido e a decisao — nesse caso o
  -- pedido ainda precisa sair de 'pending', e falhar aqui deixaria a fila presa.
  if p_approve then
    insert into public.platform_admins (user_id, granted_by)
    values (v_req.user_id, v_admin)
    on conflict (user_id) do nothing;
  end if;

  -- NEGAR NAO TOCA `platform_admins`. Nao ha DELETE aqui de proposito: negar um
  -- PEDIDO nao e revogar um acesso que a pessoa ja tenha por outro caminho, e
  -- juntar as duas coisas faria uma negativa de rotina derrubar um admin ativo.
  -- Revogar e operacao propria, que este passo nao tem.
  update public.platform_admin_requests r
     set status     = v_status,
         decided_by = v_admin,
         decided_at = now()
   where r.id = p_request_id
     and r.status = 'pending';

  if not found then
    raise exception 'solicitacao % ja foi decidida', p_request_id using errcode = '22023';
  end if;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin,
          null,
          case when p_approve then 'approve_platform_access' else 'deny_platform_access' end,
          v_req.user_email);

  return json_build_object(
    'request_id', p_request_id,
    'status',     v_status,
    'user_email', v_req.user_email
  );
end;
$function$;


CREATE OR REPLACE FUNCTION public.list_platform_access_requests(p_status text DEFAULT 'pending'::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_admin  uuid := auth.uid();
  v_status text;
  v_out    json;
begin
  -- AUTORIZACAO PRIMEIRO. Nada acima desta linha le a tabela.
  if not public.plataforma_age_em(null) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  v_status := lower(btrim(coalesce(p_status, 'pending')));

  -- CONJUNTO FECHADO, e erro em vez de lista vazia: `p_status='pendente'` (em
  -- portugues, que e o erro obvio de quem escreve a tela) devolveria zero linhas
  -- e pareceria "nao ha pedidos" — exatamente a leitura errada numa fila de
  -- aprovacao.
  if v_status not in ('pending', 'approved', 'denied', 'all') then
    raise exception 'list_platform_access_requests: p_status invalido (%). '
                    'Aceitos: pending, approved, denied, all', p_status
      using errcode = '22023';
  end if;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin, null, 'list_access_requests', v_status);

  select coalesce(json_agg(json_build_object(
           'id',         r.id,
           'user_id',    r.user_id,
           'user_email', r.user_email,
           'reason',     r.reason,
           'status',     r.status,
           'created_at', r.created_at,
           'decided_by', r.decided_by,
           'decided_at', r.decided_at
         ) order by r.created_at desc), '[]'::json)
    into v_out
    from public.platform_admin_requests r
   where v_status = 'all' or r.status = v_status;

  return v_out;
end;
$function$;


CREATE OR REPLACE FUNCTION public.list_tenants_for_platform()
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_admin uuid := auth.uid();
  v_out   json;
begin
  -- AUTORIZACAO PRIMEIRO, antes de qualquer leitura. Nao ha nada acima desta
  -- linha que toque dado de cliente.
  if not public.is_platform_admin() then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin, null, 'list_tenants', null);

  select coalesce(json_agg(x order by x.created_at), '[]'::json)
    into v_out
  from (
    select
      t.id          as tenant_id,
      t.name        as name,
      t.created_at  as created_at,
      (select count(*) from public.tenant_members tm where tm.tenant_id = t.id)          as members_count,
      -- sellers_count = pessoa do time com login. `team_members` (quem aparece
      -- como vendedor) e `tenant_members` (quem tem acesso) sao tabelas
      -- distintas e nao sincronizadas — a divida ja esta registrada. Aqui o
      -- pedido e explicito: team_members com user_id nao nulo.
      (select count(*) from public.team_members tmb
        where tmb.tenant_id = t.id and tmb.user_id is not null)                          as sellers_count,
      coalesce(ns.is_active, false)                                                      as is_active,
      -- `jsonb_array_length` levanta excecao se o valor nao for array, e a coluna
      -- e jsonb livre — o `case` e o que impede um cadastro torto de derrubar a
      -- listagem inteira da plataforma.
      case
        when ns.qualification_questions is null then false
        when jsonb_typeof(ns.qualification_questions) <> 'array' then false
        else jsonb_array_length(ns.qualification_questions) > 0
      end                                                                                as has_qualification_questions,
      coalesce(length(btrim(ns.handoff_message)) > 0, false)                             as has_handoff_message
    from public.tenants t
    left join public.nina_settings ns on ns.tenant_id = t.id
    -- 18/11: a conta de QA da Wolf ve so empresa de QA.
    where not public.is_platform_admin_qa() or t.is_qa
  ) x;

  return v_out;
end;
$function$;


CREATE OR REPLACE FUNCTION public.create_tenant(_name text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  new_tenant_id uuid;
  uid uuid := auth.uid();
BEGIN
  -- W02: so a equipe Wolf cria empresa.
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'forbidden: Só a equipe Wolf cria empresas.' USING ERRCODE = '42501';
  END IF;
  IF uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;
  IF _name IS NULL OR length(trim(_name)) = 0 THEN
    RAISE EXCEPTION 'name_required';
  END IF;
  -- 18/11: empresa criada pela conta de QA da Wolf nasce de QA.
  INSERT INTO public.tenants (name, created_by, is_qa)
  VALUES (trim(_name), uid, public.is_platform_admin_qa())
  RETURNING id INTO new_tenant_id;
  INSERT INTO public.tenant_members (tenant_id, user_id, role)
  VALUES (new_tenant_id, uid, 'owner');
  RETURN new_tenant_id;
END;
$function$;


-- Policies de pipeline_stages: a mesma regra, pela empresa da linha.
alter policy "Members read tenant pipeline_stages" on public.pipeline_stages
  using (is_tenant_member(tenant_id) or plataforma_age_em(tenant_id));
alter policy "Owners admins update tenant pipeline_stages" on public.pipeline_stages
  using (has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role]) or plataforma_age_em(tenant_id))
  with check (has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role]) or plataforma_age_em(tenant_id));
alter policy "Platform admins delete pipeline_stages" on public.pipeline_stages
  using (plataforma_age_em(tenant_id));
alter policy "Platform admins insert pipeline_stages" on public.pipeline_stages
  with check (plataforma_age_em(tenant_id));
