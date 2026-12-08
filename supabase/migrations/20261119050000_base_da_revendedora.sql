-- F1.4 (Nexo Joias): base da revendedora. ADITIVA: tabela resellers e 2 funções novas.
-- Nenhuma tabela, função, policy ou grant existente muda.
--
-- A revendedora NÃO é membro da empresa (não entra em tenant_members): nenhuma regra atual do
-- Nexo, que libera dados para membro, vale para ela. Ela só lê pelas RPCs reseller_* (REV), que
-- conferem current_reseller().
--
-- Acesso à tabela:
--   · RLS ligada; uma policy de SELECT para membro da empresa (qualquer papel) e para a Wolf,
--     o mesmo predicado de pipeline_stages (20261118220000:890). Sem policy de escrita: quem
--     escreve são as RPCs da REV (DEFINER).
--   · O ALTER DEFAULT PRIVILEGES de 20260819170000:74-75 dá a authenticated quase tudo em tabela
--     nova: revoke total e devolve só SELECT por coluna, MENOS invite_token (quem tem o token aceita
--     o convite). anon fica sem nada. Front lê com colunas explícitas (select('*') = 42501).
--   · candidate_id fica SEM FK: reseller_candidates nasce na REV5.1, que acrescenta a FK.
--
-- current_reseller(): a revendedora ATIVA do auth.uid() numa empresa joias com revendedoras e não
--   arquivada. Desligar has_resellers esconde e corta o acesso (PRD A2): devolve vazio.
-- whoami_joias(): uma linha por vínculo: membros primeiro, na ordem do front (tenant_members
--   created_at, id; empresa não arquivada), depois 'reseller' para cada linha de current_reseller().
--   Acesso da Wolf só por plataforma_age_em (sem ser membro) não vira linha. Sem vínculo: uma linha
--   'none' com o resto nulo.
--
-- Teste: supabase/tests/base_da_revendedora.sql

create table public.resellers (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references public.tenants(id) on delete cascade,
  user_id              uuid null references auth.users(id),
  name                 text not null,
  phone                text not null check (phone ~ '^55[0-9]{10,11}$'),
  email                text not null,
  status               text not null default 'invited' check (status in ('invited', 'active', 'paused', 'ended')),
  leader_id            uuid null,
  is_leader            boolean not null default false,
  candidate_id         uuid null,
  conecta_vendedor_id  text null,
  external_catalog_url text null,
  invite_token         text null unique,
  invite_expires_at    timestamptz null,
  joined_at            timestamptz null,
  created_at           timestamptz not null default now(),
  constraint resellers_tenant_id_id_key unique (tenant_id, id),
  constraint resellers_tenant_phone_key unique (tenant_id, phone),
  constraint resellers_leader_mesma_empresa_fkey foreign key (tenant_id, leader_id)
    references public.resellers (tenant_id, id)
);

comment on table public.resellers is
  'Revendedoras da empresa joias (F1.4). Não são membros. Escrita só pelas RPCs da REV; a revendedora lê pelas reseller_*.';
comment on column public.resellers.candidate_id is
  'De qual candidata veio. FK para reseller_candidates entra na REV5.1.';
comment on column public.resellers.invite_token is
  'Segredo do convite (32 caracteres). authenticated não tem SELECT nesta coluna.';

create unique index resellers_tenant_email_key on public.resellers (tenant_id, lower(email));
create unique index resellers_user_id_key on public.resellers (user_id) where user_id is not null;
create index resellers_tenant_id_idx on public.resellers (tenant_id);
create index resellers_tenant_status_idx on public.resellers (tenant_id, status);
create index resellers_leader_id_idx on public.resellers (leader_id);

alter table public.resellers enable row level security;

revoke all on public.resellers from public, anon, authenticated;
grant select (id, tenant_id, user_id, name, phone, email, status, leader_id, is_leader, candidate_id,
              conecta_vendedor_id, external_catalog_url, invite_expires_at, joined_at, created_at)
  on public.resellers to authenticated;
grant all on public.resellers to service_role;

create policy "Membros e Wolf leem resellers" on public.resellers for select to authenticated
  using (public.is_tenant_member(tenant_id) or public.plataforma_age_em(tenant_id));


create function public.current_reseller()
 returns table (reseller_id uuid, tenant_id uuid, is_leader boolean)
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select r.id, r.tenant_id, r.is_leader
    from public.resellers r
    join public.tenants t on t.id = r.tenant_id
   where r.user_id = auth.uid()
     and r.status = 'active'
     and t.edition = 'joias'
     and t.has_resellers
     and t.deleted_at is null;
$function$;


create function public.whoami_joias()
 returns table (kind text, tenant_id uuid, edition text, has_resellers boolean)
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
begin
  return query
    select v.kind, v.tenant_id, v.edition, v.has_resellers
      from (
        select 1 as grupo, m.created_at as ordem, m.id as desempate,
               'member'::text as kind, t.id as tenant_id, t.edition, t.has_resellers
          from public.tenant_members m
          join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
         where m.user_id = auth.uid()
        union all
        select 2, null::timestamptz, cr.reseller_id,
               'reseller'::text, t.id, t.edition, t.has_resellers
          from public.current_reseller() cr
          join public.tenants t on t.id = cr.tenant_id
      ) v
     order by v.grupo, v.ordem, v.desempate;
  if not found then
    return query select 'none'::text, null::uuid, null::text, null::boolean;
  end if;
end;
$function$;


revoke all on function public.current_reseller() from public, anon;
revoke all on function public.whoami_joias() from public, anon;
grant execute on function public.current_reseller() to authenticated, service_role;
grant execute on function public.whoami_joias() to authenticated, service_role;
