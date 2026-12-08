-- ============================================================================
-- fix/responsavel-ia-desligada · passo 2 · atribuir_vendedor: admin antes do owner
-- ============================================================================
-- Antes (20261114131000:100-126): sem agent elegível, o lead ia para o OWNER e só
-- depois para o admin. Na empresa em que o dono só administra (Cliente A), todo
-- lead caía na dona com uma admin ativa (Luma) disponível.
-- AGORA (decisão do tech lead, 17/11): agent -> admin que NÃO é owner do tenant
-- -> owner (último recurso: empresa só com o dono continua recebendo). Dentro de
-- CADA degrau, quem tem menos negócios abertos (antes só o agent era por carga; o
-- owner e o admin eram o mais antigo). Fora de todos os degraus: viewer,
-- desativado, sem user_id, equipe Wolf (platform_admins) e quem NÃO RECEBE LEADS:
-- `team_members.weight = 0` (coluna que já existia, padrão 1, que nada lia).
-- A marca não tira o que a pessoa já tem: o dono atual segue a regra de antes
-- ("ja_tinha"). Dono elegível nunca é trocado. Resto igual à 20261114131000.
--
-- E (passo 3, 17/11): o aviso `lead_sem_vendedor` sai UMA vez por conversa (ou por
-- negócio, quando a chamada vem sem conversa) e destinatário. Com a IA desligada o
-- message-grouper chama a função a cada mensagem de conversa sem responsável; sem
-- ninguém elegível, cada mensagem gerava um aviso novo. A tentativa de atribuir
-- continua a cada chamada (quem entrar na equipe depois passa a receber).
--
-- BACKUP (para voltar): reaplicar a função de 20261114131000.
-- ============================================================================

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
