-- ============================================================================
-- H06b · atendente "pode configurar" — TEMPORARIO
-- ============================================================================
-- can_setup, pode_configurar e save_agent_prompt saem quando a Wolf assumir a
-- configuracao (P01), no maximo na D40. Ficam FORA do docs/05-BACKEND.md de
-- proposito (registro em docs/06-PLANO.md §8).
--
-- SO ADITIVA: uma coluna nova (default false: nenhum agent muda), duas funcoes
-- novas. Nenhuma policy, grant de tabela ou RLS existente muda; nina_settings
-- continua fechada ao agent (so a policy de owner/admin).
--
-- QUEM LIGA A MARCA: SQL, por ordem da dona do produto. Aceito (H06b): owner e
-- admin tambem conseguem pela API, porque o grant de UPDATE de tenant_members e
-- da tabela inteira e cobre a coluna nova; nao e escalada (eles ja promovem a
-- admin). Nao ha tela que ligue.
-- ============================================================================

alter table public.tenant_members
  add column if not exists can_setup boolean not null default false;

comment on column public.tenant_members.can_setup is
  'TEMPORARIO (H06b; sai na P01, no maximo D40). Agent com true conecta o WhatsApp '
  '(whatsapp-connect) e grava o prompt por save_agent_prompt. Sem efeito para owner/admin.';

-- Fonte unica de "pode configurar": owner/admin, ou agent com can_setup, DO
-- MESMO tenant. Mesmo formato de has_tenant_role (_user_id explicito para a
-- Edge, que chama com service_role).
create or replace function public.pode_configurar(_tenant_id uuid, _user_id uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.tenant_members m
     where m.tenant_id = _tenant_id
       and m.user_id = _user_id
       and (m.role in ('owner'::public.tenant_role, 'admin'::public.tenant_role)
            or (m.role = 'agent'::public.tenant_role and m.can_setup))
  );
$$;

revoke all on function public.pode_configurar(uuid, uuid) from public, anon;
grant execute on function public.pode_configurar(uuid, uuid) to authenticated, service_role;

comment on function public.pode_configurar(uuid, uuid) is
  'TEMPORARIO (H06b). true para owner/admin do tenant, ou agent do tenant com tenant_members.can_setup.';

-- Grava o prompt do agente (o "Gerar com IA" da tela). Quem: pode_configurar.
-- Devolve SO o tamanho, nunca o texto. Texto vazio e recusado (nao apaga o
-- prompt por engano: limpar continua so com update_tenant_system_prompt, da Wolf).
create or replace function public.save_agent_prompt(p_tenant_id uuid, p_prompt text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_texto text := nullif(btrim(coalesce(p_prompt, '')), '');
begin
  if p_tenant_id is null or not public.pode_configurar(p_tenant_id, auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_texto is null then
    raise exception 'invalid_input: prompt vazio' using errcode = '22023';
  end if;

  update public.nina_settings ns
     set system_prompt_override = p_prompt,
         updated_at = now()
   where ns.tenant_id = p_tenant_id;

  if not found then
    raise exception 'settings_not_found' using errcode = 'P0002';
  end if;

  return json_build_object('ok', true, 'length', length(p_prompt));
end;
$$;

revoke all on function public.save_agent_prompt(uuid, text) from public, anon;
grant execute on function public.save_agent_prompt(uuid, text) to authenticated;

comment on function public.save_agent_prompt(uuid, text) is
  'TEMPORARIO (H06b). Grava nina_settings.system_prompt_override do tenant. Exige pode_configurar '
  '(owner/admin ou agent com can_setup); senao 42501 forbidden. Vazio: 22023. Sem linha: P0002. '
  'Devolve {ok, length}, nunca o texto.';
