-- Equipe Wolf em toda empresa NOVA (tech lead, 11/11; regra da W04): as contas reais de
-- platform_admins (sem a conta de QA, is_qa) entram como `admin` com team_members
-- 'disabled' — suporte sem aparecer como vendedor. Vale para create_tenant e para o script
-- de migração de cliente (scripts/migracao/contas, que insere em tenants com service_role).
--
-- POR QUE GATILHO DE CONSTRAINT ADIADO (deferrable initially deferred) e não AFTER INSERT
-- comum: dentro da create_tenant, o owner entra DEPOIS do insert em tenants. Um AFTER INSERT
-- comum rodaria antes disso e a `prevent_tenant_member_self_escalation` recusaria (quem
-- cria ainda não é owner para dar admin; e o owner só entra em empresa sem membros). Adiado,
-- ele roda no fim da transação, com o owner já gravado. No script (service_role, sem JWT),
-- roda no commit do insert da empresa; a etapa "garantirWolf" do script passa a não ter o
-- que inserir (ela só insere quem falta e só desliga quem não está 'disabled').
--
-- Não mexe em: empresa de QA (is_qa) nem arquivada; conta de QA da Wolf; quem já é membro
-- (ex.: a pessoa da Wolf que criou a empresa fica owner e ativa). Só desliga no time quem
-- ele mesmo inseriu.
--
-- SECURITY DEFINER (bypassa RLS): o recorte é o `id` da empresa recém-criada (NEW.id) em
-- todo INSERT/UPDATE. Nenhum EXECUTE para public/anon/authenticated (função de gatilho).
create or replace function public.equipe_wolf_em_empresa_nova()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_qa boolean;
  v_arquivada boolean;
  v_novos uuid[];
begin
  -- Relê a empresa no fim da transação: pode ter virado QA, sido arquivada ou apagada.
  select t.is_qa, t.deleted_at is not null into v_qa, v_arquivada from public.tenants t where t.id = new.id;
  if not found or v_qa or v_arquivada then
    return null;
  end if;

  with ins as (
    insert into public.tenant_members (tenant_id, user_id, role)
    select new.id, pa.user_id, 'admin'::tenant_role
      from public.platform_admins pa
     where not coalesce(pa.is_qa, false)
       and not exists (select 1 from public.tenant_members tm where tm.tenant_id = new.id and tm.user_id = pa.user_id)
    on conflict (tenant_id, user_id) do nothing
    returning user_id
  )
  select array_agg(user_id) into v_novos from ins;

  if v_novos is not null then
    update public.team_members
       set status = 'disabled'
     where tenant_id = new.id and user_id = any (v_novos) and status is distinct from 'disabled';
  end if;
  return null;
end;
$function$;

revoke all on function public.equipe_wolf_em_empresa_nova() from public, anon, authenticated;

drop trigger if exists trg_tenants_equipe_wolf on public.tenants;
create constraint trigger trg_tenants_equipe_wolf
  after insert on public.tenants
  deferrable initially deferred
  for each row execute function public.equipe_wolf_em_empresa_nova();
