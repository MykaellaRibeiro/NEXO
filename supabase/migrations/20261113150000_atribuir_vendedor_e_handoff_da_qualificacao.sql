-- ============================================================================
-- Handoff ao fim da qualificação + SDR router (pedido do cliente, 13/11)
-- ============================================================================
-- 1. conversations.handoff_origin aceita 'qualificacao_completa': o servidor faz o
--    handoff no turno em que a última pergunta obrigatória é respondida.
--    (CHECK anterior: 20260923070000:101-102 — human, ai, stage.)
-- 2. notifications.kind aceita 'lead_sem_vendedor': aviso a owner/admin quando
--    ninguém da equipe pode receber o lead. (CHECK anterior, conferido no banco
--    em 13/11: os 8 valores abaixo, sem o novo.)
-- 3. atribuir_vendedor(p_tenant_id, p_conversation_id, p_deal_id): o router.
--    Substitui, no orquestrador, a assign_deal_least_loaded (20260927235200) E a
--    cascata owner→admin que vivia no código (nina-orchestrator/index.ts). A
--    assign_deal_least_loaded FICA no banco até o orquestrador novo ser publicado
--    (o que está no ar a chama); sai depois (PLANO §8).
--
-- REGRAS (decisão do tech lead, 13/11):
-- * Trava por empresa (pg_advisory_xact_lock): dois handoffs ao mesmo tempo
--   não caem no mesmo vendedor por corrida — o segundo espera o primeiro gravar
--   e já conta o negócio que ele recebeu.
-- * Já tem dono (negócio OU conversa): NÃO reatribui. Só preenche o lado vazio
--   com o mesmo dono (negócio com dono e conversa sem → a conversa recebe o
--   dono do negócio, e vice-versa).
-- * Elegíveis: team_members da empresa com status 'active' (convidado que não
--   entrou fica de fora), user_id preenchido, que NÃO é viewer em
--   tenant_members e NÃO é da equipe Wolf (platform_admins: as contas 'disabled'
--   da Wolf e a conta de QA nunca entram).
--   1º degrau, role 'agent': menos negócios ABERTOS (etapa kind='open'); empate
--      → quem recebeu negócio há mais tempo (max(assigned_at), sem nenhum
--      primeiro); depois o id.
--   Sem agent elegível: a regra que já existia no orquestrador (owner do tenant,
--      depois o admin mais antigo), agora com os mesmos filtros (antes o degrau
--      do admin podia escolher um admin 'disabled' da Wolf):
--   2º degrau, o membro de time do OWNER do tenant (tenant_members role owner,
--      o mais antigo) ativo;
--   3º degrau, o admin mais antigo ativo.
-- * Grava deals.owner_id (+ assigned_at) e conversations.assigned_user_id, sempre
--   com tenant_id e só onde está vazio. O aviso ao escolhido é o gatilho que já
--   existe (notificar_atribuicao, em conversations.assigned_user_id).
-- * Ninguém elegível: fica sem dono e owner/admin (tenant_members) recebem
--   'lead_sem_vendedor'. A equipe Wolf NÃO é tirada dos destinatários: todo
--   owner/admin de cliente tem linha de time ativa (sincronizar_team_member;
--   sair da empresa vira 'disabled' e apaga o tenant_members), então ninguém
--   elegível só acontece quando owner/admin são todos da Wolf — sem eles o
--   aviso não chegaria a ninguém.
-- DEFINER, search_path fixo, SÓ service_role (o orquestrador).
-- Devolve {"conversa": <team_member_id|null>, "negocio": <team_member_id|null>,
--          "origem": "ja_tinha"|"vendedor"|"owner"|"admin"|"nenhum"}.
-- ============================================================================

alter table public.conversations drop constraint if exists conversations_handoff_origin_check;
alter table public.conversations add constraint conversations_handoff_origin_check
  check (handoff_origin is null or handoff_origin = any (array['human', 'ai', 'stage', 'qualificacao_completa']));

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind = any (array['stage_moved', 'conversation_assigned', 'note_created', 'task_created', 'stage_created',
                           'new_message', 'whatsapp_disconnected', 'empresa_pronta_para_excluir', 'lead_sem_vendedor']));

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

  v_escolhido := coalesce(v_dono_negocio, v_dono_conversa);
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
    -- só onde está vazio: quem já tem dono não é reatribuído
    if p_deal_id is not null then
      update public.deals set owner_id = v_escolhido, assigned_at = now()
       where id = p_deal_id and tenant_id = p_tenant_id and owner_id is null;
    end if;
    if p_conversation_id is not null then
      update public.conversations set assigned_user_id = v_escolhido
       where id = p_conversation_id and tenant_id = p_tenant_id and assigned_user_id is null;
    end if;
  else
    -- ninguém elegível: avisa owner e admin da empresa (ver cabeçalho)
    insert into public.notifications (tenant_id, recipient_user_id, kind, title, body, deal_id, conversation_id, contact_id, meta)
    select p_tenant_id, m.user_id, 'lead_sem_vendedor',
           'Lead sem vendedor: ninguém da equipe pode receber',
           'A IA passou um lead para a equipe, mas não há vendedor ativo para receber. Atribua a conversa e confira a equipe.',
           p_deal_id, p_conversation_id, v_contato,
           jsonb_build_object('origem', 'atribuir_vendedor')
      from public.tenant_members m
     where m.tenant_id = p_tenant_id and m.role in ('owner', 'admin');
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
  'SDR router (13/11): trava por empresa; ja tem dono -> nao reatribui; agent ativo com menos negocios abertos (kind=open), empate -> recebeu ha mais tempo; sem agent -> owner, depois admin ativos; nunca equipe Wolf nem viewer; sem ninguem -> lead_sem_vendedor para owner/admin. So service_role.';
