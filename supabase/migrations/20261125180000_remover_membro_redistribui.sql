-- ============================================================================
-- §8 185 e §8 167 (tech lead, 24/11) · remover membro tira o acesso E os leads dele
-- ============================================================================
-- Antes:
--   * 185: o owner/admin podia gravar team_members.status = 'disabled' direto (RLS
--     "Owners admins manage tenant team_members" + UPDATE de tabela inteira para
--     authenticated). O acesso é tenant_members (is_tenant_member, 20261114121000:58-71),
--     então esse "desativado" continuava entrando. Em 24/11: 0 casos de cliente; os 54
--     desativados com vínculo são a equipe Wolf, desativada de propósito.
--   * 167: remove_member (20261109201500:73-122) apagava o vínculo e deixava os negócios
--     abertos e as conversas no nome de quem saiu até o próximo handoff da IA.
-- AGORA:
--   A) authenticated perde UPDATE em team_members.status (as outras colunas ficam como
--      estavam). Tirar alguém = remove_member (apaga tenant_members; o gatilho
--      trg_tenant_member_muda_team_member marca 'disabled' e guarda o histórico).
--      Quem grava status continua gravando: os gatilhos equipe_wolf_em_empresa_nova,
--      propagar_tenant_member_para_team_member, sincronizar_team_member e a
--      hand_over_tenant são SECURITY DEFINER (dono postgres); Edge e e2e usam service_role.
--      COLUNA NOVA em team_members não fica editável pelo authenticated sem grant.
--   B) escolher_vendedor(empresa): a escolha da atribuir_vendedor (degraus agent ->
--      admin que não é owner -> owner; carga; fora: desativado, sem user_id, viewer,
--      Wolf, weight 0) tirada para uma função interna, SEM mudar o resultado. A
--      atribuir_vendedor passa a chamá-la; o resto dela fica byte a byte.
--   C) remove_member, na mesma transação e sob a trava da atribuir_vendedor: os
--      negócios abertos (etapa kind = 'open') e TODAS as conversas atribuídas a quem
--      saiu vão, um contato por vez (negócio e conversa do contato juntos, carga
--      recontada), para quem a escolher_vendedor indicar; sem ninguém elegível ficam
--      sem dono, sem mudar status da conversa, e owner/admin recebem o
--      lead_sem_vendedor (mesma regra de uma vez por conversa, ou negócio sem conversa,
--      e destinatário). Ganho, perdido, atividades e mensagens não mudam.
-- BACKUP: atribuir_vendedor em 20261117190000:158-310; remove_member em 20261109201500:73-126.
-- ============================================================================

-- A) status de team_members só por quem já é SECURITY DEFINER ou service_role
revoke update on public.team_members from authenticated;
grant update (id, name, email, role, avatar, team_id, function_id, weight, last_active,
              created_at, updated_at, user_id, tenant_id)
  on public.team_members to authenticated;

-- B) a escolha, numa função só
create or replace function public.escolher_vendedor(p_tenant_id uuid)
returns table (team_member_id uuid, degrau int)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- Uma escolha só, por DEGRAU e, dentro do degrau, por CARGA:
  --   degrau 1 agent · 2 admin que não é owner · 3 owner (último recurso);
  --   no mesmo degrau, menos negócios abertos (kind = 'open'); empate -> quem
  --   recebeu há mais tempo; depois o id.
  -- Fora de todos: desativado, sem user_id, viewer, equipe Wolf (platform_admins)
  -- e quem NÃO RECEBE LEADS (team_members.weight = 0).
  select tm.id, g.degrau
    from public.team_members tm
    left join public.tenant_members m on m.tenant_id = p_tenant_id and m.user_id = tm.user_id
    cross join lateral (
      select case when tm.role = 'agent' then 1
                  when m.role = 'owner'  then 3
                  when tm.role = 'admin' then 2 end as degrau
    ) g
    left join lateral (
      select count(*) filter (where ps.kind = 'open') as abertos,
             max(d.assigned_at)                       as ultimo_recebido
        from public.deals d
        left join public.pipeline_stages ps on ps.id = d.stage_id and ps.tenant_id = d.tenant_id
       where d.tenant_id = p_tenant_id and d.owner_id = tm.id
    ) carga on true
   where tm.tenant_id = p_tenant_id
     and tm.status = 'active'
     and tm.user_id is not null
     and coalesce(tm.weight, 1) > 0
     and g.degrau is not null
     and m.role is distinct from 'viewer'
     and not exists (select 1 from public.platform_admins pa where pa.user_id = tm.user_id)
   order by g.degrau asc, coalesce(carga.abertos, 0) asc, carga.ultimo_recebido asc nulls first, tm.id asc
   limit 1;
$$;

revoke all on function public.escolher_vendedor(uuid) from public, anon, authenticated, service_role;

comment on function public.escolher_vendedor(uuid) is
  'Interna (sem EXECUTE para anon/authenticated/service_role): o membro que recebe um lead na empresa, por degrau (agent -> admin que nao e owner -> owner) e carga (menos negocios abertos kind=open; empate -> recebeu ha mais tempo; id); fora: desativado, sem user_id, viewer, equipe Wolf, weight 0. Nenhuma linha = ninguem elegivel. Usada por atribuir_vendedor e remove_member.';

create or replace function public.atribuir_vendedor(p_tenant_id uuid, p_conversation_id uuid, p_deal_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_dono_negocio  uuid;
  v_dono_conversa uuid;
  v_negocio_ok    boolean := false;
  v_conversa_ok   boolean := false;
  v_contato       uuid;
  v_escolhido     uuid;
  v_degrau        int;
  v_origem        text := 'nenhum';
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_tenant_id is null or (p_conversation_id is null and p_deal_id is null) then
    raise exception 'invalid_input: informe a empresa e a conversa ou o negocio' using errcode = '22023';
  end if;

  -- um handoff por empresa de cada vez (solta no fim da transação)
  perform pg_advisory_xact_lock(hashtextextended('atribuir_vendedor:' || p_tenant_id::text, 0));

  if p_deal_id is not null then
    select d.owner_id, d.contact_id into v_dono_negocio, v_contato
      from public.deals d where d.id = p_deal_id and d.tenant_id = p_tenant_id;
    if not found then
      raise exception 'not_found: negocio inexistente nesta empresa' using errcode = 'P0002';
    end if;
  end if;
  if p_conversation_id is not null then
    select c.assigned_user_id, c.contact_id into v_dono_conversa, v_contato
      from public.conversations c where c.id = p_conversation_id and c.tenant_id = p_tenant_id;
    if not found then
      raise exception 'not_found: conversa inexistente nesta empresa' using errcode = 'P0002';
    end if;
  end if;

  -- dono atual só conta se for elegível (os mesmos filtros dos degraus abaixo)
  select exists (
    select 1 from public.team_members tm
     where tm.id = v_dono_negocio and tm.tenant_id = p_tenant_id
       and tm.status = 'active' and tm.user_id is not null
       and not exists (select 1 from public.tenant_members m
                        where m.tenant_id = p_tenant_id and m.user_id = tm.user_id and m.role = 'viewer')
       and not exists (select 1 from public.platform_admins pa where pa.user_id = tm.user_id)
  ) into v_negocio_ok;
  select exists (
    select 1 from public.team_members tm
     where tm.id = v_dono_conversa and tm.tenant_id = p_tenant_id
       and tm.status = 'active' and tm.user_id is not null
       and not exists (select 1 from public.tenant_members m
                        where m.tenant_id = p_tenant_id and m.user_id = tm.user_id and m.role = 'viewer')
       and not exists (select 1 from public.platform_admins pa where pa.user_id = tm.user_id)
  ) into v_conversa_ok;

  v_escolhido := case when v_negocio_ok then v_dono_negocio when v_conversa_ok then v_dono_conversa end;
  if v_escolhido is not null then
    v_origem := 'ja_tinha';
  else
    -- a escolha (degrau e carga) é a da escolher_vendedor, a mesma da remove_member
    select e.team_member_id, e.degrau into v_escolhido, v_degrau
      from public.escolher_vendedor(p_tenant_id) e;
    v_origem := case v_degrau when 1 then 'vendedor' when 2 then 'admin' when 3 then 'owner' else 'nenhum' end;
  end if;

  if v_escolhido is not null then
    -- vazio OU dono inelegível (o id lido, sob a trava) recebe o escolhido;
    -- dono elegível nunca é trocado
    if p_deal_id is not null then
      update public.deals set owner_id = v_escolhido, assigned_at = now()
       where id = p_deal_id and tenant_id = p_tenant_id
         and (owner_id is null or (not v_negocio_ok and owner_id = v_dono_negocio));
    end if;
    if p_conversation_id is not null then
      update public.conversations set assigned_user_id = v_escolhido
       where id = p_conversation_id and tenant_id = p_tenant_id
         and (assigned_user_id is null or (not v_conversa_ok and assigned_user_id = v_dono_conversa));
    end if;
  else
    -- Revisão C (R6): ninguém elegível -> o dono INELEGÍVEL que estava gravado sai (o
    -- card e a conversa não ficam no nome de quem saiu/da Wolf/viewer); dono elegível
    -- não existe aqui (senão seria 'ja_tinha'). Troca só o id lido, sob a trava.
    if p_deal_id is not null and v_dono_negocio is not null and not v_negocio_ok then
      update public.deals set owner_id = null
       where id = p_deal_id and tenant_id = p_tenant_id and owner_id = v_dono_negocio;
    end if;
    if p_conversation_id is not null and v_dono_conversa is not null and not v_conversa_ok then
      update public.conversations set assigned_user_id = null
       where id = p_conversation_id and tenant_id = p_tenant_id and assigned_user_id = v_dono_conversa;
    end if;
    -- e avisa owner e admin da empresa (ver 20261113150000:39-44), UMA vez por
    -- conversa (ou negócio, sem conversa) e destinatário — a trava acima serializa
    insert into public.notifications (tenant_id, recipient_user_id, kind, title, body, deal_id, conversation_id, contact_id, meta)
    select p_tenant_id, m.user_id, 'lead_sem_vendedor',
           'Lead sem vendedor: ninguém da equipe pode receber',
           'A IA passou um lead para a equipe, mas não há vendedor ativo para receber. Atribua a conversa e confira a equipe.',
           p_deal_id, p_conversation_id, v_contato,
           jsonb_build_object('origem', 'atribuir_vendedor')
      from public.tenant_members m
     where m.tenant_id = p_tenant_id and m.role in ('owner', 'admin')
       and public.pode_receber_aviso(p_tenant_id, m.user_id)  -- 17/11: sem desativado e sem Wolf
       and not exists (
         select 1 from public.notifications n
          where n.tenant_id = p_tenant_id and n.kind = 'lead_sem_vendedor' and n.recipient_user_id = m.user_id
            and case when p_conversation_id is not null then n.conversation_id = p_conversation_id
                     else n.conversation_id is null and n.deal_id = p_deal_id end);
    return jsonb_build_object('conversa', null, 'negocio', null, 'origem', 'nenhum');
  end if;

  return jsonb_build_object(
    'conversa', (select c.assigned_user_id from public.conversations c where c.id = p_conversation_id and c.tenant_id = p_tenant_id),
    'negocio',  (select d.owner_id from public.deals d where d.id = p_deal_id and d.tenant_id = p_tenant_id),
    'origem',   v_origem);
end;
$$;

revoke all on function public.atribuir_vendedor(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.atribuir_vendedor(uuid, uuid, uuid) to service_role;

comment on function public.atribuir_vendedor(uuid, uuid, uuid) is
  'SDR router (13/11; dono elegivel e R6 14/11; admin antes do owner 17/11; escolha na escolher_vendedor 24/11): trava por empresa; dono atual so conta se ativo, nao viewer e fora da equipe Wolf (senao o lado conta como vazio e, sem ninguem elegivel, fica sem dono); degraus agent -> admin que nao e owner -> owner (ultimo recurso), e no mesmo degrau menos negocios abertos (kind=open), empate -> recebeu ha mais tempo; fora de todos: viewer, desativado, equipe Wolf e weight = 0 (nao recebe leads); sem ninguem -> lead_sem_vendedor para owner/admin (uma vez por conversa, ou por negocio sem conversa, e destinatario) e retorno sem dono. So service_role.';

-- C) remove_member: tira o vínculo e entrega os leads de quem saiu
create or replace function public.remove_member(p_tenant_id uuid, p_user_id uuid)
 returns json
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid       uuid := auth.uid();
  v_atual     tenant_role;
  v_owners    int;
  v_tms       uuid[];
  r           record;
  v_novo      uuid;
  v_negocios  uuid[];
  v_conversas uuid[];
  v_dist      jsonb := '{}'::jsonb;
  v_sem_neg   int := 0;
  v_sem_conv  int := 0;
  v_tot_neg   int := 0;
  v_tot_conv  int := 0;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if p_user_id is null then
    raise exception 'invalid_input: informe o membro' using errcode = '22023';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception 'papel_negado: so o dono ou um administrador remove membro' using errcode = '42501';
  end if;
  if p_user_id = v_uid then
    raise exception 'invalid_input: voce nao remove a si mesmo' using errcode = '22023';
  end if;

  -- a mesma trava da atribuir_vendedor: nenhum handoff escolhe no meio da remoção
  perform pg_advisory_xact_lock(hashtextextended('atribuir_vendedor:' || p_tenant_id::text, 0));

  -- C-PRS-C1 (Codex P1 do PR #3): a mesma trava da set_member_role (20261110041000:35), antes
  -- de contar os donos. Ordem fixa (empresa, depois membro): remover um dono enquanto o outro é
  -- rebaixado não deixa a empresa sem dono.
  perform 1 from public.tenants t where t.id = p_tenant_id for update;

  select tm.role into v_atual
    from public.tenant_members tm
   where tm.tenant_id = p_tenant_id and tm.user_id = p_user_id
   for update;
  if not found then
    raise exception 'linha_de_outro_tenant: o membro nao pertence a empresa informada' using errcode = '42501';
  end if;

  if v_atual = 'owner' then
    if not public.has_tenant_role(p_tenant_id, array['owner']::tenant_role[]) then
      raise exception 'papel_negado: so o dono remove dono' using errcode = '42501';
    end if;
    select count(*) into v_owners
      from public.tenant_members tm where tm.tenant_id = p_tenant_id and tm.role = 'owner';
    if v_owners <= 1 then
      raise exception 'ultimo_dono: a empresa precisa de pelo menos um dono' using errcode = '22023';
    end if;
  end if;

  delete from public.tenant_members tm
   where tm.tenant_id = p_tenant_id and tm.user_id = p_user_id;

  -- O gatilho trg_tenant_member_muda_team_member marca 'disabled' e não levanta erro.
  -- Se não marcou, a escolha abaixo poderia devolver os leads para quem saiu: desfaz tudo.
  select array_agg(t.id) into v_tms
    from public.team_members t where t.tenant_id = p_tenant_id and t.user_id = p_user_id;
  if exists (select 1 from public.team_members t where t.id = any (v_tms) and t.status is distinct from 'disabled') then
    raise exception 'equipe_nao_desativada: o membro saiu da empresa mas continua ativo na equipe' using errcode = 'P0001';
  end if;

  -- Um contato por vez: o negócio aberto e a conversa do mesmo contato vão juntos e a
  -- carga é recontada a cada contato. Negócio sem contato vai sozinho.
  for r in
    select u.contact_id, u.deal_id
      from (
        select d.contact_id, null::uuid as deal_id
          from public.deals d
          join public.pipeline_stages ps on ps.id = d.stage_id and ps.tenant_id = d.tenant_id
         where d.tenant_id = p_tenant_id and d.owner_id = any (v_tms) and ps.kind = 'open'
           and d.contact_id is not null
        union
        select c.contact_id, null::uuid
          from public.conversations c
         where c.tenant_id = p_tenant_id and c.assigned_user_id = any (v_tms)
        union
        select null::uuid, d.id
          from public.deals d
          join public.pipeline_stages ps on ps.id = d.stage_id and ps.tenant_id = d.tenant_id
         where d.tenant_id = p_tenant_id and d.owner_id = any (v_tms) and ps.kind = 'open'
           and d.contact_id is null
      ) u
     order by u.contact_id, u.deal_id
  loop
    select e.team_member_id into v_novo from public.escolher_vendedor(p_tenant_id) e;

    with mudou as (
      update public.deals d
         set owner_id = v_novo,
             assigned_at = case when v_novo is null then d.assigned_at else now() end
        from public.pipeline_stages ps
       where ps.id = d.stage_id and ps.tenant_id = d.tenant_id and ps.kind = 'open'
         and d.tenant_id = p_tenant_id and d.owner_id = any (v_tms)
         and (d.contact_id = r.contact_id or d.id = r.deal_id)
      returning d.id
    ) select coalesce(array_agg(id), '{}') into v_negocios from mudou;

    with mudou as (
      update public.conversations c
         set assigned_user_id = v_novo
       where c.tenant_id = p_tenant_id and c.assigned_user_id = any (v_tms)
         and c.contact_id = r.contact_id
      returning c.id
    ) select coalesce(array_agg(id), '{}') into v_conversas from mudou;

    v_tot_neg  := v_tot_neg  + cardinality(v_negocios);
    v_tot_conv := v_tot_conv + cardinality(v_conversas);

    if v_novo is not null then
      v_dist := jsonb_set(v_dist, array[v_novo::text], jsonb_build_object(
        'negocios',  coalesce((v_dist -> v_novo::text ->> 'negocios')::int, 0)  + cardinality(v_negocios),
        'conversas', coalesce((v_dist -> v_novo::text ->> 'conversas')::int, 0) + cardinality(v_conversas)));
    else
      v_sem_neg  := v_sem_neg  + cardinality(v_negocios);
      v_sem_conv := v_sem_conv + cardinality(v_conversas);
      -- o lead sem dono aparece: o mesmo aviso da atribuir_vendedor, uma vez por
      -- conversa (ou negócio, sem conversa) e destinatário; owner/admin que pode receber
      insert into public.notifications (tenant_id, recipient_user_id, kind, title, body, deal_id, conversation_id, contact_id, meta)
      select p_tenant_id, m.user_id, 'lead_sem_vendedor',
             'Lead sem vendedor: ninguém da equipe pode receber',
             'Um membro saiu da equipe e não há vendedor ativo para receber este lead. Atribua a conversa e confira a equipe.',
             a.deal_id, a.conversation_id, r.contact_id,
             jsonb_build_object('origem', 'remove_member')
        from (
          select c.id as conversation_id, (select min(x::text)::uuid from unnest(v_negocios) x) as deal_id
            from unnest(v_conversas) as c(id)
          union all
          select null::uuid, n.id from unnest(v_negocios) as n(id) where cardinality(v_conversas) = 0
        ) a
        cross join public.tenant_members m
       where m.tenant_id = p_tenant_id and m.role in ('owner', 'admin')
         and public.pode_receber_aviso(p_tenant_id, m.user_id)
         and not exists (
           select 1 from public.notifications n
            where n.tenant_id = p_tenant_id and n.kind = 'lead_sem_vendedor' and n.recipient_user_id = m.user_id
              and case when a.conversation_id is not null then n.conversation_id = a.conversation_id
                       else n.conversation_id is null and n.deal_id = a.deal_id end);
    end if;
  end loop;

  return json_build_object(
    'tenant_id', p_tenant_id, 'user_id', p_user_id, 'removido', true,
    'negocios', v_tot_neg, 'conversas', v_tot_conv,
    'redistribuidos_para', coalesce((
      select json_agg(json_build_object('team_member_id', k::uuid,
                                        'negocios',  (v ->> 'negocios')::int,
                                        'conversas', (v ->> 'conversas')::int) order by k)
        from jsonb_each(v_dist) as e(k, v)), '[]'::json),
    'sem_dono', json_build_object('negocios', v_sem_neg, 'conversas', v_sem_conv));
end;
$function$;

revoke all on function public.remove_member(uuid, uuid) from public, anon;
grant execute on function public.remove_member(uuid, uuid) to authenticated;

comment on function public.remove_member(uuid, uuid) is
  'Owner/admin tira um membro (dono so por dono; nunca o ultimo dono; nunca a si mesmo): apaga tenant_members (o gatilho marca team_members disabled; historico fica) e, sob a trava da atribuir_vendedor, entrega negocios abertos (kind=open) e todas as conversas dele, um contato por vez, a quem a escolher_vendedor indicar; sem ninguem: sem dono + lead_sem_vendedor. Devolve {tenant_id, user_id, removido, negocios, conversas, redistribuidos_para:[{team_member_id, negocios, conversas}], sem_dono:{negocios, conversas}}.';
