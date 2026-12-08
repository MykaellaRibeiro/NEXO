-- ============================================================================
-- Revisao final (27/09) — assign_deal_least_loaded nao escolhe membro
-- removido nem viewer.
--
-- O rodizio do handoff pegava qualquer team_members.role = 'agent'. Dois casos
-- entravam sem querer:
--   * status 'disabled' (removido do tenant desde o B2.3a): o lead ia para quem
--     nao tem mais acesso, e o orquestrador nem diz o nome (c87554d);
--   * viewer: member_role_de mapeia viewer -> 'agent' em team_members, entao a
--     IA entregava lead a quem so le e nao move, nao transfere, nao responde.
-- Espec 5: "escolhe o vendedor". Os dois ficam fora da escolha.
--
-- O que NAO muda (espec 11, conhecido e aceito): membro 'invited' continua
-- elegivel, e deal que ja tem dono (mesmo disabled) devolve o dono e sai.
-- Unica mudanca: duas condicoes no WHERE dos candidatos. Resto igual ao vivo.
-- SECURITY DEFINER: bypassa RLS; tudo filtrado pelo tenant do deal.
-- ============================================================================
create or replace function public.assign_deal_least_loaded(_deal_id uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_tenant_id uuid;
  v_owner     uuid;
  v_atual     uuid;
begin
  -- Tenant E dono atual na MESMA leitura. Eram duas perguntas sobre a mesma
  -- linha; separa-las abriria espaco para a linha mudar no meio.
  select d.tenant_id, d.owner_id
    into v_tenant_id, v_atual
  from public.deals d
  where d.id = _deal_id;

  if v_tenant_id is null then
    return null;
  end if;

  -- JA TEM DONO: devolve quem e e sai. Sem UPDATE, sem `assigned_at` novo —
  -- mexer na data faria o desempate do proximo rodizio achar que essa pessoa
  -- acabou de receber um lead que ela tem ha dias.
  if v_atual is not null then
    return v_atual;
  end if;

  select tm.id into v_owner
  from public.team_members tm
  left join lateral (
    select
      count(*) filter (where coalesce(ps.is_system, false) = false) as abertos,
      max(d.assigned_at)                                            as ultimo_recebido
    from public.deals d
    join public.pipeline_stages ps on ps.id = d.stage_id
    where d.tenant_id = v_tenant_id
      and d.owner_id  = tm.id
  ) carga on true
  where tm.tenant_id = v_tenant_id
    and tm.role      = 'agent'
    and tm.user_id is not null
    -- Removido do tenant nao recebe lead.
    and tm.status is distinct from 'disabled'
    -- Viewer vira 'agent' em team_members (member_role_de): o papel real e o
    -- de tenant_members.
    and not exists (
      select 1
        from public.tenant_members m
       where m.tenant_id = v_tenant_id
         and m.user_id   = tm.user_id
         and m.role      = 'viewer'
    )
  order by
    coalesce(carga.abertos, 0) asc,
    carga.ultimo_recebido      asc nulls first,
    tm.id                      asc
  limit 1;

  if v_owner is null then
    return null;
  end if;

  -- `owner_id is null` TAMBEM no WHERE, e nao so no IF acima. Entre a leitura e
  -- esta escrita cabe outro escritor — o vendedor escolhendo o responsavel na
  -- tela, um segundo handoff simultaneo. Sem esta condicao, a corrida ainda
  -- roubaria o deal; e o mesmo cuidado que o orchestrator ja aplica ao mover o
  -- card, onde a elegibilidade se repete no WHERE do UPDATE.
  update public.deals
  set owner_id    = v_owner,
      assigned_at = now()
  where id        = _deal_id
    and tenant_id = v_tenant_id
    and owner_id is null;

  if not found then
    -- Alguem atribuiu entre a leitura e a escrita. Devolve o dono que ficou, e
    -- nao o que esta funcao teria escolhido: quem chamou precisa do dono REAL.
    select d.owner_id into v_atual from public.deals d where d.id = _deal_id;
    return v_atual;
  end if;

  return v_owner;
end;
$function$;
