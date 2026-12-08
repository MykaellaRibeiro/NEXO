-- REV1.1 (Nexo Joias): regras e cadastro da revendedora. ADITIVA: tabela reseller_settings e
-- 5 funções novas. Nenhuma tabela, função, policy ou grant existente muda (resellers inclusive).
--
-- reseller_settings: uma linha por empresa (unique tenant_id, que também é o índice).
--   RLS ligada; SELECT para membro (qualquer papel) ou plataforma_age_em, o mesmo predicado de
--   resellers (20261119050000:70). Sem escrita direta: revoke total de public/anon/authenticated
--   (o ALTER DEFAULT PRIVILEGES de 20260819170000:74-75 daria tudo) e SELECT por coluna a
--   authenticated. Quem escreve é save_reseller_settings.
--   cycle_anchor: o default é a data de São Paulo; save_reseller_settings, ao criar a linha, grava
--   a data no fuso da empresa (nina_settings.timezone; São Paulo quando não houver).
--   screening_questions nasce '[]': a lista padrão é decisão pendente (PRD A6), antes da VEN3.2.
--
-- RPCs (SECURITY DEFINER, search_path vazio; BYPASSAM RLS: todo acesso filtra por p_tenant_id):
--   save_reseller_settings(p_tenant_id, p_patch) → a linha. Owner/admin. Empresa joias.
--   create_reseller(p_tenant_id, p_name, p_phone, p_email, p_leader_id, p_is_leader) → id.
--     Owner/admin. Empresa joias com revendedoras. 'invited', sem token (o convite é a REV1.2).
--   update_reseller(p_tenant_id, p_reseller_id, p_patch). Owner/admin. Joias com revendedoras.
--   list_resellers(p_tenant_id, p_status, p_page) → 20 por página com total_count. Membro ou
--     plataforma_age_em. Empresa joias.
-- Erros: '<código>: <frase>' com errcode 42501/P0002/22023/23505 e HINT fixo em snake_case; o
--   front escolhe o texto do 03 pelo HINT e nunca mostra a mensagem.
--
-- reseller_normalize_phone(text): a regra de normalizarTelefoneBR (_shared/telefone.ts:63-106)
--   em SQL; null = inválido. Privada: só as RPCs acima (dona postgres) chamam.
-- Transições de status (update_reseller): invited→ended; active→paused|ended; paused→active|ended;
--   o mesmo status não muda nada; ended é final; invited→active só pelo aceite (REV1.2).
--
-- Teste: supabase/tests/regras_e_cadastro_da_revendedora.sql

create table public.reseller_settings (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null unique references public.tenants(id) on delete cascade,
  commission_tiers    jsonb not null default '[{"min":0,"percent":30}]'::jsonb,
  leader_percent      numeric(5,2) not null default 0 check (leader_percent between 0 and 100),
  cycle_days          int not null default 30 check (cycle_days between 7 and 90),
  cycle_anchor        date not null default (now() at time zone 'America/Sao_Paulo')::date,
  settlement_mode     text not null default 'reseller_collects' check (settlement_mode in ('reseller_collects')),
  screening_questions jsonb not null default '[]'::jsonb,
  created_at          timestamptz not null default now()
);

comment on table public.reseller_settings is
  'Regras de revenda da empresa joias (REV1.1): faixas de comissão, percentual da líder, período, perguntas de triagem. Escrita só por save_reseller_settings.';
comment on column public.reseller_settings.screening_questions is
  'Até 6 perguntas de triagem. Nasce vazia: a lista padrão é decisão pendente (PRD A6).';

alter table public.reseller_settings enable row level security;

revoke all on public.reseller_settings from public, anon, authenticated;
grant select (id, tenant_id, commission_tiers, leader_percent, cycle_days, cycle_anchor,
              settlement_mode, screening_questions, created_at)
  on public.reseller_settings to authenticated;
grant all on public.reseller_settings to service_role;

create policy "Membros e Wolf leem reseller_settings" on public.reseller_settings for select to authenticated
  using (public.is_tenant_member(tenant_id) or public.plataforma_age_em(tenant_id));


create function public.reseller_normalize_phone(p_raw text)
 returns text
 language plpgsql
 immutable
 set search_path to ''
as $function$
declare
  d text := pg_catalog.regexp_replace(coalesce(p_raw, ''), '[^0-9]', '', 'g');
  ddd text; loc text;
begin
  -- comprimento primeiro (telefone.ts:66): o nono dígito só no ramo de 8 locais
  case pg_catalog.length(d)
    when 10 then ddd := pg_catalog.substr(d, 1, 2); loc := pg_catalog.substr(d, 3);
    when 11 then return '55' || d;
    when 12 then
      if pg_catalog.left(d, 2) <> '55' then return null; end if;
      ddd := pg_catalog.substr(d, 3, 2); loc := pg_catalog.substr(d, 5);
    when 13 then
      return case when pg_catalog.left(d, 2) = '55' then d end;
    else return null;
  end case;
  -- 6-9: celular antigo, ganha o 9; 2-5 fixo e 0/1 passam como vieram (telefone.ts:97-105)
  return '55' || ddd || case when pg_catalog.left(loc, 1) between '6' and '9' then '9' else '' end || loc;
end;
$function$;


create function public.save_reseller_settings(p_tenant_id uuid, p_patch jsonb)
 returns public.reseller_settings
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  k text; t jsonb; f jsonb; v jsonb; i int; prev numeric; tz text; q jsonb;
  r public.reseller_settings;
begin
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[]) then
    raise exception 'forbidden: só owner ou admin da empresa' using errcode = '42501', hint = 'sem_permissao';
  end if;
  if not public.tenant_is_joias(p_tenant_id) then
    raise exception 'invalid_input: a empresa não é da edição joias' using errcode = '22023', hint = 'empresa_nao_joias';
  end if;
  if p_patch is null or pg_catalog.jsonb_typeof(p_patch) <> 'object' then
    raise exception 'invalid_input: envie um objeto com as regras' using errcode = '22023', hint = 'chave_invalida';
  end if;
  for k in select pg_catalog.jsonb_object_keys(p_patch) loop
    if k not in ('commission_tiers', 'leader_percent', 'cycle_days', 'screening_questions') then
      raise exception 'invalid_input: campo % não pode ser salvo', k using errcode = '22023', hint = 'chave_invalida';
    end if;
  end loop;

  if p_patch ? 'commission_tiers' then
    -- IFs separados: o Postgres não garante a ordem de OR/AND, e o cast não pode rodar antes do tipo
    t := p_patch -> 'commission_tiers';
    if pg_catalog.jsonb_typeof(t) <> 'array' then
      raise exception 'invalid_input: informe ao menos uma faixa' using errcode = '22023', hint = 'faixa_invalida';
    end if;
    if pg_catalog.jsonb_array_length(t) = 0 then
      raise exception 'invalid_input: informe ao menos uma faixa' using errcode = '22023', hint = 'faixa_invalida';
    end if;
    if pg_catalog.jsonb_array_length(t) > 6 then
      raise exception 'invalid_input: no máximo 6 faixas' using errcode = '22023', hint = 'faixas_demais';
    end if;
    for i in 0 .. pg_catalog.jsonb_array_length(t) - 1 loop
      f := t -> i;
      if pg_catalog.jsonb_typeof(f) <> 'object' then
        raise exception 'invalid_input: cada faixa tem só min e percent, numéricos' using errcode = '22023', hint = 'faixa_invalida';
      end if;
      if (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(f)) <> 2
         or pg_catalog.jsonb_typeof(f -> 'min') is distinct from 'number'
         or pg_catalog.jsonb_typeof(f -> 'percent') is distinct from 'number' then
        raise exception 'invalid_input: cada faixa tem só min e percent, numéricos' using errcode = '22023', hint = 'faixa_invalida';
      end if;
      if i = 0 and (f ->> 'min')::numeric <> 0 then
        raise exception 'invalid_input: a primeira faixa começa em 0' using errcode = '22023', hint = 'faixa_invalida';
      end if;
      if prev is not null and (f ->> 'min')::numeric <= prev then
        raise exception 'invalid_input: cada faixa começa num valor maior que a anterior' using errcode = '22023', hint = 'faixa_fora_de_ordem';
      end if;
      if (f ->> 'percent')::numeric not between 0 and 100 then
        raise exception 'invalid_input: percentual entre 0 e 100' using errcode = '22023', hint = 'percentual_invalido';
      end if;
      prev := (f ->> 'min')::numeric;
    end loop;
  end if;

  if p_patch ? 'leader_percent' then
    v := p_patch -> 'leader_percent';
    if pg_catalog.jsonb_typeof(v) <> 'number' then
      raise exception 'invalid_input: percentual entre 0 e 100' using errcode = '22023', hint = 'percentual_invalido';
    end if;
    if (v #>> '{}')::numeric not between 0 and 100 then
      raise exception 'invalid_input: percentual entre 0 e 100' using errcode = '22023', hint = 'percentual_invalido';
    end if;
  end if;

  if p_patch ? 'cycle_days' then
    v := p_patch -> 'cycle_days';
    if pg_catalog.jsonb_typeof(v) <> 'number' then
      raise exception 'invalid_input: período em dias inteiros, de 7 a 90' using errcode = '22023', hint = 'prazo_invalido';
    end if;
    if (v #>> '{}')::numeric <> pg_catalog.trunc((v #>> '{}')::numeric) or (v #>> '{}')::numeric not between 7 and 90 then
      raise exception 'invalid_input: período em dias inteiros, de 7 a 90' using errcode = '22023', hint = 'prazo_invalido';
    end if;
  end if;

  if p_patch ? 'screening_questions' then
    v := p_patch -> 'screening_questions';
    if pg_catalog.jsonb_typeof(v) <> 'array' then
      raise exception 'invalid_input: até 6 perguntas, nenhuma vazia' using errcode = '22023', hint = 'perguntas_invalidas';
    end if;
    if pg_catalog.jsonb_array_length(v) > 6
       or exists (select 1 from pg_catalog.jsonb_array_elements(v) e
                   where pg_catalog.jsonb_typeof(e) <> 'string' or pg_catalog.btrim(e #>> '{}') = '') then
      raise exception 'invalid_input: até 6 perguntas, nenhuma vazia' using errcode = '22023', hint = 'perguntas_invalidas';
    end if;
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(pg_catalog.btrim(e.x #>> '{}')) order by e.n), '[]'::jsonb)
      into q from pg_catalog.jsonb_array_elements(v) with ordinality e(x, n);
  end if;

  -- cria no primeiro save, com cycle_anchor no fuso da empresa
  select ns.timezone into tz from public.nina_settings ns where ns.tenant_id = p_tenant_id;
  insert into public.reseller_settings (tenant_id, cycle_anchor)
  values (p_tenant_id, (pg_catalog.now() at time zone coalesce(tz, 'America/Sao_Paulo'))::date)
  on conflict (tenant_id) do nothing;

  update public.reseller_settings s
     set commission_tiers    = case when p_patch ? 'commission_tiers' then p_patch -> 'commission_tiers' else s.commission_tiers end,
         leader_percent      = case when p_patch ? 'leader_percent' then (p_patch ->> 'leader_percent')::numeric else s.leader_percent end,
         cycle_days          = case when p_patch ? 'cycle_days' then (p_patch ->> 'cycle_days')::numeric::int else s.cycle_days end,
         screening_questions = case when p_patch ? 'screening_questions' then q else s.screening_questions end
   where s.tenant_id = p_tenant_id
  returning s.* into r;
  return r;
end;
$function$;


create function public.create_reseller(p_tenant_id uuid, p_name text, p_phone text, p_email text,
                                       p_leader_id uuid, p_is_leader boolean)
 returns uuid
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_phone text := public.reseller_normalize_phone(p_phone);
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_email, '')));
  v_id uuid; c text;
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
  if pg_catalog.btrim(coalesce(p_name, '')) = '' then
    raise exception 'invalid_input: informe o nome' using errcode = '22023', hint = 'nome_invalido';
  end if;
  if v_phone is null then
    raise exception 'invalid_input: WhatsApp inválido' using errcode = '22023', hint = 'telefone_invalido';
  end if;
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    raise exception 'invalid_input: email inválido' using errcode = '22023', hint = 'email_invalido';
  end if;
  if p_leader_id is not null and not exists (
       select 1 from public.resellers l
        where l.tenant_id = p_tenant_id and l.id = p_leader_id and l.is_leader and l.status <> 'ended') then
    raise exception 'invalid_input: a líder tem de ser uma líder desta empresa, não encerrada' using errcode = '22023', hint = 'lider_invalida';
  end if;

  begin
    insert into public.resellers (tenant_id, name, phone, email, leader_id, is_leader)
    values (p_tenant_id, pg_catalog.btrim(p_name), v_phone, v_email, p_leader_id, coalesce(p_is_leader, false))
    returning id into v_id;
  exception when unique_violation then
    get stacked diagnostics c = constraint_name;
    if c = 'resellers_tenant_phone_key' then
      raise exception 'conflict: Já existe uma revendedora com esse WhatsApp.' using errcode = '23505', hint = 'telefone_repetido';
    elsif c = 'resellers_tenant_email_key' then
      raise exception 'conflict: Já existe uma revendedora com esse email.' using errcode = '23505', hint = 'email_repetido';
    end if;
    raise;
  end;
  return v_id;
end;
$function$;


create function public.update_reseller(p_tenant_id uuid, p_reseller_id uuid, p_patch jsonb)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  k text; v jsonb; c text;
  r public.resellers;
  v_name text; v_phone text; v_leader uuid; v_is_leader boolean; v_status text; v_conecta text;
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
  if p_patch is null or pg_catalog.jsonb_typeof(p_patch) <> 'object' then
    raise exception 'invalid_input: envie um objeto com os campos' using errcode = '22023', hint = 'chave_invalida';
  end if;
  for k in select pg_catalog.jsonb_object_keys(p_patch) loop
    if k not in ('name', 'phone', 'leader_id', 'is_leader', 'status', 'conecta_vendedor_id') then
      raise exception 'invalid_input: campo % não pode ser alterado', k using errcode = '22023', hint = 'chave_invalida';
    end if;
  end loop;

  select * into r from public.resellers x
   where x.tenant_id = p_tenant_id and x.id = p_reseller_id
   for update;
  if not found then
    raise exception 'not_found: revendedora não encontrada' using errcode = 'P0002', hint = 'revendedora_nao_encontrada';
  end if;

  v_name := r.name; v_phone := r.phone; v_leader := r.leader_id;
  v_is_leader := r.is_leader; v_status := r.status; v_conecta := r.conecta_vendedor_id;

  if p_patch ? 'name' then
    v := p_patch -> 'name';
    if pg_catalog.jsonb_typeof(v) <> 'string' or pg_catalog.btrim(v #>> '{}') = '' then
      raise exception 'invalid_input: informe o nome' using errcode = '22023', hint = 'nome_invalido';
    end if;
    v_name := pg_catalog.btrim(v #>> '{}');
  end if;

  if p_patch ? 'phone' then
    v := p_patch -> 'phone';
    v_phone := case when pg_catalog.jsonb_typeof(v) = 'string' then public.reseller_normalize_phone(v #>> '{}') end;
    if v_phone is null then
      raise exception 'invalid_input: WhatsApp inválido' using errcode = '22023', hint = 'telefone_invalido';
    end if;
  end if;

  if p_patch ? 'conecta_vendedor_id' then
    v := p_patch -> 'conecta_vendedor_id';
    if pg_catalog.jsonb_typeof(v) = 'null' then
      v_conecta := null;
    elsif pg_catalog.jsonb_typeof(v) = 'string' and pg_catalog.btrim(v #>> '{}') <> '' then
      v_conecta := pg_catalog.btrim(v #>> '{}');
    else
      raise exception 'invalid_input: vendedor do Conecta Venda inválido' using errcode = '22023', hint = 'valor_invalido';
    end if;
  end if;

  if p_patch ? 'is_leader' then
    v := p_patch -> 'is_leader';
    if pg_catalog.jsonb_typeof(v) <> 'boolean' then
      raise exception 'invalid_input: is_leader é verdadeiro ou falso' using errcode = '22023', hint = 'valor_invalido';
    end if;
    v_is_leader := (v #>> '{}')::boolean;
    if r.is_leader and not v_is_leader and exists (
         select 1 from public.resellers e
          where e.tenant_id = p_tenant_id and e.leader_id = r.id and e.status <> 'ended') then
      raise exception 'invalid_input: ela ainda lidera revendedoras não encerradas' using errcode = '22023', hint = 'lider_com_equipe';
    end if;
  end if;

  if p_patch ? 'leader_id' then
    v := p_patch -> 'leader_id';
    if pg_catalog.jsonb_typeof(v) = 'null' then
      v_leader := null;
    elsif pg_catalog.jsonb_typeof(v) = 'string'
          and (v #>> '{}') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      v_leader := (v #>> '{}')::uuid;
      if v_leader = r.id or not exists (
           select 1 from public.resellers l
            where l.tenant_id = p_tenant_id and l.id = v_leader and l.is_leader and l.status <> 'ended') then
        raise exception 'invalid_input: a líder tem de ser outra líder desta empresa, não encerrada' using errcode = '22023', hint = 'lider_invalida';
      end if;
    else
      raise exception 'invalid_input: a líder tem de ser outra líder desta empresa, não encerrada' using errcode = '22023', hint = 'lider_invalida';
    end if;
  end if;

  if p_patch ? 'status' then
    v := p_patch -> 'status';
    v_status := case when pg_catalog.jsonb_typeof(v) = 'string' then v #>> '{}' end;
    if v_status is distinct from r.status and not coalesce((r.status, v_status) in (
         ('invited', 'ended'), ('active', 'paused'), ('active', 'ended'), ('paused', 'active'), ('paused', 'ended')), false) then
      raise exception 'invalid_input: mudança de situação não permitida' using errcode = '22023', hint = 'transicao_invalida';
    end if;
  end if;

  begin
    update public.resellers x
       set name = v_name, phone = v_phone, leader_id = v_leader, is_leader = v_is_leader,
           status = v_status, conecta_vendedor_id = v_conecta
     where x.tenant_id = p_tenant_id and x.id = r.id;
  exception when unique_violation then
    get stacked diagnostics c = constraint_name;
    if c = 'resellers_tenant_phone_key' then
      raise exception 'conflict: Já existe uma revendedora com esse WhatsApp.' using errcode = '23505', hint = 'telefone_repetido';
    end if;
    raise;
  end;
end;
$function$;


create function public.list_resellers(p_tenant_id uuid, p_status text default null, p_page int default 1)
 returns table (id uuid, name text, phone text, status text, is_leader boolean,
                leader_id uuid, leader_name text, total_count bigint)
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
begin
  if not (public.is_tenant_member(p_tenant_id) or public.plataforma_age_em(p_tenant_id)) then
    raise exception 'forbidden: só membro da empresa' using errcode = '42501', hint = 'sem_permissao';
  end if;
  if not public.tenant_is_joias(p_tenant_id) then
    raise exception 'invalid_input: a empresa não é da edição joias' using errcode = '22023', hint = 'empresa_nao_joias';
  end if;
  if p_status is not null and p_status not in ('invited', 'active', 'paused', 'ended') then
    raise exception 'invalid_input: situação inválida' using errcode = '22023', hint = 'status_invalido';
  end if;
  if p_page is null or p_page < 1 then
    raise exception 'invalid_input: página começa em 1' using errcode = '22023', hint = 'pagina_invalida';
  end if;

  return query
    select r.id, r.name, r.phone, r.status, r.is_leader, r.leader_id, l.name,
           pg_catalog.count(*) over ()
      from public.resellers r
      left join public.resellers l on l.tenant_id = r.tenant_id and l.id = r.leader_id
     where r.tenant_id = p_tenant_id
       and (p_status is null or r.status = p_status)
     order by pg_catalog.lower(r.name), r.id
     limit 20 offset (p_page - 1) * 20;
end;
$function$;


revoke all on function public.reseller_normalize_phone(text) from public, anon, authenticated, service_role;
revoke all on function public.save_reseller_settings(uuid, jsonb) from public, anon;
revoke all on function public.create_reseller(uuid, text, text, text, uuid, boolean) from public, anon;
revoke all on function public.update_reseller(uuid, uuid, jsonb) from public, anon;
revoke all on function public.list_resellers(uuid, text, int) from public, anon;
grant execute on function public.save_reseller_settings(uuid, jsonb) to authenticated, service_role;
grant execute on function public.create_reseller(uuid, text, text, text, uuid, boolean) to authenticated, service_role;
grant execute on function public.update_reseller(uuid, uuid, jsonb) to authenticated, service_role;
grant execute on function public.list_resellers(uuid, text, int) to authenticated, service_role;
