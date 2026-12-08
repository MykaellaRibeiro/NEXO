-- Lentidão (medição de 11/11, item 5): `get_my_pending_counts` sem `pg_timezone_names`.
--
-- A RPC (contadores da barra, chamada a cada navegação) conferia o fuso de CADA empresa com
-- `exists (select 1 from pg_timezone_names ...)`, que monta a lista inteira de fusos do
-- sistema (~1.200 linhas) a cada chamada: 421 ms medidos para o usuário com tarefas em mais
-- empresas (máx 949 ms no dia).
--
-- Agora o fuso é VALIDADO AO GRAVAR (gatilho em nina_settings: fuso inválido é recusado com
-- 22023), e a RPC confere com `fuso_valido`, que só tenta usar o fuso (sem catálogo). Em
-- 11/11 todos os fusos gravados eram válidos (0 inválidos; só America/Sao_Paulo).
-- Mesma assinatura, mesmo retorno, mesmo dono e mesmos grants (`create or replace` mantém
-- o ACL: postgres, service_role, authenticated).

create or replace function public.fuso_valido(p_fuso text)
 returns boolean
 language plpgsql
 stable
 set search_path to 'public'
as $function$
begin
  if p_fuso is null or btrim(p_fuso) = '' then
    return false;
  end if;
  perform now() at time zone p_fuso;
  return true;
exception when others then
  return false;
end;
$function$;

create or replace function public.nina_settings_valida_fuso()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
begin
  if new.timezone is not null and not public.fuso_valido(new.timezone) then
    raise exception 'fuso_invalido: o fuso horario informado nao existe' using errcode = '22023';
  end if;
  return new;
end;
$function$;

drop trigger if exists nina_settings_valida_fuso on public.nina_settings;
create trigger nina_settings_valida_fuso
  before insert or update of timezone on public.nina_settings
  for each row execute function public.nina_settings_valida_fuso();

CREATE OR REPLACE FUNCTION public.get_my_pending_counts()
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid   uuid := auth.uid();
  v_fusos jsonb := '{}'::jsonb;   -- tenant_id -> fuso resolvido
  r       record;
begin
  if v_uid is null then
    raise exception 'sem sessao' using errcode = '42501';
  end if;

  for r in
    select distinct da.tenant_id, ns.timezone
      from public.deal_activities da
      join public.tenants t on t.id = da.tenant_id and t.deleted_at is null
      left join public.nina_settings ns on ns.tenant_id = da.tenant_id
     where da.user_id = v_uid
       and da.completed_at is null
       and da.scheduled_at is not null
  loop
    -- Sem pg_timezone_names: o fuso já é validado ao gravar; `fuso_valido` cobre linha antiga.
    v_fusos := v_fusos || jsonb_build_object(
      coalesce(r.tenant_id::text, ''),
      case when public.fuso_valido(r.timezone) then r.timezone else 'UTC' end
    );
  end loop;

  return (
    with tarefa as (
      select da.scheduled_at,
             coalesce(v_fusos ->> coalesce(da.tenant_id::text, ''), 'UTC') as tz
        from public.deal_activities da
        join public.tenants t on t.id = da.tenant_id and t.deleted_at is null
       where da.user_id = v_uid
         and da.completed_at is null
         and da.scheduled_at is not null
    )
    select json_build_object(
      'unread_notifications', (select count(*)::int from public.notifications n
                                where n.recipient_user_id = v_uid and n.read_at is null
                                  and public.notificacao_visivel(n.kind, n.tenant_id)),
      'overdue_tasks',        (select count(*)::int from tarefa where scheduled_at <= now()),
      'today_tasks',          (select count(*)::int from tarefa
                                where (scheduled_at at time zone tz)::date
                                    = (now() at time zone tz)::date)
    )
  );
end;
$function$;
