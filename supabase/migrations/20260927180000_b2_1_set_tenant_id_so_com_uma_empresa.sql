-- ============================================================================
-- B2.1 migration B — set_tenant_id_from_user deriva a empresa SÓ quando ela é
-- inequívoca.
--
-- O PROBLEMA: o trigger (13 tabelas: appointments, contacts, conversations,
-- deal_activities, deals, messages, nina_settings, pipeline_stages, send_queue,
-- tag_definitions, team_functions, team_members, teams) preenchia `tenant_id`
-- nulo com `current_tenant_id(auth.uid())` — a empresa MAIS ANTIGA do usuário
-- (20260715032122:83). Quem tem 2+ empresas gravava na errada sem erro; sem
-- sessão (service_role), a linha nascia com tenant nulo.
--
-- AGORA: tenant nulo no INSERT só é preenchido quando o usuário logado tem
-- EXATAMENTE uma empresa. 2+ empresas ou sem sessão -> 23502 com o nome da
-- tabela e o motivo. Tenant informado passa intacto, como antes.
--
-- MEDIDO ANTES (B2.1 passo 6, 27/09): os 32 INSERT/UPSERT nessas tabelas em
-- src/ e supabase/functions/ mandam tenant_id; as 5 funções SQL que inserem
-- nelas também (auto_create_deal_on_contact, create_deal_for_new_contact,
-- seed_tenant_defaults, sincronizar_team_member); 0 linhas com tenant nulo nos
-- últimos 7 dias nas 13. A cadeia do WhatsApp não depende deste preenchimento.
--
-- Mesma assinatura, SECURITY DEFINER e search_path da versão no ar.
-- ============================================================================
create or replace function public.set_tenant_id_from_user()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid     uuid := auth.uid();
  v_tenants uuid[];
begin
  if new.tenant_id is not null then
    return new;
  end if;

  if v_uid is null then
    raise exception using
      errcode = '23502',
      message = format('tenant_id obrigatorio em %s: insert sem tenant_id e sem sessao de usuario', tg_table_name),
      hint    = 'Envie tenant_id explicito. Chamadas com service_role nunca derivam empresa.';
  end if;

  select array_agg(distinct tm.tenant_id) into v_tenants
    from public.tenant_members tm
   where tm.user_id = v_uid;

  if coalesce(array_length(v_tenants, 1), 0) = 1 then
    new.tenant_id := v_tenants[1];
    return new;
  end if;

  raise exception using
    errcode = '23502',
    message = format('tenant_id obrigatorio em %s: o usuario pertence a %s empresa(s), nao da para escolher por ele',
                     tg_table_name, coalesce(array_length(v_tenants, 1), 0)),
    hint    = 'Envie o tenant_id da empresa ativa.';
end;
$function$;
