-- ============================================================================
-- B2.3a (2/2) — tenant_members -> team_members também em UPDATE e DELETE.
--
-- Até aqui só o INSERT propagava (20260923140000, `sincronizar_team_member`).
-- Trocar o papel de alguém não mudava o rótulo na Equipe, e remover a pessoa
-- deixava a linha dela como se nada tivesse acontecido. O papel importa fora da
-- tela: `nomeDoResponsavel` do orquestrador escolhe o nome por
-- `team_members.role = 'admin'` — admin rebaixado continuava sendo "o admin".
--
-- CHAVE: `(tenant_id, user_id)`, UNIQUE nas duas tabelas
-- (tenant_members_tenant_id_user_id_key, team_members_tenant_user_key).
--
-- QUEM AUTORIZA CONTINUA SENDO `tenant_members.role` via `has_tenant_role`.
-- `team_members.role` e `.status` são rótulo e identidade de responsável —
-- nenhuma policy os lê. Nada aqui dá ou tira acesso.
-- ============================================================================


-- ---------------------------------------------------------------------------
-- a) Mapa de papel num lugar só.
--
-- Estava escrito duas vezes em 20260923140000 (backfill e trigger) e este passo
-- seria a terceira. Mapa duplicado diverge no primeiro ajuste. O backfill já
-- rodou e não é reescrito; os dois triggers passam a usar esta função.
--   owner -> admin · admin -> admin · agent -> agent · viewer -> agent
-- (`member_role` é admin | manager | agent: não tem owner nem viewer.)
-- ---------------------------------------------------------------------------
create or replace function public.member_role_de(_role tenant_role)
returns member_role
language sql
immutable
set search_path = public
as $$
  select (case _role::text
            when 'owner'  then 'admin'
            when 'admin'  then 'admin'
            else 'agent'
          end)::member_role;
$$;

comment on function public.member_role_de(tenant_role) is
  'Mapa tenant_role -> member_role (rotulo da Equipe). Fonte unica para os triggers de sync.';


-- ---------------------------------------------------------------------------
-- b) INSERT: readmissão reativa a linha que a remoção desativou.
--
-- Sem isto, (c) criaria um beco: remove -> `disabled`; readmite -> o INSERT
-- antigo faz `on conflict do nothing` e a pessoa fica `disabled` com o papel
-- velho para sempre. Resto da função igual a 20260923140000:166-214.
-- ---------------------------------------------------------------------------
create or replace function public.sincronizar_team_member()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome  text;
  v_email text;
begin
  -- Já existe linha desta pessoa neste tenant (readmissão): reativa e reaplica
  -- o papel. Nome e e-mail não são tocados — podem ter sido editados na Equipe.
  update public.team_members
     set status = 'active'::member_status,
         role   = public.member_role_de(new.role)
   where tenant_id = new.tenant_id
     and user_id   = new.user_id;
  if found then
    return new;
  end if;

  select nullif(btrim(coalesce(p.full_name, '')), ''),
         nullif(btrim(coalesce(p.email, '')), '')
    into v_nome, v_email
    from public.profiles p
   where p.user_id = new.user_id;

  v_nome := coalesce(v_nome, v_email);

  -- Sem e-mail não há linha possível (coluna NOT NULL) e nome não se inventa.
  if v_nome is null or v_email is null then
    return new;
  end if;

  insert into public.team_members (tenant_id, user_id, name, email, role, status)
  values (new.tenant_id, new.user_id, v_nome, v_email,
          public.member_role_de(new.role), 'active'::member_status)
  on conflict do nothing;

  return new;

exception when others then
  -- O convite tem precedência sobre a sincronização (20260923140000:150-154).
  raise warning '[sincronizar_team_member] tenant % user %: %',
    new.tenant_id, new.user_id, sqlerrm;
  return new;
end;
$$;


-- ---------------------------------------------------------------------------
-- c) UPDATE de papel e DELETE.
--
-- REMOÇÃO VIRA `status = 'disabled'`, NÃO DELETE: `deals.owner_id` e
-- `deal_activities.created_by` são FK para `team_members(id)` sem ON DELETE.
-- Apagar a linha de quem tem card ou atividade seria barrado pela FK — e apagar
-- de quem não tem perderia a identidade de histórico. `disabled` já existe no
-- enum `member_status` para isto.
--
-- NUNCA LEVANTA EXCEÇÃO, como o trigger de INSERT: tirar o acesso de alguém
-- (DELETE em tenant_members) não pode ser bloqueado por falha no rótulo da
-- Equipe. O erro vira WARNING no log.
--
-- SECURITY DEFINER com search_path fixo: quem remove ou rebaixa é owner/admin
-- pela policy de tenant_members, mas o UPDATE em team_members não deve depender
-- da RLS dela. Não consulta `auth.uid()`: roda igual para service_role, SQL da
-- Wolf e `ON DELETE CASCADE` de tenant.
-- ---------------------------------------------------------------------------
create or replace function public.propagar_tenant_member_para_team_member()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    update public.team_members
       set status = 'disabled'::member_status
     where tenant_id = old.tenant_id
       and user_id   = old.user_id;
    return old;
  end if;

  if new.role is distinct from old.role then
    update public.team_members
       set role = public.member_role_de(new.role)
     where tenant_id = new.tenant_id
       and user_id   = new.user_id;
  end if;
  return new;

exception when others then
  raise warning '[propagar_tenant_member_para_team_member] % tenant % user %: %',
    tg_op, coalesce(new.tenant_id, old.tenant_id), coalesce(new.user_id, old.user_id), sqlerrm;
  return coalesce(new, old);
end;
$$;

revoke all on function public.propagar_tenant_member_para_team_member() from public;

comment on function public.propagar_tenant_member_para_team_member() is
  'AFTER UPDATE OF role / DELETE em tenant_members: reaplica o papel ou marca disabled em team_members '
  '(chave tenant_id + user_id). Nunca levanta excecao.';

drop trigger if exists trg_tenant_member_muda_team_member on public.tenant_members;
create trigger trg_tenant_member_muda_team_member
  after update of role or delete on public.tenant_members
  for each row
  execute function public.propagar_tenant_member_para_team_member();
