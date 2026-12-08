-- REV5.1 (Nexo Joias): funil de candidatas (sem fechar o negócio). ADITIVA: tabela
-- reseller_candidates, 4 funções novas e a FK resellers.candidate_id (pendente desde a F1.4).
-- Nenhuma tabela, função, policy ou grant do Nexo muda: contacts só é lido (e referenciado pela FK).
--
-- reseller_candidates: uma por contato por empresa (unique (tenant_id, contact_id), que também é o
--   índice por tenant_id); índice (tenant_id, stage, created_at desc) para a lista.
--   FK (contact_id, tenant_id) → contacts (id, tenant_id) [contacts_id_tenant_uniq], ON DELETE
--   CASCADE: o Nexo apaga contato só com deleted_at (delete_contact, 20261106233000:215-281); o
--   DELETE físico só vem em cascata da empresa. Contato com deleted_at não aparece na lista e não
--   vira candidata.
--   RLS: SELECT para owner/admin e Wolf (todas) e para membro só das que têm assigned_to = ele.
--   Sem escrita direta: revoke total (o ALTER DEFAULT PRIVILEGES de 20260819170000:74-75 daria
--   tudo) e SELECT por coluna a authenticated.
--
-- RPCs (SECURITY DEFINER, search_path vazio; BYPASSAM RLS: todo acesso filtra por p_tenant_id):
--   mark_as_candidate(p_tenant_id, p_contact_id, p_score, p_answers) → candidate_id. service_role
--     (a IA, VEN3.2) ou owner/admin. Empresa joias com revendedoras. Idempotente: já existe →
--     atualiza score/answers só quando vêm e devolve o mesmo id. Pelo service_role o recorte entre
--     empresas é SÓ o p_tenant_id: quem chama manda o da conversa. NÃO fecha o negócio do contato
--     (close_deal com motivo de sistema depende do OK do tech lead do Nexo, ponto D).
--     service_role = current_setting('role') ou auth.role(), como has_tenant_role (20261114130000:52-53).
--   list_candidates(p_tenant_id, p_stage, p_page) → 20 por página com total; owner/admin/Wolf
--     todas, outro membro só as atribuídas a ele. Empresa joias (desligar as revendedoras só esconde).
--   move_candidate(p_tenant_id, p_candidate_id, p_stage, p_reason). Owner/admin. 'aprovada' não é
--     por aqui (approve_candidate, REV5.2) e aprovada não sai; 'recusada' exige motivo e grava a
--     decisão; sair de recusada limpa a decisão.
--   assign_candidate(p_tenant_id, p_candidate_id, p_user_id) → atribui a um membro da empresa
--     (null tira). Owner/admin.
-- Erros: '<código>: <frase>' com HINT fixo (05 › Regras gerais).
--
-- Teste: supabase/tests/funil_de_candidatas.sql

create table public.reseller_candidates (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  contact_id     uuid not null,
  stage          text not null default 'nova' check (stage in ('nova', 'em_triagem', 'entrevista', 'aprovada', 'recusada')),
  score          int null check (score between 0 and 100),
  answers        jsonb null,
  assigned_to    uuid null references auth.users(id) on delete set null,
  decided_at     timestamptz null,
  decided_by     uuid null references auth.users(id) on delete set null,
  refusal_reason text null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint reseller_candidates_tenant_contact_key unique (tenant_id, contact_id),
  constraint reseller_candidates_contact_fkey foreign key (contact_id, tenant_id)
    references public.contacts (id, tenant_id) on delete cascade
);

comment on table public.reseller_candidates is
  'Candidatas a revendedora da empresa joias (REV5.1). Escrita só pelas RPCs; não fecha o negócio do contato (ponto D).';

create index reseller_candidates_tenant_stage_idx on public.reseller_candidates (tenant_id, stage, created_at desc);

alter table public.reseller_candidates enable row level security;

revoke all on public.reseller_candidates from public, anon, authenticated;
grant select (id, tenant_id, contact_id, stage, score, answers, assigned_to, decided_at, decided_by,
              refusal_reason, created_at, updated_at)
  on public.reseller_candidates to authenticated;
grant all on public.reseller_candidates to service_role;

create policy "Equipe le reseller_candidates" on public.reseller_candidates for select to authenticated
  using (public.has_tenant_role(tenant_id, array['owner', 'admin']::public.tenant_role[])
         or public.plataforma_age_em(tenant_id)
         or (assigned_to = (select auth.uid()) and public.is_tenant_member(tenant_id)));

-- pendente da F1.4 (20261119050000:15): resellers.candidate_id ganha a FK
set lock_timeout = '5s';
alter table public.resellers
  add constraint resellers_candidate_id_fkey foreign key (candidate_id)
  references public.reseller_candidates (id) on delete set null;
reset lock_timeout;


create function public.mark_as_candidate(p_tenant_id uuid, p_contact_id uuid, p_score int default null, p_answers jsonb default null)
 returns uuid
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_servico boolean := pg_catalog.current_setting('role', true) = 'service_role'
                       or coalesce(auth.role(), '') = 'service_role';
  v_id uuid;
begin
  if not (v_servico or public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[])) then
    raise exception 'forbidden: só owner ou admin da empresa' using errcode = '42501', hint = 'sem_permissao';
  end if;
  if not public.tenant_is_joias(p_tenant_id) then
    raise exception 'invalid_input: a empresa não é da edição joias' using errcode = '22023', hint = 'empresa_nao_joias';
  end if;
  if not (select t.has_resellers from public.tenants t where t.id = p_tenant_id) then
    raise exception 'invalid_input: a empresa não trabalha com revendedoras' using errcode = '22023', hint = 'empresa_sem_revendedoras';
  end if;
  if p_score is not null and (p_score < 0 or p_score > 100) then
    raise exception 'invalid_input: nota de 0 a 100' using errcode = '22023', hint = 'nota_invalida';
  end if;
  if p_answers is not null and pg_catalog.jsonb_typeof(p_answers) not in ('object', 'array') then
    raise exception 'invalid_input: respostas em objeto ou lista' using errcode = '22023', hint = 'respostas_invalidas';
  end if;
  if not exists (select 1 from public.contacts c
                  where c.tenant_id = p_tenant_id and c.id = p_contact_id and c.deleted_at is null) then
    raise exception 'not_found: contato não encontrado' using errcode = 'P0002', hint = 'contato_nao_encontrado';
  end if;

  insert into public.reseller_candidates as rc (tenant_id, contact_id, score, answers)
  values (p_tenant_id, p_contact_id, p_score, p_answers)
  on conflict (tenant_id, contact_id) do update
     set score      = coalesce(excluded.score, rc.score),
         answers    = coalesce(excluded.answers, rc.answers),
         updated_at = pg_catalog.now()
  returning rc.id into v_id;
  return v_id;
end;
$function$;


create function public.list_candidates(p_tenant_id uuid, p_stage text default null, p_page int default 1)
 returns table (id uuid, contact_id uuid, contact_name text, contact_phone text, score int, stage text,
                answers jsonb, refusal_reason text, origin_source text, origin_link_name text,
                assigned_to uuid, created_at timestamptz, total_count bigint)
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
#variable_conflict use_column
declare
  v_todas boolean := public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[])
                     or public.plataforma_age_em(p_tenant_id);
  v_uid uuid := auth.uid();
begin
  if not (v_todas or public.is_tenant_member(p_tenant_id)) then
    raise exception 'forbidden: só membro da empresa' using errcode = '42501', hint = 'sem_permissao';
  end if;
  if not public.tenant_is_joias(p_tenant_id) then
    raise exception 'invalid_input: a empresa não é da edição joias' using errcode = '22023', hint = 'empresa_nao_joias';
  end if;
  if p_stage is not null and p_stage not in ('nova', 'em_triagem', 'entrevista', 'aprovada', 'recusada') then
    raise exception 'invalid_input: etapa inválida' using errcode = '22023', hint = 'etapa_invalida';
  end if;
  if p_page is null or p_page < 1 then
    raise exception 'invalid_input: página começa em 1' using errcode = '22023', hint = 'pagina_invalida';
  end if;

  return query
    select c.id, c.contact_id, ct.name, ct.phone_number, c.score, c.stage, c.answers, c.refusal_reason,
           ct.source, tl.name, c.assigned_to, c.created_at, pg_catalog.count(*) over ()
      from public.reseller_candidates c
      join public.contacts ct on ct.tenant_id = c.tenant_id and ct.id = c.contact_id and ct.deleted_at is null
      left join public.tracking_links tl on tl.tenant_id = ct.tenant_id and tl.id = ct.tracking_link_id
     where c.tenant_id = p_tenant_id
       and (p_stage is null or c.stage = p_stage)
       and (v_todas or c.assigned_to = v_uid)
     order by c.created_at desc, c.id
     limit 20 offset (p_page - 1) * 20;
end;
$function$;


create function public.move_candidate(p_tenant_id uuid, p_candidate_id uuid, p_stage text, p_reason text default null)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_atual text;
  v_motivo text := nullif(pg_catalog.btrim(coalesce(p_reason, '')), '');
begin
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[]) then
    raise exception 'forbidden: só owner ou admin da empresa' using errcode = '42501', hint = 'sem_permissao';
  end if;
  if not public.tenant_is_joias(p_tenant_id) then
    raise exception 'invalid_input: a empresa não é da edição joias' using errcode = '22023', hint = 'empresa_nao_joias';
  end if;
  if p_stage is null or p_stage not in ('nova', 'em_triagem', 'entrevista', 'aprovada', 'recusada') then
    raise exception 'invalid_input: etapa inválida' using errcode = '22023', hint = 'etapa_invalida';
  end if;
  if p_stage = 'aprovada' then
    raise exception 'invalid_input: aprove pela approve_candidate' using errcode = '22023', hint = 'use_aprovar';
  end if;
  if p_stage = 'recusada' and v_motivo is null then
    raise exception 'invalid_input: informe o motivo da recusa' using errcode = '22023', hint = 'motivo_obrigatorio';
  end if;

  select c.stage into v_atual from public.reseller_candidates c
   where c.tenant_id = p_tenant_id and c.id = p_candidate_id
   for update;
  if not found then
    raise exception 'not_found: candidata não encontrada' using errcode = 'P0002', hint = 'candidata_nao_encontrada';
  end if;
  if v_atual = 'aprovada' then
    raise exception 'invalid_input: candidata aprovada não muda de etapa' using errcode = '22023', hint = 'transicao_invalida';
  end if;

  update public.reseller_candidates c
     set stage          = p_stage,
         refusal_reason = case when p_stage = 'recusada' then v_motivo end,
         decided_at     = case when p_stage = 'recusada' then pg_catalog.now() end,
         decided_by     = case when p_stage = 'recusada' then auth.uid() end,
         updated_at     = pg_catalog.now()
   where c.tenant_id = p_tenant_id and c.id = p_candidate_id;
end;
$function$;


create function public.assign_candidate(p_tenant_id uuid, p_candidate_id uuid, p_user_id uuid)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[]) then
    raise exception 'forbidden: só owner ou admin da empresa' using errcode = '42501', hint = 'sem_permissao';
  end if;
  if not public.tenant_is_joias(p_tenant_id) then
    raise exception 'invalid_input: a empresa não é da edição joias' using errcode = '22023', hint = 'empresa_nao_joias';
  end if;
  perform 1 from public.reseller_candidates c
   where c.tenant_id = p_tenant_id and c.id = p_candidate_id
   for update;
  if not found then
    raise exception 'not_found: candidata não encontrada' using errcode = 'P0002', hint = 'candidata_nao_encontrada';
  end if;
  -- is_tenant_member(_, outra_pessoa) só responde para service_role (20261114121000): lê direto
  if p_user_id is not null and not exists (
       select 1 from public.tenant_members m
        where m.tenant_id = p_tenant_id and m.user_id = p_user_id) then
    raise exception 'invalid_input: a pessoa não é membro da empresa' using errcode = '22023', hint = 'membro_invalido';
  end if;

  update public.reseller_candidates c
     set assigned_to = p_user_id,
         updated_at  = pg_catalog.now()
   where c.tenant_id = p_tenant_id and c.id = p_candidate_id;
end;
$function$;


revoke all on function public.mark_as_candidate(uuid, uuid, int, jsonb) from public, anon;
revoke all on function public.list_candidates(uuid, text, int) from public, anon;
revoke all on function public.move_candidate(uuid, uuid, text, text) from public, anon;
revoke all on function public.assign_candidate(uuid, uuid, uuid) from public, anon;
grant execute on function public.mark_as_candidate(uuid, uuid, int, jsonb) to authenticated, service_role;
grant execute on function public.list_candidates(uuid, text, int) to authenticated;
grant execute on function public.move_candidate(uuid, uuid, text, text) to authenticated;
grant execute on function public.assign_candidate(uuid, uuid, uuid) to authenticated;
