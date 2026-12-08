-- ============================================================================
-- stage_moved: card SEM responsável passa a notificar o owner do tenant.
--
-- MUDANÇA DE COMPORTAMENTO: até aqui, `notificar_mudanca_de_etapa`
-- (20260923090000:86-88) saía sem gravar quando new.owner_id era nulo. Em 23/09
-- são 53 de 69 deals sem dono, ou seja, a maior parte do movimento do funil não
-- gerava aviso nenhum. Agora existe um degrau 2: o owner do tenant.
--
-- O QUE NÃO MUDA, e é de propósito:
--   * `kind` continua 'stage_moved'. NENHUM kind novo, o CHECK de 5 valores fica
--     intacto. Um kind fora do CHECK faria o INSERT estourar DENTRO do UPDATE do
--     card e derrubaria o movimento inteiro, porque este trigger é AFTER UPDATE
--     na mesma transação.
--   * "Nunca notifica quem fez a ação" continua valendo, e vale para os DOIS
--     degraus. Dois comportamentos no mesmo sino é pior que um.
--   * NENHUM TRIGGER NOVO. Isto é um CREATE OR REPLACE da função que
--     `trg_deal_stage_notify` (20260923090000:143-144) já chama; o trigger aponta
--     para o nome, não para o corpo, então passa a executar esta versão sozinho.
--     Criar um segundo trigger faria todo movimento gerar DUAS notificações.
--
-- ATENÇÃO (SECURITY DEFINER / bypassa RLS): mantida como era. Todo destinatário
-- é derivado do tenant do próprio card — nada vem de parâmetro e o auth.uid() só
-- aparece para EXCLUIR o autor, nunca para escolher quem recebe.
--
-- ESTA FUNÇÃO RODA DENTRO DO UPDATE DO CARD. Movimento de card não pode falhar
-- porque a notificação não achou destinatário: todo caminho sem destinatário é
-- `return null`, e nenhum SELECT aqui é `INTO STRICT` — sem linha, a variável
-- fica nula e o fluxo segue. Não há RAISE em lugar nenhum deste corpo.
-- ============================================================================

create or replace function public.notificar_mudanca_de_etapa()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_destinatario   uuid;
  v_tenant         uuid;
  v_via            text;
  v_dono_user      uuid;
  v_tenant_do_dono uuid;
  v_membros        int;
  v_de             text;
  v_para           text;
begin
  -- AFTER UPDATE OF dispara mesmo quando o SET repete o valor: só notifica se mudou mesmo.
  if new.stage_id is not distinct from old.stage_id then
    return null;
  end if;

  -- O tenant do card manda. deals.tenant_id ainda é NULLABLE (herança do modelo
  -- antigo, registrada em docs), então há um segundo caminho abaixo.
  v_tenant := new.tenant_id;

  -- ---- Degrau 1: o dono do card. -----------------------------------------
  if new.owner_id is not null then
    select m.user_id, m.tenant_id
      into v_dono_user, v_tenant_do_dono
      from public.team_members m
     where m.id = new.owner_id;

    -- Card sem tenant próprio herda o do membro; é o único jeito de chegar ao
    -- degrau 2 quando deals.tenant_id vem nulo.
    if v_tenant is null then
      v_tenant := v_tenant_do_dono;
    end if;

    -- O dono só vale se for do MESMO tenant do card. Sem esta comparação, um
    -- owner_id apontando para membro de outro cliente viraria destinatário —
    -- e esta função bypassa RLS, então ninguém barraria depois.
    if v_dono_user is not null and v_tenant_do_dono is not distinct from v_tenant then
      v_destinatario := v_dono_user;
      v_via          := 'deal_owner';
    end if;
  end if;

  -- Sem tenant não há como resolver nada com segurança.
  if v_tenant is null then
    return null;
  end if;

  -- ---- Degrau 2: o owner do tenant. --------------------------------------
  -- POR QUE O TETO DE 3 MEMBROS: sem ele, o movimento real do funil (208 entradas
  -- em 30 dias, por deal_stage_history) cairia inteiro numa pessoa só — perto de
  -- 7 avisos por dia no tenant mais ativo. É o MESMO teto de note_created
  -- (20260923100000), pela mesma razão e para o sino ter uma regra só.
  --
  -- POR QUE tenant_members E NÃO team_members: são tabelas distintas e não
  -- sincronizadas, e o owner do tenant é justamente quem costuma não ter linha
  -- em team_members. tenant_members.user_id JÁ é auth.users.id, que é o que
  -- recipient_user_id espera — não há ponte a atravessar aqui.
  if v_destinatario is null then
    select count(*)
      into v_membros
      from public.tenant_members tm
     where tm.tenant_id = v_tenant;

    if v_membros <= 3 then
      -- Mais de um owner: o MAIS ANTIGO, e o desempate por id mantém o resultado
      -- determinístico se dois tiverem o mesmo created_at. Nunca `limit 1` solto.
      select tm.user_id
        into v_destinatario
        from public.tenant_members tm
       where tm.tenant_id = v_tenant
         and tm.role = 'owner'
         and tm.user_id is not null
       order by tm.created_at asc, tm.id asc
       limit 1;

      if v_destinatario is not null then
        v_via := 'tenant_owner';
      end if;
    end if;
  end if;

  -- Owner sem user_id utilizável, tenant acima do teto, card sem dono em tenant
  -- grande: todos terminam aqui, em silêncio. O UPDATE do card segue normal.
  if v_destinatario is null then
    return null;
  end if;

  -- Quem moveu o card não é avisado do próprio movimento — nos DOIS degraus, e
  -- sem cair para o seguinte: se a escada resolveu no autor, o desfecho é não
  -- gravar, não procurar outro destinatário.
  if auth.uid() is not null and auth.uid() = v_destinatario then
    return null;
  end if;

  select s.title into v_de   from public.pipeline_stages s where s.id = old.stage_id;
  select s.title into v_para from public.pipeline_stages s where s.id = new.stage_id;

  insert into public.notifications (
    tenant_id, recipient_user_id, kind, title, body, deal_id, contact_id, meta
  ) values (
    v_tenant,
    v_destinatario,
    'stage_moved',
    coalesce(nullif(btrim(new.title), ''), 'Negócio') || ': '
      || coalesce(v_de, 'sem etapa') || ' → ' || coalesce(v_para, 'sem etapa'),
    null,
    new.id,
    new.contact_id,
    jsonb_build_object(
      'from_stage_id',    old.stage_id,
      'to_stage_id',      new.stage_id,
      'from_stage_title', v_de,
      'to_stage_title',   v_para,
      'owner_member_id',  new.owner_id,
      'via',              v_via,          -- deal_owner | tenant_owner
      'actor_user_id',    auth.uid()
    )
  );

  return null;
end;
$$;

revoke all on function public.notificar_mudanca_de_etapa() from public;

comment on function public.notificar_mudanca_de_etapa() is
  'AFTER UPDATE OF stage_id em deals, via trg_deal_stage_notify (trigger ÚNICO). '
  'Destinatário: dono do card -> owner do tenant (só se tenant_members <= 3). Nunca '
  'quem moveu. Sem destinatário, não grava e o UPDATE do card segue normal.';
