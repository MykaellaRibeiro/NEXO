-- Contratos do front novo (11/11) · 4 RPCs de LEITURA aditivas (itens 7, 14, 16 e 23 da
-- classificação do tech lead; o 9 é só `api.ts`). Nenhuma escrita, nenhuma coluna nova,
-- nenhuma policy mudada. Cada uma confere tenant e papel na 1ª linha e devolve o que o
-- dado de origem já deixa ver:
--   7  ia_nao_respondeu   · conversas (agent: `agent_sees_contact`)            · DEFINER
--   14 search_contacts    · contatos pela RLS de quem chama                     · INVOKER
--   16 ultima_decisao_ia  · negócios (agent: `agent_sees_deal`)                · DEFINER
--   23 uso_motivos_perda  · motivos da empresa (agent vê o uso da empresa toda) · DEFINER
-- DEFINER roda como dono (bypassa RLS): o recorte é `tenant_id = p_tenant_id` em toda
-- tabela lida + o papel conferido aqui.

-- 7 · "IA não respondeu" ------------------------------------------------------------------
-- A falha mais recente da fila da IA (`nina_processing_queue.status = 'failed'`) por
-- conversa, só enquanto ninguém respondeu depois dela (nenhuma mensagem `nina` ou `human`
-- criada depois da falha): a fila concluída não serve de referência (pode ser limpa).
-- `falhou_em` = `updated_at` da linha (gatilho `set_updated_at`; a falha não grava
-- `processed_at`). `motivo` é CÓDIGO, nunca o texto do erro: o orquestrador grava texto
-- livre em `error_message`; o mapa abaixo segue os textos dele (nina-orchestrator/index.ts)
-- e o que não casar vira `erro_interno`.
create or replace function public.ia_nao_respondeu(p_tenant_id uuid, p_conversation_ids uuid[] default null)
 returns table(conversation_id uuid, falhou_em timestamptz, motivo text)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_ve_tudo boolean;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  v_ve_tudo := public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'viewer']::tenant_role[]);

  return query
  select f.cid, f.quando, f.cod
    from (
      select distinct on (q.conversation_id)
             q.conversation_id cid,
             q.updated_at quando,
             case
               when q.error_message like 'IA devolveu resposta sem texto%' then 'resposta_vazia'
               when q.error_message like 'IA chamou encerrar_para_vendedor SEM escrever texto%' then 'handoff_sem_texto'
               when q.error_message like 'AI error:%' then 'erro_do_modelo'
               when q.error_message in ('Message not found', 'Conversation not found') then 'dado_ausente'
               else 'erro_interno'
             end cod
        from public.nina_processing_queue q
        join public.conversations c on c.id = q.conversation_id and c.tenant_id = q.tenant_id
       where q.tenant_id = p_tenant_id
         and q.status = 'failed'
         and (p_conversation_ids is null or q.conversation_id = any (p_conversation_ids))
         and (v_ve_tudo or public.agent_sees_contact(p_tenant_id, c.contact_id))
       order by q.conversation_id, q.updated_at desc, q.id desc
    ) f
   where not exists (
     select 1 from public.messages m
      where m.tenant_id = p_tenant_id and m.conversation_id = f.cid
        and m.from_type in ('nina', 'human') and m.created_at > f.quando
   )
   order by f.quando desc, f.cid;
end;
$function$;

-- 14 · busca de contatos no servidor ------------------------------------------------------
-- INVOKER: quem chama só acha o que a RLS de `contacts` deixa ver (agent: contato com
-- negócio dele ou sem dono). Sem acento e sem caixa em nome, apelido e e-mail; telefone
-- comparado só nos dígitos (a partir de 3). Apagado (`deleted_at`) não aparece. Mesmas
-- colunas e ordem do `api.fetchContacts`. Consulta vazia → nada. Limite 1..200 (padrão 50).
create or replace function public.search_contacts(p_tenant_id uuid, p_query text, p_limit integer default 50)
 returns table(id uuid, name text, call_name text, phone_number text, email text, last_activity timestamptz, created_at timestamptz)
 language plpgsql
 stable security invoker
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_termo text := lower(extensions.unaccent('extensions.unaccent'::regdictionary, btrim(coalesce(p_query, ''))));
  v_digitos text := regexp_replace(coalesce(p_query, ''), '\D', '', 'g');
  v_limite integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_padrao text;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  if v_termo = '' then
    return;
  end if;
  -- `%`, `_` e `\` digitados são texto, não curinga.
  v_padrao := '%' || replace(replace(replace(v_termo, '\', '\\'), '%', '\%'), '_', '\_') || '%';

  return query
  select c.id, c.name, c.call_name, c.phone_number, c.email, c.last_activity, c.created_at
    from public.contacts c
   where c.tenant_id = p_tenant_id
     and c.deleted_at is null
     and (
       lower(extensions.unaccent('extensions.unaccent'::regdictionary, coalesce(c.name, ''))) like v_padrao escape '\'
       or lower(extensions.unaccent('extensions.unaccent'::regdictionary, coalesce(c.call_name, ''))) like v_padrao escape '\'
       or lower(coalesce(c.email, '')) like v_padrao escape '\'
       or (length(v_digitos) >= 3
           and regexp_replace(coalesce(c.phone_number, ''), '\D', '', 'g') like '%' || v_digitos || '%')
     )
   order by c.last_activity desc nulls last, c.id
   limit v_limite;
end;
$function$;

-- 16 · última decisão da IA por negócio ----------------------------------------------------
-- `nina_stage_decision_log` tem RLS sem policy (só service_role lê). Aqui: a linha mais
-- recente de cada negócio pedido, para quem vê o negócio (owner/admin/viewer: todos;
-- agent: `agent_sees_deal`, o dele ou sem dono — a mesma regra de "Agents manage own
-- deals"). Negócio que a pessoa não vê, de outra empresa ou sem decisão: fica de fora.
create or replace function public.ultima_decisao_ia(p_tenant_id uuid, p_deal_ids uuid[])
 returns table(deal_id uuid, decidida_em timestamptz, from_stage_id uuid, suggested_stage_id uuid,
               confidence integer, outcome text, moved boolean, reasoning text)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_ve_tudo boolean;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  v_ve_tudo := public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'viewer']::tenant_role[]);

  return query
  select distinct on (l.deal_id)
         l.deal_id, l.created_at, l.from_stage_id, l.suggested_stage_id,
         l.confidence, l.outcome, l.moved, l.reasoning
    from public.nina_stage_decision_log l
    join public.deals d on d.id = l.deal_id and d.tenant_id = l.tenant_id
   where l.tenant_id = p_tenant_id
     and l.deal_id = any (coalesce(p_deal_ids, '{}'::uuid[]))
     and (v_ve_tudo or public.agent_sees_deal(p_tenant_id, d.owner_id))
   order by l.deal_id, l.created_at desc, l.id desc;
end;
$function$;

-- 23 · motivos de perda: ordem e uso ------------------------------------------------------
-- Todos os motivos da empresa (ativos e inativos, `is_active` diz qual) na ordem de
-- `position`, com quantos negócios estão perdidos por cada um (`deals.lost_reason_id`;
-- reabrir zera o motivo, então só conta perda vigente). Os perdidos só com texto em
-- `lost_reason` e sem `lost_reason_id` não contam (§8 48). Qualquer papel vê o uso da
-- EMPRESA (decisão do tech lead, 11/11), inclusive o agent — por isso DEFINER.
create or replace function public.uso_motivos_perda(p_tenant_id uuid)
 returns table(lost_reason_id uuid, label text, system_key text, is_active boolean, "position" integer, uso integer)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;

  return query
  select r.id, r.label, r.system_key, r.is_active, r.position,
         (select count(*)::int from public.deals d
           where d.tenant_id = p_tenant_id and d.lost_reason_id = r.id)
    from public.deal_lost_reasons r
   where r.tenant_id = p_tenant_id
   order by r.position nulls last, r.label, r.id;
end;
$function$;

revoke all on function public.ia_nao_respondeu(uuid, uuid[]) from public, anon;
revoke all on function public.search_contacts(uuid, text, integer) from public, anon;
revoke all on function public.ultima_decisao_ia(uuid, uuid[]) from public, anon;
revoke all on function public.uso_motivos_perda(uuid) from public, anon;
grant execute on function public.ia_nao_respondeu(uuid, uuid[]) to authenticated, service_role;
grant execute on function public.search_contacts(uuid, text, integer) to authenticated, service_role;
grant execute on function public.ultima_decisao_ia(uuid, uuid[]) to authenticated, service_role;
grant execute on function public.uso_motivos_perda(uuid) to authenticated, service_role;
