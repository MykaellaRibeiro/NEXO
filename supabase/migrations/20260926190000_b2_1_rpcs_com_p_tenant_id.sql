-- ============================================================================
-- B2.1 migration A — as 5 RPCs do cliente com `p_tenant_id` obrigatorio.
--
-- O PROBLEMA: `funnel_stage_counts`, `set_ai_paused` e
-- `update_nina_client_settings` resolviam o tenant por `current_tenant_id()`,
-- que devolve a empresa MAIS ANTIGA do usuario (20260715032122:83). Quem tem 2+
-- empresas lia/alterava a empresa errada. `move_deal_stage` e
-- `transfer_conversation` tiravam o tenant da linha, mas so exigiam ser membro:
-- viewer movia deal e transferia conversa.
--
-- AGORA: tenant e SELETOR (o front manda o ativo), membership + papel e a PROVA.
-- Toda recusa de autorizacao e 42501 com mensagem legivel:
--   tenant_obrigatorio · papel_negado · linha_de_outro_tenant
-- O papel e checado ANTES de olhar a linha: quem nao e do tenant nao descobre
-- se o deal/conversa existe.
--
-- Matriz: funnel_stage_counts owner/admin/agent/viewer · set_ai_paused e
-- update_nina_client_settings owner/admin · move_deal_stage e
-- transfer_conversation owner/admin/agent. O AGENT so age na linha que a RLS
-- dele ja deixa ver (`agent_sees_deal` / `agent_sees_contact`, as mesmas das
-- policies "Agents manage own ..."): SECURITY DEFINER bypassa RLS, e a RPC nao
-- pode dar ao agent mais do que a tabela da.
--
-- move_deal_stage: limpa won_at/lost_at/lost_reason_id/lost_reason e grava
-- stage='in_progress', como o arrasto (api.ts:1865-1872). Destino Ganho/Perdido
-- (is_system) e recusado: fechar negocio e so markDealWon/markDealLost.
-- transfer_conversation: p_to_member_id NULL desatribui conversa e deals do
-- contato; o log grava to_member_id NULL. `notificar_atribuicao` nao muda
-- (desatribuir nao notifica).
--
-- AS ASSINATURAS ANTIGAS FICAM, TEMPORARIAS, ate os 6 call sites trocarem; a
-- migration C as remove com DROP explicito. Nao ha ambiguidade no PostgREST: a
-- nova exige `p_tenant_id`, que a antiga nao tem.
-- Grants iguais aos das antigas: EXECUTE para authenticated e service_role.
-- Corpos de partida: pg_get_functiondef vivo em 26/09/2026.
-- ============================================================================

ALTER TABLE public.conversation_transfers ALTER COLUMN to_member_id DROP NOT NULL;

COMMENT ON COLUMN public.conversation_transfers.to_member_id IS
  'Membro que recebeu a conversa. NULL = conversa desatribuida (transfer_conversation com p_to_member_id nulo).';

-- ---------------------------------------------------------------------------
CREATE FUNCTION public.funnel_stage_counts(p_tenant_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
RETURNS json
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_timezone text;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;

  if p_from is not null and p_to is not null and p_from > p_to then
    raise exception 'funnel_stage_counts: p_from nao pode ser depois de p_to'
      using errcode = '22023';
  end if;

  select coalesce(ns.timezone, 'America/Sao_Paulo')
    into v_timezone
    from public.nina_settings ns
   where ns.tenant_id = p_tenant_id;

  v_timezone := coalesce(v_timezone, 'America/Sao_Paulo');

  return coalesce((
    select json_agg(
             json_build_object(
               'stage_id',          s.id,
               'stage_name',        s.title,
               'position',          s.position,
               'is_system',         s.is_system,
               'color',             s.color,
               'deals_count',       agg.deals_count,
               'deals_value',       agg.deals_value,
               'avg_days_in_stage', agg.avg_days_in_stage,
               'won_count',         agg.won_count
             )
             order by s.position
           )
      from public.pipeline_stages s
      left join lateral (
        select
          count(*)::int                                   as deals_count,
          coalesce(sum(d.value), 0)::numeric              as deals_value,
          round(
            avg(extract(epoch from (now() - d.stage_entered_at)) / 86400.0)::numeric,
            2
          )                                               as avg_days_in_stage,
          count(*) filter (where d.won_at is not null)::int as won_count
        from public.deals d
       where d.stage_id  = s.id
         and d.tenant_id = p_tenant_id
         and (p_from is null or (d.created_at at time zone v_timezone)::date >= p_from)
         and (p_to   is null or (d.created_at at time zone v_timezone)::date <= p_to)
      ) agg on true
     where s.tenant_id = p_tenant_id
  ), '[]'::json);
end;
$function$;

-- ---------------------------------------------------------------------------
CREATE FUNCTION public.set_ai_paused(p_tenant_id uuid, p_paused boolean)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_is_active  boolean;
  v_updated_at timestamptz;
begin
  -- `p_paused` nulo gravaria is_active = null, que o orquestrador le como pausa.
  if p_paused is null then
    raise exception 'p_paused nao pode ser nulo' using errcode = '22004';
  end if;
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception 'papel_negado: so owner ou admin pausa a IA' using errcode = '42501';
  end if;

  update public.nina_settings
     set is_active  = not p_paused,
         updated_at = now()
   where tenant_id = p_tenant_id
  returning is_active, updated_at
       into v_is_active, v_updated_at;

  if not found then
    raise exception 'nina_settings inexistente para o tenant %', p_tenant_id
      using errcode = 'P0002';
  end if;

  return json_build_object(
    'tenant_id',  p_tenant_id,
    'ai_paused',  not v_is_active,
    'updated_at', v_updated_at
  );
end;
$function$;

-- ---------------------------------------------------------------------------
CREATE FUNCTION public.update_nina_client_settings(p_tenant_id uuid, p_off_hours_message text, p_handoff_message text, p_sdr_name text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_off_hours  text;
  v_handoff    text;
  v_sdr_name   text;
  v_updated_at timestamptz;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception 'papel_negado: so owner ou admin altera as mensagens da IA' using errcode = '42501';
  end if;

  -- Os tres nulos = leitura. NULL = nao altera a coluna; '' = limpa (grava NULL).
  if p_off_hours_message is null
     and p_handoff_message is null
     and p_sdr_name is null then
    select off_hours_message, handoff_message, sdr_name, updated_at
      into v_off_hours, v_handoff, v_sdr_name, v_updated_at
      from public.nina_settings
     where tenant_id = p_tenant_id;

    if not found then
      raise exception 'nina_settings inexistente para o tenant %', p_tenant_id
        using errcode = 'P0002';
    end if;
  else
    update public.nina_settings
       set off_hours_message = case
             when p_off_hours_message is null          then off_hours_message
             when btrim(p_off_hours_message) = ''      then null
             else p_off_hours_message
           end,
           handoff_message = case
             when p_handoff_message is null            then handoff_message
             when btrim(p_handoff_message) = ''        then null
             else p_handoff_message
           end,
           sdr_name = case
             when p_sdr_name is null                   then sdr_name
             when btrim(p_sdr_name) = ''               then null
             else p_sdr_name
           end,
           updated_at = now()
     where tenant_id = p_tenant_id
    returning off_hours_message, handoff_message, sdr_name, updated_at
         into v_off_hours, v_handoff, v_sdr_name, v_updated_at;

    if not found then
      raise exception 'nina_settings inexistente para o tenant %', p_tenant_id
        using errcode = 'P0002';
    end if;
  end if;

  return json_build_object(
    'tenant_id',         p_tenant_id,
    'off_hours_message', v_off_hours,
    'handoff_message',   v_handoff,
    'sdr_name',          v_sdr_name,
    'updated_at',        v_updated_at
  );
end;
$function$;

-- ---------------------------------------------------------------------------
CREATE FUNCTION public.move_deal_stage(p_tenant_id uuid, p_deal_id uuid, p_stage_id uuid)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_owner_id         uuid;
  v_is_system        boolean;
  v_stage_entered_at timestamptz;
begin
  if p_deal_id is null or p_stage_id is null then
    raise exception 'move_deal_stage: p_deal_id e p_stage_id sao obrigatorios'
      using errcode = '22004';
  end if;
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent']::tenant_role[]) then
    raise exception 'papel_negado: seu papel nesta empresa nao move negocio' using errcode = '42501';
  end if;

  select d.owner_id
    into v_owner_id
    from public.deals d
   where d.id = p_deal_id
     and d.tenant_id = p_tenant_id;

  if not found then
    raise exception 'linha_de_outro_tenant: o negocio nao pertence a empresa informada' using errcode = '42501';
  end if;

  -- Agent: so o deal que a RLS dele ve ("Agents manage own deals").
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[])
     and not public.agent_sees_deal(p_tenant_id, v_owner_id) then
    raise exception 'papel_negado: agente so move negocio que e dele ou sem dono' using errcode = '42501';
  end if;

  select ps.is_system
    into v_is_system
    from public.pipeline_stages ps
   where ps.id = p_stage_id
     and ps.tenant_id = p_tenant_id;

  if not found then
    raise exception 'linha_de_outro_tenant: a etapa nao pertence a empresa informada' using errcode = '42501';
  end if;

  -- Ganho/Perdido sao as unicas etapas is_system: fechar negocio tem escritor
  -- unico (markDealWon/markDealLost), que grava won_at/lost_at e o motivo.
  if v_is_system then
    raise exception 'destino_terminal: para Ganho/Perdido use markDealWon/markDealLost'
      using errcode = '22023';
  end if;

  -- Mesma limpeza do arrasto (api.ts:1865-1872): sair de Ganho/Perdido zera
  -- o fechamento. lost_reason_id junto, senao o trigger deals_deriva_lost_reason
  -- traria o texto de volta.
  update public.deals d
     set stage_id       = p_stage_id,
         won_at         = null,
         lost_at        = null,
         lost_reason_id = null,
         lost_reason    = null,
         stage          = 'in_progress'
   where d.id = p_deal_id
     and d.tenant_id = p_tenant_id
  returning d.stage_entered_at into v_stage_entered_at;

  return json_build_object(
    'tenant_id',        p_tenant_id,
    'deal_id',          p_deal_id,
    'stage_id',         p_stage_id,
    'stage_entered_at', v_stage_entered_at
  );
end;
$function$;

-- ---------------------------------------------------------------------------
CREATE FUNCTION public.transfer_conversation(p_tenant_id uuid, p_conversation_id uuid, p_to_member_id uuid, p_reason text DEFAULT NULL::text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_uid      uuid := auth.uid();
  v_contato  uuid;
  v_from     uuid;
  v_to_name  text;
  v_deal_ids uuid[];
  v_deal_id  uuid;
begin
  if v_uid is null then
    raise exception 'sem sessao' using errcode = '42501';
  end if;
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent']::tenant_role[]) then
    raise exception 'papel_negado: seu papel nesta empresa nao transfere conversa' using errcode = '42501';
  end if;

  select c.contact_id, c.assigned_user_id
    into v_contato, v_from
    from public.conversations c
   where c.id = p_conversation_id
     and c.tenant_id = p_tenant_id;

  if not found then
    raise exception 'linha_de_outro_tenant: a conversa nao pertence a empresa informada' using errcode = '42501';
  end if;

  -- Agent: so a conversa que a RLS dele ve ("Agents manage own conversations").
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[])
     and not public.agent_sees_contact(p_tenant_id, v_contato) then
    raise exception 'papel_negado: agente so transfere conversa que ve' using errcode = '42501';
  end if;

  -- NULL = desatribuir. Com valor, o membro tem que ser deste tenant.
  if p_to_member_id is not null then
    select m.name
      into v_to_name
      from public.team_members m
     where m.id = p_to_member_id
       and m.tenant_id = p_tenant_id;

    if not found then
      raise exception 'linha_de_outro_tenant: o membro nao pertence a empresa informada' using errcode = '42501';
    end if;
  end if;

  update public.conversations
     set assigned_user_id = p_to_member_id
   where id = p_conversation_id
     and tenant_id = p_tenant_id;

  if v_contato is not null then
    with upd as (
      update public.deals d
         set owner_id = p_to_member_id
       where d.contact_id = v_contato
         and d.tenant_id  = p_tenant_id
      returning d.id, d.created_at
    )
    select coalesce(array_agg(u.id order by u.created_at desc), '{}'::uuid[])
      into v_deal_ids
      from upd u;
  else
    v_deal_ids := '{}'::uuid[];
  end if;

  v_deal_id := case when coalesce(array_length(v_deal_ids, 1), 0) > 0
                    then v_deal_ids[1]
                    else null
               end;

  insert into public.conversation_transfers (
    tenant_id, conversation_id, deal_id, from_member_id, to_member_id, actor_user_id, reason
  ) values (
    p_tenant_id,
    p_conversation_id,
    v_deal_id,
    v_from,
    p_to_member_id,
    v_uid,
    nullif(btrim(coalesce(p_reason, '')), '')
  );

  return json_build_object(
    'tenant_id',       p_tenant_id,
    'conversation_id', p_conversation_id,
    'deal_id',         v_deal_id,
    'deal_ids',        to_json(v_deal_ids),
    'from_member_id',  v_from,
    'to_member_id',    p_to_member_id,
    'to_member_name',  v_to_name
  );
end;
$function$;

-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.funnel_stage_counts(uuid, date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_ai_paused(uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_nina_client_settings(uuid, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.move_deal_stage(uuid, uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.transfer_conversation(uuid, uuid, uuid, text) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.funnel_stage_counts(uuid, date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_ai_paused(uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_nina_client_settings(uuid, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.move_deal_stage(uuid, uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.transfer_conversation(uuid, uuid, uuid, text) TO authenticated, service_role;
