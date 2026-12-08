-- ============================================================================
-- Equipe: quem tem acesso ao tenant passa a existir como pessoa da equipe dele.
--
-- A CAUSA RAIZ: `tenant_members` (quem tem acesso, 13 linhas) e `team_members`
-- (quem aparece como pessoa da equipe, 3 linhas) nunca foram sincronizadas.
-- Como `conversations.assigned_user_id` e `deals.owner_id` guardam
-- `team_members.id`, quem não está em `team_members` não pode ser responsável
-- por conversa nem por card, e portanto não recebe notificação. Nenhum dos 9
-- owners estava lá; 7 dos 9 tenants não tinham ninguém. 66 de 67 conversas sem
-- dono saem daqui.
--
-- O QUE ISTO NÃO RESOLVE: `api.createTeamMember` (src/services/api.ts:1089)
-- grava `user_id: null`, então membro criado pela TELA de Equipe continua
-- nascendo sem login vinculado. É a segunda porta para o mesmo problema, e está
-- registrada em docs/NEXO-2.0-PASSO-A-PASSO.md, "fora do escopo". Este passo
-- fecha só a porta do `tenant_members`.
-- ============================================================================


-- ---------------------------------------------------------------------------
-- a) UNIQUE(email) global -> UNIQUE(tenant_id, email)
--
-- POR QUE TROCAR: `team_members_email_key` era UNIQUE(email) no schema inteiro,
-- o que significa que dois clientes diferentes nunca poderiam ter a mesma
-- pessoa. Já é o caso real: `pessoa@example.com` tem acesso a dois
-- tenants, e `pessoa@example.com` é membro de um e owner de outro. Com a
-- constraint antiga, 2 das 10 linhas do backfill estourariam 23505 — e as duas
-- pessoas barradas são owners, exatamente quem o passo existe para desbloquear.
-- Qualquer agência ou consultor que atenda mais de um cliente bate nisso.
--
-- CONFERIDO ANTES DE TROCAR: nenhuma query do repo depende da unicidade global.
-- Os dois únicos `.eq('email')` (TenantMembersPanel.tsx:130 e Team.tsx:317) são
-- em `tenant_invites`, não em `team_members`, e os dois já filtram `tenant_id`.
--
-- NOTA SOBRE NULL: `tenant_id` é NULLABLE nesta tabela, e NULL não conflita com
-- NULL num UNIQUE. Linha órfã de tenant continua podendo repetir e-mail; hoje
-- não existe nenhuma.
-- ---------------------------------------------------------------------------
alter table public.team_members
  drop constraint if exists team_members_email_key;

alter table public.team_members
  drop constraint if exists team_members_tenant_email_key;
alter table public.team_members
  add constraint team_members_tenant_email_key unique (tenant_id, email);


-- ---------------------------------------------------------------------------
-- b) UNIQUE(tenant_id, user_id) — não existia
--
-- É o que impede a mesma pessoa de virar duas linhas no mesmo tenant, no
-- backfill e no trigger. `user_id` é NULLABLE e NULL não conflita com NULL, então
-- as linhas criadas pela tela de Equipe (que gravam `user_id: null`) continuam
-- podendo coexistir — não é o que se quer a longo prazo, mas mexer nisso é a
-- outra porta, fora do escopo deste passo.
-- ---------------------------------------------------------------------------
alter table public.team_members
  drop constraint if exists team_members_tenant_user_key;
alter table public.team_members
  add constraint team_members_tenant_user_key unique (tenant_id, user_id);


-- ---------------------------------------------------------------------------
-- MAPEAMENTO DE PAPEL — tenant_role -> member_role
--
--   owner  -> admin
--   admin  -> admin
--   agent  -> agent
--   viewer -> agent
--
-- `member_role` é `admin | manager | agent`: não tem `owner` nem `viewer`, então
-- os dois precisam cair em algo.
--
-- ISTO NÃO É PROMOÇÃO DE PRIVILÉGIO, e quem ler daqui a seis meses precisa saber
-- disso antes de "corrigir": **NENHUMA policy do schema lê `team_members.role`**
-- — conferido varrendo `pg_policies` inteiro. Quem autoriza é
-- `has_tenant_role(tenant_id, …)`, que lê `tenant_members.role`; a própria
-- policy que governa `team_members` é `has_tenant_role(tenant_id,
-- ['owner','admin'])`. `team_members.role` é RÓTULO DE EXIBIÇÃO na tela de
-- Equipe. Mapear owner -> admin não dá poder nenhum a ninguém; mapear viewer ->
-- agent também não tira.
--
-- `status = 'active'`: essas pessoas comprovadamente já têm acesso (estão em
-- `tenant_members`), então 'invited' seria falso na tela. Nada no código decide
-- nada por `status` — varri `src/`, só aparece em declaração de tipo. As 3
-- linhas que já existiam continuam 'invited', intocadas.
-- ---------------------------------------------------------------------------


-- ---------------------------------------------------------------------------
-- c) backfill
--
-- A junção com `profiles` é por `profiles.user_id`, NÃO por `profiles.id`:
-- `p.id = tm.user_id` casa 0 de 13, `p.user_id = tm.user_id` casa 13 de 13.
--
-- Nome: `full_name`, com `email` de fallback. Sem os dois, a linha NÃO é criada
-- e o total aparece no RAISE NOTICE abaixo — não se inventa nome.
-- `team_members.email` é NOT NULL, então sem e-mail em `profiles` também não há
-- linha possível.
-- ---------------------------------------------------------------------------
insert into public.team_members (tenant_id, user_id, name, email, role, status)
select tm.tenant_id,
       tm.user_id,
       coalesce(nullif(btrim(coalesce(p.full_name, '')), ''),
                nullif(btrim(coalesce(p.email, '')), '')) as nome,
       nullif(btrim(coalesce(p.email, '')), '')           as email,
       (case tm.role::text
          when 'owner'  then 'admin'
          when 'admin'  then 'admin'
          when 'agent'  then 'agent'
          when 'viewer' then 'agent'
          else 'agent'
        end)::member_role,
       'active'::member_status
  from public.tenant_members tm
  left join public.profiles p on p.user_id = tm.user_id
 where not exists (
         select 1 from public.team_members m
          where m.tenant_id = tm.tenant_id
            and m.user_id   = tm.user_id
       )
   and nullif(btrim(coalesce(p.email, '')), '') is not null
on conflict do nothing;

do $$
declare
  v_sem_dado int;
  v_criadas  int;
begin
  select count(*) into v_sem_dado
    from public.tenant_members tm
    left join public.profiles p on p.user_id = tm.user_id
   where not exists (select 1 from public.team_members m
                      where m.tenant_id = tm.tenant_id and m.user_id = tm.user_id);

  select count(*) into v_criadas
    from public.team_members where status = 'active';

  if v_sem_dado > 0 then
    raise notice '[sync team_members] % linha(s) de tenant_members continuam SEM team_members, por falta de e-mail em profiles (team_members.email e NOT NULL). Nenhum nome foi inventado.', v_sem_dado;
  else
    raise notice '[sync team_members] backfill completo: nenhum tenant_member ficou sem team_members.';
  end if;
end $$;


-- ---------------------------------------------------------------------------
-- d) daqui pra frente: trigger em tenant_members
--
-- NUNCA LEVANTA EXCEÇÃO, e aqui o `exception when others` é proposital, não
-- descuido: esta função roda dentro do INSERT que dá acesso a alguém. Se ela
-- falhar, o CONVITE quebra — e ficar sem linha em `team_members` é um problema
-- menor que não conseguir entrar no workspace. O erro vira WARNING no log em vez
-- de sumir em silêncio.
--
-- COLISÃO CONHECIDA que vira no-op: se já existir linha no mesmo tenant com o
-- mesmo e-mail e `user_id` nulo (o que a tela de Equipe cria), o
-- `on conflict do nothing` não insere e o vínculo não acontece. Ligar essa linha
-- existente ao `user_id` seria ALTERAR linha que não é minha — é a outra porta,
-- registrada em docs.
--
-- LIMITE: se `profiles` ainda não tiver a linha da pessoa no instante do INSERT
-- em `tenant_members` (ordem do fluxo de signup), não há nome nem e-mail e o
-- trigger sai sem criar. Não dá para derivar de `tenant_members` sozinho.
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
  values (
    new.tenant_id,
    new.user_id,
    v_nome,
    v_email,
    (case new.role::text
       when 'owner'  then 'admin'
       when 'admin'  then 'admin'
       when 'agent'  then 'agent'
       when 'viewer' then 'agent'
       else 'agent'
     end)::member_role,
    'active'::member_status
  )
  on conflict do nothing;

  return new;

exception when others then
  -- O convite tem precedência sobre a sincronização. Ver comentário acima.
  raise warning '[sincronizar_team_member] tenant % user %: %',
    new.tenant_id, new.user_id, sqlerrm;
  return new;
end;
$$;

revoke all on function public.sincronizar_team_member() from public;

comment on function public.sincronizar_team_member() is
  'AFTER INSERT em tenant_members: cria a linha correspondente em team_members se nao existir. '
  'Nome de profiles.full_name (fallback profiles.email), juncao por profiles.user_id. '
  'Nunca levanta excecao — convite tem precedencia sobre sincronizacao.';

drop trigger if exists trg_tenant_member_vira_team_member on public.tenant_members;
create trigger trg_tenant_member_vira_team_member
  after insert on public.tenant_members
  for each row
  execute function public.sincronizar_team_member();
