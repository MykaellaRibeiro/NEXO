-- ============================================================================
-- set_ai_paused · ligar a IA liga as duas marcas e exige prompt salvo
-- (decisao do tech lead, 10/11, antes da virada de quinta)
-- ============================================================================
-- 1. LIGAR (p_paused = false) grava is_active = true E auto_response_enabled =
--    true. A tela parou de gravar auto_response_enabled em 28/09 (o controle
--    "Resposta automatica" saiu por duplicar "IA ativa"), e as 4 empresas
--    migradas ficaram com auto_response_enabled = false: o interruptor dizia
--    "IA ativa" e o nina-orchestrator saia sem responder (index.ts:510).
-- 2. LIGAR SEM PROMPT SALVO e recusado: 22023 'sem_prompt: ...', nada gravado.
--    Sem prompt, o orquestrador responde com o prompt generico (index.ts:336).
--    As empresas que JA estao ligadas sem prompt nao sao tocadas aqui.
-- 3. PAUSAR (p_paused = true) continua mexendo so em is_active.
--
-- NAO E ADITIVA: create or replace com a mesma assinatura, o mesmo dono e o
-- mesmo ACL. Unico chamador: src/components/settings/AiPauseToggle.tsx.
--
-- BACKUP da definicao anterior (20260926190000_b2_1_rpcs_com_p_tenant_id.sql,
-- igual a do banco antes desta migration) — para voltar, reaplicar isto:
--
--   CREATE OR REPLACE FUNCTION public.set_ai_paused(p_tenant_id uuid, p_paused boolean)
--    RETURNS json
--    LANGUAGE plpgsql
--    SECURITY DEFINER
--    SET search_path TO 'public'
--   AS $function$
--   declare
--     v_is_active  boolean;
--     v_updated_at timestamptz;
--   begin
--     -- `p_paused` nulo gravaria is_active = null, que o orquestrador le como pausa.
--     if p_paused is null then
--       raise exception 'p_paused nao pode ser nulo' using errcode = '22004';
--     end if;
--     if p_tenant_id is null then
--       raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
--     end if;
--     if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
--       raise exception 'papel_negado: so owner ou admin pausa a IA' using errcode = '42501';
--     end if;
--
--     update public.nina_settings
--        set is_active  = not p_paused,
--            updated_at = now()
--      where tenant_id = p_tenant_id
--     returning is_active, updated_at
--          into v_is_active, v_updated_at;
--
--     if not found then
--       raise exception 'nina_settings inexistente para o tenant %', p_tenant_id
--         using errcode = 'P0002';
--     end if;
--
--     return json_build_object(
--       'tenant_id',  p_tenant_id,
--       'ai_paused',  not v_is_active,
--       'updated_at', v_updated_at
--     );
--   end;
--   $function$;
--   ACL antes: {postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}
-- ============================================================================

create or replace function public.set_ai_paused(p_tenant_id uuid, p_paused boolean)
 returns json
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_is_active  boolean;
  v_updated_at timestamptz;
  v_tem_prompt boolean;
begin
  -- `p_paused` nulo gravaria is_active = null, que o orquestrador le como pausa.
  if p_paused is null then
    raise exception 'p_paused nao pode ser nulo' using errcode = '22004';
  end if;
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception 'papel_negado: so owner ou admin pausa a IA' using errcode = '42501';
  end if;

  -- Ligar exige prompt salvo. `for update`: o prompt conferido e o da linha que
  -- o UPDATE abaixo grava, sem janela para outra sessao apaga-lo no meio.
  if not p_paused then
    select ns.system_prompt_override is not null and btrim(ns.system_prompt_override) <> ''
      into v_tem_prompt
      from public.nina_settings ns
     where ns.tenant_id = p_tenant_id
       for update;
    if not found then
      raise exception 'nina_settings inexistente para o tenant %', p_tenant_id
        using errcode = 'P0002';
    end if;
    if not v_tem_prompt then
      raise exception 'sem_prompt: a empresa nao tem prompt salvo' using errcode = '22023';
    end if;
  end if;

  update public.nina_settings
     set is_active             = not p_paused,
         -- Pausar nao mexe aqui; ligar liga a resposta automatica junto.
         auto_response_enabled = case when p_paused then auto_response_enabled else true end,
         updated_at            = now()
   where tenant_id = p_tenant_id
  returning is_active, updated_at
       into v_is_active, v_updated_at;

  if not found then
    raise exception 'nina_settings inexistente para o tenant %', p_tenant_id
      using errcode = 'P0002';
  end if;

  return json_build_object(
    'tenant_id',  p_tenant_id,
    'ai_paused',  not v_is_active,
    'updated_at', v_updated_at
  );
end;
$function$;

-- create or replace mantem o ACL; repetido aqui para a cadeia ficar explicita.
revoke all on function public.set_ai_paused(uuid, boolean) from public, anon;
grant execute on function public.set_ai_paused(uuid, boolean) to authenticated, service_role;
