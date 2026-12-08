-- D22 · correções do Codex (10/11). Corpos iguais aos de 20261106234000, só com:
-- 1. BLOQUEIA · `report_funnel.entered` contava as entradas no histórico de negócios
--    perdidos por `contato_apagado` (só `deals_now` os excluía): Perdido agora=1 /
--    entrou=2. Agora o histórico desses negócios sai do funil inteiro (`entered` e
--    `avg_hours_in_stage`), como já saía do `deals_now`.
-- 2. CORRIGIR · `dashboard_attention.contact_name` caía no telefone quando o contato
--    não tinha nome; agora é 'Contato sem nome' (nenhuma tela usa o campo como telefone).
-- Mesma assinatura; `create or replace` mantém os grants (authenticated, service_role).

CREATE OR REPLACE FUNCTION public.report_funnel(p_tenant_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(stage_id uuid, stage_name text, "position" integer, deals_now integer, entered integer, avg_hours_in_stage numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_ini timestamptz;
  v_fim timestamptz;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  select j.ini, j.fim into v_ini, v_fim from public.janela_do_tenant(p_tenant_id, p_from, p_to) j;

  return query
  with apagados as (
    -- Negócios perdidos por `contato_apagado` (D21): fora do funil inteiro, como no `deals_now`.
    select d.id from public.deals d
      join public.deal_lost_reasons r on r.id = d.lost_reason_id and r.tenant_id = d.tenant_id
     where d.tenant_id = p_tenant_id and r.system_key = 'contato_apagado'
  ),
  passagens as (
    select h.to_stage_id etapa, h.entered_at,
           coalesce(lead(h.entered_at) over (partition by h.deal_id order by h.entered_at, h.id), now()) saida
      from public.deal_stage_history h
     where h.tenant_id = p_tenant_id
       and not exists (select 1 from apagados a where a.id = h.deal_id)
  ),
  no_periodo as (
    select p.* from passagens p
     where (v_ini is null or p.entered_at >= v_ini) and (v_fim is null or p.entered_at < v_fim)
  )
  select s.id, s.title, s.position,
         (select count(*)::int from public.deals d
            left join public.deal_lost_reasons r on r.id = d.lost_reason_id and r.tenant_id = d.tenant_id
           where d.tenant_id = p_tenant_id and d.stage_id = s.id
             and coalesce(r.system_key, '') <> 'contato_apagado'),
         (select count(*)::int from no_periodo np where np.etapa = s.id),
         (select round((avg(extract(epoch from (np.saida - np.entered_at))) / 3600.0)::numeric, 2)
            from no_periodo np where np.etapa = s.id)
    from public.pipeline_stages s
   where s.tenant_id = p_tenant_id and s.is_active
   order by s.position;
end;
$function$;

CREATE OR REPLACE FUNCTION public.dashboard_attention(p_tenant_id uuid)
 RETURNS TABLE(conversation_id uuid, contact_name text, waiting_minutes integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
declare
  v_ve_tudo boolean;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  v_ve_tudo := public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'viewer']::tenant_role[]);

  return query
  select x.id, x.nome, (extract(epoch from (now() - x.desde)) / 60)::int
    from (
      select cv.id,
             coalesce(nullif(btrim(c.name), ''), nullif(btrim(c.call_name), ''), 'Contato sem nome') nome,
             coalesce((select max(m.created_at) from public.messages m
                        where m.tenant_id = p_tenant_id and m.conversation_id = cv.id and m.from_type = 'human'),
                      cv.handoff_at, cv.created_at) desde
        from public.conversations cv
        join public.contacts c on c.id = cv.contact_id and c.tenant_id = cv.tenant_id
       where cv.tenant_id = p_tenant_id and cv.status = 'human' and cv.is_active and c.deleted_at is null
         and (v_ve_tudo or public.agent_sees_contact(p_tenant_id, c.id))
    ) x
   order by x.desde asc, x.id
   limit 5;
end;
$function$;
