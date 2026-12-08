-- ============================================================================
-- P01 · B · onboarding concluido no servidor (docs/05-BACKEND.md §2.1)
-- ============================================================================
-- `tenants.onboarding_completed_at` passa a ser A UNICA fonte de "onboarding
-- concluido": o gate do wizard (App.tsx) le so esta coluna. Antes era derivado
-- no navegador (campos + WhatsApp + localStorage por navegador), e o cliente
-- convidado via o wizard numa empresa que a Wolf ja tinha configurado.
--
-- BACKFILL: todas as empresas que ja existem nascem concluidas (decisao da
-- dona do produto). Feito pelo DEFAULT do ADD COLUMN, nao por UPDATE: assim o
-- `trg_tenants_updated_at` nao roda e nenhuma outra coluna das linhas vivas
-- muda. Logo depois o default sai: empresa nova nasce NULL e ve o wizard.
--
-- `complete_onboarding` grava a data SEM exigir WhatsApp conectado: quem
-- conclui e a Wolf, e o WhatsApp e o unico trabalho do cliente. Diverge da
-- D16 / PRD R-06 (3 exigencias); registrado na §8 do PLANO.
-- ============================================================================

alter table public.tenants
  add column if not exists onboarding_completed_at timestamptz default now();
alter table public.tenants alter column onboarding_completed_at drop default;

comment on column public.tenants.onboarding_completed_at is
  'P01: unica fonte de "onboarding concluido" (o front le so isto). Escritor: complete_onboarding. Empresas anteriores a P01 receberam a data da migration.';

-- `tenants` tem GRANT por coluna (SELECT de authenticated coluna a coluna):
-- coluna nova sem grant nao e lida pelo front. Nenhum UPDATE direto: so a RPC.
grant select (onboarding_completed_at) on public.tenants to authenticated;

create or replace function public.complete_onboarding(p_tenant_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quando timestamptz;
begin
  if auth.uid() is null
     or not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[], auth.uid()) then
    raise exception 'forbidden' using errcode = 'P0001',
      detail = 'Só o dono ou um admin da empresa conclui o onboarding.';
  end if;

  -- Idempotente: a primeira data fica.
  update public.tenants
     set onboarding_completed_at = coalesce(onboarding_completed_at, now())
   where id = p_tenant_id
  returning onboarding_completed_at into v_quando;

  return v_quando;
end;
$$;

revoke all on function public.complete_onboarding(uuid) from public, anon;
grant execute on function public.complete_onboarding(uuid) to authenticated;

comment on function public.complete_onboarding(uuid) is
  'P01: owner/admin marca a empresa como configurada (tenants.onboarding_completed_at, idempotente). Sem exigencia de WhatsApp: diverge da D16/R-06 (§8).';
