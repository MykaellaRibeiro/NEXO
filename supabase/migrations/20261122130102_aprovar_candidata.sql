-- REV5.2 (Nexo Joias): aprovar candidata. ADITIVA: 1 função nova.
-- Nenhuma tabela, função, policy ou grant existente muda; contacts só é lido.
--
-- approve_candidate(p_tenant_id, p_candidate_id, p_name, p_email, p_leader_id) → reseller_id.
--   Owner/admin, empresa joias com revendedoras.
--   Cria a revendedora CHAMANDO a create_reseller (REV1.1, 20261119070002): mesma normalização de
--   telefone e email, mesma regra de líder e as mesmas mensagens de repetido. Sem caminho paralelo.
--     nome     = p_name aparado; vazio → contacts.name; nenhum → nome_obrigatorio
--     email    = p_email aparado; vazio → contacts.email; nenhum → email_obrigatorio
--     telefone = contacts.phone_number (a create_reseller normaliza; inválido → telefone_invalido)
--   Depois grava resellers.candidate_id e a candidata vira 'aprovada' com decided_at/decided_by.
--   Idempotente: a linha da candidata é travada (for update); se já existe revendedora com esse
--     candidate_id, devolve o id dela sem mudar nada (p_name, p_email e p_leader_id ignorados).
--   NÃO manda convite (a revendedora nasce 'invited' sem token; o front chama a reseller-invite)
--   e NÃO fecha o negócio do contato (ponto D).
-- SECURITY DEFINER (BYPASSA RLS): tudo filtra por p_tenant_id depois de has_tenant_role; a
--   create_reseller confere o papel de novo com o mesmo auth.uid().
-- Erros: '<código>: <frase>' com HINT fixo (05 › Regras gerais).
--
-- Teste: supabase/tests/aprovar_candidata.sql

create function public.approve_candidate(p_tenant_id uuid, p_candidate_id uuid, p_name text default null,
                                         p_email text default null, p_leader_id uuid default null)
 returns uuid
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_stage text; v_contato uuid;
  v_nome text; v_email text; v_fone text; v_apagado timestamptz;
  v_id uuid;
begin
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[]) then
    raise exception 'forbidden: só owner ou admin da empresa' using errcode = '42501', hint = 'sem_permissao';
  end if;
  if not public.tenant_is_joias(p_tenant_id) then
    raise exception 'invalid_input: a empresa não é da edição joias' using errcode = '22023', hint = 'empresa_nao_joias';
  end if;
  if not (select t.has_resellers from public.tenants t where t.id = p_tenant_id) then
    raise exception 'invalid_input: a empresa não trabalha com revendedoras' using errcode = '22023', hint = 'empresa_sem_revendedoras';
  end if;

  select c.stage, c.contact_id into v_stage, v_contato
    from public.reseller_candidates c
   where c.tenant_id = p_tenant_id and c.id = p_candidate_id
   for update;
  if not found then
    raise exception 'not_found: candidata não encontrada' using errcode = 'P0002', hint = 'candidata_nao_encontrada';
  end if;

  -- chamada repetida: devolve a mesma revendedora, sem mudar nada
  select r.id into v_id from public.resellers r
   where r.tenant_id = p_tenant_id and r.candidate_id = p_candidate_id;
  if found then
    return v_id;
  end if;

  if v_stage = 'recusada' then
    raise exception 'invalid_input: candidata recusada; volte a etapa antes de aprovar' using errcode = '22023', hint = 'transicao_invalida';
  end if;

  select ct.name, ct.email, ct.phone_number, ct.deleted_at into v_nome, v_email, v_fone, v_apagado
    from public.contacts ct
   where ct.tenant_id = p_tenant_id and ct.id = v_contato;
  if not found or v_apagado is not null then
    raise exception 'not_found: contato não encontrado' using errcode = 'P0002', hint = 'contato_nao_encontrado';
  end if;

  v_nome  := coalesce(nullif(pg_catalog.btrim(coalesce(p_name, '')), ''), nullif(pg_catalog.btrim(coalesce(v_nome, '')), ''));
  v_email := coalesce(nullif(pg_catalog.btrim(coalesce(p_email, '')), ''), nullif(pg_catalog.btrim(coalesce(v_email, '')), ''));
  if v_nome is null then
    raise exception 'invalid_input: informe o nome da revendedora' using errcode = '22023', hint = 'nome_obrigatorio';
  end if;
  if v_email is null then
    raise exception 'invalid_input: informe o email da revendedora' using errcode = '22023', hint = 'email_obrigatorio';
  end if;

  -- telefone, email (formato e repetido) e líder: as regras da create_reseller
  v_id := public.create_reseller(p_tenant_id, v_nome, v_fone, v_email, p_leader_id, false);

  update public.resellers r
     set candidate_id = p_candidate_id
   where r.tenant_id = p_tenant_id and r.id = v_id;

  update public.reseller_candidates c
     set stage          = 'aprovada',
         refusal_reason = null,
         decided_at     = pg_catalog.now(),
         decided_by     = auth.uid(),
         updated_at     = pg_catalog.now()
   where c.tenant_id = p_tenant_id and c.id = p_candidate_id;

  return v_id;
end;
$function$;


revoke all on function public.approve_candidate(uuid, uuid, text, text, uuid) from public, anon;
grant execute on function public.approve_candidate(uuid, uuid, text, text, uuid) to authenticated;
