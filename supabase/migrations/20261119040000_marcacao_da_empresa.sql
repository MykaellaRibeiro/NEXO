-- F1.2 (Nexo Joias): marcação da empresa. ADITIVA: 3 colunas em tenants e 3 funções novas.
-- Nenhuma função, policy, gatilho ou grant existente muda.
--
-- tenants.edition ('nexo' | 'joias', default 'nexo'): qual produto a empresa usa. Toda empresa
-- que existe hoje fica 'nexo' pelo default; nada muda para ela.
-- tenants.has_resellers (default false) e has_resellers_set_at: se a empresa joias trabalha com
-- revendedoras e quando isso foi escolhido.
--
-- QUEM MUDA AS COLUNAS: só as funções abaixo (DEFINER). Não há grant de UPDATE/INSERT para
-- authenticated nelas: `authenticated` não tem UPDATE de tabela em tenants, só por coluna
-- (name, slug, updated_at; 20260926140000 e 20260927235000), e coluna nova nasce sem grant.
-- Por isso não há gatilho de proteção: o UPDATE direto pela API recebe 42501.
--
--   tenant_is_joias(p_tenant_id) → boolean: a leitura para as funções e Edges da edição joias.
--   set_tenant_edition(p_tenant_id, p_edition, p_has_resellers): só quem passa em
--     plataforma_age_em(p_tenant_id) (equipe Wolf; a conta de QA só em empresa de QA).
--   set_has_resellers(p_tenant_id, p_value): owner ou admin (has_tenant_role), só empresa joias.
--     Desligar só muda a coluna (PRD A2).
-- Erros: forbidden 42501, not_found P0002, invalid_input 22023.
--
-- Teste: supabase/tests/marcacao_da_empresa.sql

alter table public.tenants
  add column edition text not null default 'nexo' check (edition in ('nexo', 'joias')),
  add column has_resellers boolean not null default false,
  add column has_resellers_set_at timestamptz null;

comment on column public.tenants.edition is
  'Produto da empresa: nexo ou joias. Só set_tenant_edition grava (F1.2 Nexo Joias).';
comment on column public.tenants.has_resellers is
  'Empresa joias que trabalha com revendedoras. Só set_tenant_edition e set_has_resellers gravam.';
comment on column public.tenants.has_resellers_set_at is
  'Quando has_resellers foi escolhido pela última vez.';


create function public.tenant_is_joias(p_tenant_id uuid)
 returns boolean
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select coalesce((select t.edition = 'joias' from public.tenants t where t.id = p_tenant_id), false);
$function$;


create function public.set_tenant_edition(p_tenant_id uuid, p_edition text, p_has_resellers boolean)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if not public.plataforma_age_em(p_tenant_id) then
    raise exception 'forbidden: só a equipe Wolf marca a edição da empresa' using errcode = '42501';
  end if;
  if p_edition is null or p_edition not in ('nexo', 'joias') then
    raise exception 'invalid_input: edição tem de ser nexo ou joias' using errcode = '22023';
  end if;
  if p_has_resellers is null then
    raise exception 'invalid_input: informe se a empresa trabalha com revendedoras' using errcode = '22023';
  end if;
  update public.tenants
     set edition = p_edition,
         has_resellers = p_has_resellers,
         has_resellers_set_at = pg_catalog.now()
   where id = p_tenant_id;
  if not found then
    raise exception 'not_found: empresa não encontrada' using errcode = 'P0002';
  end if;
end;
$function$;


create function public.set_has_resellers(p_tenant_id uuid, p_value boolean)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[]) then
    raise exception 'forbidden: só owner ou admin da empresa' using errcode = '42501';
  end if;
  if p_value is null then
    raise exception 'invalid_input: informe ligado ou desligado' using errcode = '22023';
  end if;
  if not public.tenant_is_joias(p_tenant_id) then
    raise exception 'invalid_input: a empresa não é da edição joias' using errcode = '22023';
  end if;
  update public.tenants
     set has_resellers = p_value,
         has_resellers_set_at = pg_catalog.now()
   where id = p_tenant_id;
end;
$function$;


revoke all on function public.tenant_is_joias(uuid) from public, anon;
revoke all on function public.set_tenant_edition(uuid, text, boolean) from public, anon;
revoke all on function public.set_has_resellers(uuid, boolean) from public, anon;
grant execute on function public.tenant_is_joias(uuid) to authenticated, service_role;
grant execute on function public.set_tenant_edition(uuid, text, boolean) to authenticated, service_role;
grant execute on function public.set_has_resellers(uuid, boolean) to authenticated, service_role;
