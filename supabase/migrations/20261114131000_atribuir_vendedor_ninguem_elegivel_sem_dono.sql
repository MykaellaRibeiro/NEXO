-- ============================================================================
-- Revisão C (R6) · atribuir_vendedor: ninguém elegível -> SEM dono (não o desativado)
-- ============================================================================
-- Antes (20261114120000:152-162): sem escolhido não havia UPDATE. Negócio e
-- conversa continuavam com o dono inelegível (vendedor 'disabled', conta da Wolf,
-- viewer): o card no Kanban seguia no nome de quem saiu. Só saía o aviso.
-- AGORA (decisão do tech lead, 14/11): sem ninguém elegível, o dono inelegível que
-- estava gravado sai (owner_id / assigned_user_id = null, só o id que foi lido,
-- sob a trava) e o aviso `lead_sem_vendedor` sai como antes. Dono elegível nunca
-- chega aqui (seria 'ja_tinha') e nunca é trocado. Resto igual à 20261114120000.
--
-- BACKUP (para voltar): reaplicar a função de 20261114120000 (md5 do prosrc no
-- banco antes desta migration: e277b56874406564ea14e9ab883096f1).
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
    -- 1º degrau: agent elegível com menos negócios abertos
    select tm.id into v_escolhido
      from public.team_members tm
      left join lateral (
        select count(*) filter (where ps.kind = 'open') as abertos,
               max(d.assigned_at)                       as ultimo_recebido
          from public.deals d
          left join public.pipeline_stages ps on ps.id = d.stage_id and ps.tenant_id = d.tenant_id
         where d.tenant_id = p_tenant_id and d.owner_id = tm.id
      ) carga on true
     where tm.tenant_id = p_tenant_id
       and tm.role = 'agent'
       and tm.status = 'active'
       and tm.user_id is not null
       and not exists (select 1 from public.tenant_members m
                        where m.tenant_id = p_tenant_id and m.user_id = tm.user_id and m.role = 'viewer')
       and not exists (select 1 from public.platform_admins pa where pa.user_id = tm.user_id)
     order by coalesce(carga.abertos, 0) asc, carga.ultimo_recebido asc nulls first, tm.id asc
     limit 1;
    if v_escolhido is not null then
      v_origem := 'vendedor';
    else
      -- 2º degrau: o membro de time do owner do tenant
      select tm.id into v_escolhido
        from public.tenant_members m
        join public.team_members tm on tm.tenant_id = m.tenant_id and tm.user_id = m.user_id
       where m.tenant_id = p_tenant_id and m.role = 'owner'
         and tm.status = 'active'
         and not exists (select 1 from public.platform_admins pa where pa.user_id = tm.user_id)
       order by m.created_at asc, tm.created_at asc, tm.id asc
       limit 1;
      if v_escolhido is not null then
        v_origem := 'owner';
      else
        -- 3º degrau: o admin mais antigo
        select tm.id into v_escolhido
          from public.team_members tm
         where tm.tenant_id = p_tenant_id and tm.role = 'admin'
           and tm.status = 'active' and tm.user_id is not null
           and not exists (select 1 from public.tenant_members m
                            where m.tenant_id = p_tenant_id and m.user_id = tm.user_id and m.role = 'viewer')
           and not exists (select 1 from public.platform_admins pa where pa.user_id = tm.user_id)
         order by tm.created_at asc, tm.id asc
         limit 1;
        if v_escolhido is not null then
          v_origem := 'admin';
        end if;
      end if;
    end if;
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
    -- e avisa owner e admin da empresa (ver 20261113150000:39-44)
    insert into public.notifications (tenant_id, recipient_user_id, kind, title, body, deal_id, conversation_id, contact_id, meta)
    select p_tenant_id, m.user_id, 'lead_sem_vendedor',
           'Lead sem vendedor: ninguém da equipe pode receber',
           'A IA passou um lead para a equipe, mas não há vendedor ativo para receber. Atribua a conversa e confira a equipe.',
           p_deal_id, p_conversation_id, v_contato,
           jsonb_build_object('origem', 'atribuir_vendedor')
      from public.tenant_members m
     where m.tenant_id = p_tenant_id and m.role in ('owner', 'admin');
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
  'SDR router (13/11; dono elegivel e R6 14/11): trava por empresa; dono atual so conta se ativo, nao viewer e fora da equipe Wolf (senao o lado conta como vazio e, sem ninguem elegivel, fica sem dono); agent ativo com menos negocios abertos (kind=open), empate -> recebeu ha mais tempo; sem agent -> owner, depois admin ativos; sem ninguem -> lead_sem_vendedor para owner/admin e retorno sem dono. So service_role.';
