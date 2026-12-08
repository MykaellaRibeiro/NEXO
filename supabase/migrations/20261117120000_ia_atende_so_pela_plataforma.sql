-- ============================================================================
-- Trava do ia_atende (tech lead, 17/11).
--
-- `pipeline_stages.ia_atende` ("a IA atende enquanto o deal esta aqui") passa a
-- mudar SO pela plataforma, como `ai_trigger_criteria` e `is_ai_managed`.
-- Ate aqui ele estava "livre" (20260926210000_b2_2_travas_silenciosas_saem.sql:25):
-- dono/admin da empresa conseguia desligar a IA de uma etapa por UPDATE direto
-- (policy "Owners admins update tenant pipeline_stages"), sem passar pela RPC
-- `update_stage_ai_criteria`, que ja exige is_platform_admin().
--
-- Quem grava `ia_atende` hoje (conferido em docs/provas/TRAVA-IA-ATENDE.md):
-- so a RPC `update_stage_ai_criteria` (Wolf), o default `true` no INSERT
-- (INSERT ja e so da plataforma por RLS) e os scripts de migracao de cliente
-- (service_role). Nenhum caminho de dono/admin.
--
-- O que muda: o bloco do criterio da IA ganha `ia_atende`, com a MESMA mensagem
-- e o mesmo 42501. Sem usuario (service_role, cron, seed) e admin da plataforma
-- continuam passando direto, antes de qualquer checagem. O resto do corpo e o
-- vigente (20261106200000_d20_kind_e_close_deal.sql), repetido inteiro.
-- Trigger, dono e grants nao mudam (create or replace mantem o ACL).
-- ============================================================================
create or replace function public.pipeline_stages_protege_sistema()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
begin
  -- Sem usuario (service_role, cron, seed) ANTES de is_platform_admin(), que
  -- devolveria false sem sessao.
  if auth.uid() is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if public.is_platform_admin() then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op = 'DELETE' then
    if old.is_system then
      raise exception 'etapa_de_sistema: Ganho/Perdido nao podem ser excluidas' using errcode = '42501';
    end if;
    return old;
  end if;

  if new.tenant_id is distinct from old.tenant_id then
    raise exception 'etapa_protegida: a empresa da etapa nao muda' using errcode = '42501';
  end if;
  if new.is_system is distinct from old.is_system then
    raise exception 'etapa_protegida: is_system nao muda' using errcode = '42501';
  end if;
  -- D20: o tipo da etapa (aberta, ganho, perdido) e da plataforma.
  if new.kind is distinct from old.kind then
    raise exception 'etapa_protegida: o tipo da etapa nao muda' using errcode = '42501';
  end if;
  -- 17/11: ia_atende tambem e da plataforma (mesma mensagem e codigo).
  if new.ai_trigger_criteria is distinct from old.ai_trigger_criteria
     or new.is_ai_managed is distinct from old.is_ai_managed
     or new.ia_atende is distinct from old.ia_atende then
    raise exception 'etapa_protegida: criterio e gestao da IA sao alterados so pela plataforma' using errcode = '42501';
  end if;
  if old.is_system
     and (new.title is distinct from old.title or new.is_active is distinct from old.is_active) then
    raise exception 'etapa_de_sistema: Ganho/Perdido nao podem ser renomeadas nem desativadas' using errcode = '42501';
  end if;

  return new;
end;
$function$;
