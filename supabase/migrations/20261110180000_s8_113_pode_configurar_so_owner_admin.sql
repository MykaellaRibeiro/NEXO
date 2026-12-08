-- ============================================================================
-- §8 113 · pode_configurar = so owner e admin (decisao do tech lead, 10/11)
-- ============================================================================
-- O atendente (agent) nao configura a IA, nem pela API. `can_setup` deixa de
-- contar: a coluna fica (sem efeito) e sai na D40, junto com o resto do H06b.
--
-- NAO E ADITIVA: troca o corpo de `pode_configurar` (create or replace, mesma
-- assinatura, mesmo dono, mesmo ACL). Quem chama e passa a recusar o agent com
-- can_setup — 1 marca ligada no banco hoje, em 1 empresa:
--   RPCs  save_agent_prompt, save_agent_profile (chamam pode_configurar);
--   Edges extract-playbook, generate-prompt (via _shared/pode-configurar.ts),
--         agent-preview e o caminho Z-API do corpo da validate-setup (chamam a
--         RPC direto). Nenhuma Edge tem a regra copiada: nada a republicar.
-- Nenhuma policy chama pode_configurar. A whatsapp-connect nao a usa mais (AT-1).
--
-- BACKUP da definicao anterior (20261109235500_w05b, igual a do banco antes
-- desta migration) — para voltar, reaplicar exatamente isto:
--
--   create or replace function public.pode_configurar(_tenant_id uuid, _user_id uuid default auth.uid())
--    returns boolean
--    language sql
--    stable security definer
--    set search_path to ''
--   as $function$
--     select exists (
--       select 1
--         from public.tenant_members m
--         join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
--        where m.tenant_id = _tenant_id
--          and m.user_id = _user_id
--          and (m.role in ('owner'::public.tenant_role, 'admin'::public.tenant_role)
--               or (m.role = 'agent'::public.tenant_role and m.can_setup))
--     );
--   $function$;
--   ACL antes: {postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}
-- ============================================================================

create or replace function public.pode_configurar(_tenant_id uuid, _user_id uuid default auth.uid())
 returns boolean
 language sql
 stable security definer
 set search_path to ''
as $function$
  select exists (
    select 1
      from public.tenant_members m
      join public.tenants t on t.id = m.tenant_id and t.deleted_at is null
     where m.tenant_id = _tenant_id
       and m.user_id = _user_id
       and m.role in ('owner'::public.tenant_role, 'admin'::public.tenant_role)
  );
$function$;

-- create or replace mantem o ACL; repetido aqui para a cadeia ficar explicita.
revoke all on function public.pode_configurar(uuid, uuid) from public, anon;
grant execute on function public.pode_configurar(uuid, uuid) to authenticated, service_role;

comment on function public.pode_configurar(uuid, uuid) is
  'true so para owner/admin do tenant (nao arquivado). can_setup nao conta desde o §8 113.';

comment on column public.tenant_members.can_setup is
  'SEM EFEITO desde o §8 113 (pode_configurar = owner/admin). Sai na D40.';

comment on function public.save_agent_prompt(uuid, text) is
  'TEMPORARIO (H06b). Grava nina_settings.system_prompt_override do tenant. Exige pode_configurar '
  '(owner/admin); senao 42501 forbidden. Vazio: 22023. Sem linha: P0002. '
  'Devolve {ok, length}, nunca o texto.';
