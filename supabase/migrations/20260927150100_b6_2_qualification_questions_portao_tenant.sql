-- ============================================================================
-- B6.2 (2/3) — update_tenant_qualification_questions aceita owner/admin do
-- próprio tenant, além do admin da plataforma.
--
-- POR QUE PELO RPC e não grant direto na coluna: a função valida o JSON item a
-- item (array; só key/question/required; `required` booleano JSON). O
-- orquestrador testa `required !== true`, então `"required":"true"` gravado sem
-- validação vira pergunta obrigatória que nunca é feita. Grant direto seria um
-- segundo caminho de escrita sem essa trava.
--
-- O QUE MUDA: só o portão (antes, `is_platform_admin()` e nada mais) e o log.
-- `platform_admin_access_log` registra acesso de admin DA PLATAFORMA a tenant de
-- cliente; owner/admin mexendo na própria empresa não é esse evento, e gravar
-- ali poria o nome dele numa trilha que diz outra coisa.
-- Assinatura, retorno, SECURITY DEFINER, search_path e validação: iguais.
-- `p_tenant_id` nulo continua 22004, agora ANTES do portão (has_tenant_role com
-- tenant nulo é só false, e daria 42501 no lugar da mensagem certa).
-- ============================================================================
create or replace function public.update_tenant_qualification_questions(p_tenant_id uuid, p_questions jsonb)
 returns json
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_admin    uuid := auth.uid();
  v_item     jsonb;
  v_i        int := 0;
  v_chave    text;
  v_platform boolean := public.is_platform_admin();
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
