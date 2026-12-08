-- ============================================================================
-- fix/responsavel-ia-desligada · avisos: só para quem pode receber
-- ============================================================================
-- Antes:
--   * destinatarios_do_tenant (20260923150000:55-86): até 10 membros, TODO
--     team_members com user_id da empresa — inclusive 'disabled' e equipe Wolf.
--     Seis gatilhos usam (atribuição, etapa criada, mensagem nova, mudança de
--     etapa, nota, tarefa). Na Cliente A, cada atribuição avisava 5 pessoas, 3 delas
--     desativadas (Pessoa E, Pessoa C, Pessoa A).
--   * notificar_atribuicao (20260923150000:172-227): avisava a equipe inteira.
--   * notificar_whatsapp_desconectado (20261109180000:35-56) e o lead_sem_vendedor da
--     atribuir_vendedor (20261117170000): owner/admin de tenant_members, sem filtro.
-- AGORA (decisão do tech lead, 17/11):
--   * pode_receber_aviso(empresa, usuário): NÃO para quem está 'disabled' no time da
--     empresa e para a equipe Wolf (platform_admins). Desativado e Wolf nunca recebem
--     aviso de empresa — nem o lead_sem_vendedor.
--   * o aviso de atribuição vai SÓ para quem recebeu a conversa (e não para quem
--     atribuiu a si mesmo).
--   * os outros 5 gatilhos seguem com a equipe (até 10) ou o responsável, sem os
--     desativados e sem a Wolf.
-- Fica como está: avisar_empresas_para_excluir (aviso da PLATAFORMA, só para a Wolf).
-- BACKUP: as definições citadas acima.
-- ============================================================================

create or replace function public.pode_receber_aviso(p_tenant_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_user_id is not null
     and not exists (select 1 from public.platform_admins pa where pa.user_id = p_user_id)
     and not exists (select 1 from public.team_members tm
                      where tm.tenant_id = p_tenant_id and tm.user_id = p_user_id and tm.status = 'disabled');
$$;
revoke all on function public.pode_receber_aviso(uuid, uuid) from public, anon, authenticated;
comment on function public.pode_receber_aviso(uuid, uuid) is
  'Aviso de empresa: false para quem esta disabled no time da empresa e para a equipe Wolf (platform_admins). Usada pelos escritores de notifications.';

create or replace function public.destinatarios_do_tenant(p_tenant_id uuid, p_actor_user_id uuid, p_fallback_user_id uuid default null)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  with membros as (
    select distinct m.user_id
      from public.team_members m
     where m.tenant_id = p_tenant_id
       and m.user_id is not null
       and public.pode_receber_aviso(p_tenant_id, m.user_id)
  ),
  quantos as (select count(*)::int as n from membros)
  -- Até 10 membros: a equipe inteira (sem desativado e sem Wolf), menos quem agiu.
  select m.user_id
    from membros m, quantos q
   where q.n <= 10
     and (p_actor_user_id is null or m.user_id <> p_actor_user_id)
  union
  -- Acima de 10: só o responsável que a chamadora resolveu (se puder receber).
  select p_fallback_user_id
    from quantos q
   where q.n > 10
     and p_fallback_user_id is not null
     and public.pode_receber_aviso(p_tenant_id, p_fallback_user_id)
     and (p_actor_user_id is null or p_fallback_user_id <> p_actor_user_id);
$$;

create or replace function public.notificar_atribuicao()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant      uuid;
  v_responsavel uuid;
  v_nome_membro text;
  v_contato     text;
begin
  if new.assigned_user_id is not distinct from old.assigned_user_id then
    return null;
  end if;

  if new.assigned_user_id is null then
    return null;
  end if;

  select m.user_id, m.tenant_id, m.name
    into v_responsavel, v_tenant, v_nome_membro
    from public.team_members m
   where m.id = new.assigned_user_id;

  v_tenant := coalesce(new.tenant_id, v_tenant);
  if v_tenant is null then
    return null;
  end if;

  -- SÓ quem recebeu a conversa; nunca desativado nem Wolf; nunca quem atribuiu a si.
  if not public.pode_receber_aviso(v_tenant, v_responsavel)
     or v_responsavel is not distinct from auth.uid() then
    return null;
  end if;

  select c.name into v_contato from public.contacts c where c.id = new.contact_id;

  insert into public.notifications (
    tenant_id, recipient_user_id, kind, title, body, conversation_id, contact_id, meta
  )
  values (
    v_tenant,
    v_responsavel,
    'conversation_assigned',
    'Conversa de ' || coalesce(nullif(btrim(v_contato), ''), 'contato sem nome')
      || ' atribuída a ' || coalesce(nullif(btrim(v_nome_membro), ''), 'um membro da equipe'),
    null,
    new.id,
    new.contact_id,
    jsonb_build_object(
      'from_member_id',    old.assigned_user_id,
      'to_member_id',      new.assigned_user_id,
      'to_member_name',    v_nome_membro,
      'to_member_user_id', v_responsavel,
      'actor_user_id',     auth.uid()
    )
  );

  return null;
end;
$$;

create or replace function public.notificar_whatsapp_desconectado()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.notifications (tenant_id, recipient_user_id, kind, title, body, meta)
  select distinct
         new.tenant_id,
         tm.user_id,
         'whatsapp_disconnected',
         'WhatsApp desconectado',
         'As mensagens dos leads não estão chegando no Nexo. Abra Configurações → WhatsApp para reconectar.',
         jsonb_build_object('provider', new.whatsapp_provider)
    from public.tenant_members tm
   where tm.tenant_id = new.tenant_id
     and tm.user_id is not null
     and tm.role in ('owner', 'admin')
     and public.pode_receber_aviso(new.tenant_id, tm.user_id);
  return null;
end;
$$;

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
    -- Uma escolha só, por DEGRAU e, dentro do degrau, por CARGA:
    --   degrau 1 agent · 2 admin que não é owner · 3 owner (último recurso);
    --   no mesmo degrau, menos negócios abertos (kind = 'open'); empate -> quem
    --   recebeu há mais tempo; depois o id.
    -- Fora de todos: desativado, sem user_id, viewer, equipe Wolf (platform_admins)
    -- e quem NÃO RECEBE LEADS (team_members.weight = 0).
    select tm.id, g.degrau into v_escolhido, v_degrau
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
  'SDR router (13/11; dono elegivel e R6 14/11; admin antes do owner 17/11): trava por empresa; dono atual so conta se ativo, nao viewer e fora da equipe Wolf (senao o lado conta como vazio e, sem ninguem elegivel, fica sem dono); degraus agent -> admin que nao e owner -> owner (ultimo recurso), e no mesmo degrau menos negocios abertos (kind=open), empate -> recebeu ha mais tempo; fora de todos: viewer, desativado, equipe Wolf e weight = 0 (nao recebe leads); sem ninguem -> lead_sem_vendedor para owner/admin (uma vez por conversa, ou por negocio sem conversa, e destinatario) e retorno sem dono. So service_role.';
