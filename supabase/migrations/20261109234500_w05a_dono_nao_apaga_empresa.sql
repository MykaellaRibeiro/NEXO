-- W05 · passo 1 (entrega própria) · ninguém apaga empresa pela API, e a chave de
-- fábrica dos motivos de perda só muda pela plataforma (§8 item 96).
-- Exceção aprovada (policy removida). Backup das policies e grants de antes: fora do
-- repo (nexo-dumps\W05-1-2026-11-09).
--
-- 1. `tenants`: sai a "Owners delete tenant" e o DELETE de quem vem pela API. Apagar
--    empresa passa a ser só pela exclusão definitiva da W05 (`purge_tenant`), depois de
--    arquivada. Ninguém no app apaga `tenants` (o front não tem esse caminho).
drop policy if exists "Owners delete tenant" on public.tenants;
revoke delete on public.tenants from public, anon, authenticated;

-- 2. `deal_lost_reasons.system_key`: owner/admin tinham UPDATE na coluna (grant de
--    tabela) e podiam zerá-la e depois apagar o motivo de fábrica, contornando
--    `deal_lost_reasons_protege_fabrica`. Agora a chave não nasce nem muda pela API.
--    Sem usuário (service_role: seed, limpeza dos e2e) e a plataforma passam, no padrão
--    de `pipeline_stages_protege_sistema`. Renomear (label), ordenar e desativar seguem
--    com owner/admin.
create or replace function public.deal_lost_reasons_system_key_so_plataforma()
 returns trigger
 language plpgsql
 set search_path to 'public', 'pg_temp'
as $function$
begin
  if auth.uid() is null or public.is_platform_admin() then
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

drop trigger if exists deal_lost_reasons_system_key_so_plataforma on public.deal_lost_reasons;
create trigger deal_lost_reasons_system_key_so_plataforma
  before insert or update of system_key on public.deal_lost_reasons
  for each row execute function public.deal_lost_reasons_system_key_so_plataforma();
