-- ============================================================================
-- B2.2 passo 2 — as travas SILENCIOSAS saem; o que precisa continuar protegido
-- passa a dar ERRO explicito.
--
-- SAEM:
--   * nina_settings_guard_client_update (20260923060000:62): depois de 7 dias
--     revertia, sem avisar, prompt (system_prompt_override, test_system_prompt)
--     e as 11 colunas de conexao ja preenchidas. A tela dizia "salvo" e nada
--     mudava. Decidido que o cliente (owner/admin, pela RLS de nina_settings)
--     edita prompt e conexao. O que a trava segurava de fato — nome de instancia
--     de outro cliente — agora e o indice unico de 20260926200000.
--   * pipeline_stages_guard_client_update (20260923040000:668): revertia, sem
--     avisar e sem prazo, ai_trigger_criteria, is_ai_managed, position,
--     is_system e tenant_id. Reordenar etapas "funcionava" na tela e nao gravava.
--
-- ENTRA pipeline_stages_protege_sistema, BEFORE UPDATE OR DELETE. Passam direto
-- auth.uid() nulo (service_role, cron, seed) e admin da plataforma — os mesmos
-- dois que o guard antigo liberava. Para o cliente, 42501 com o motivo quando:
--   * muda tenant_id ou is_system (dono da linha; Ganho/Perdido);
--   * muda ai_trigger_criteria ou is_ai_managed (so admin da plataforma, pela
--     RPC update_stage_ai_criteria — decisao do B2.2, agora com erro);
--   * linha is_system muda title ou is_active (Ganho/Perdido sao achados por
--     is_system + titulo, e markDealWon/markDealLost filtram is_active);
--   * DELETE de linha is_system.
-- Livres: position, color, ia_atende e title/is_active de etapa comum.
-- RLS nao muda.
-- ============================================================================

DROP TRIGGER IF EXISTS nina_settings_guard_client_update ON public.nina_settings;
DROP FUNCTION IF EXISTS public.nina_settings_guard_client_update();

DROP TRIGGER IF EXISTS pipeline_stages_guard_client_update ON public.pipeline_stages;
DROP FUNCTION IF EXISTS public.pipeline_stages_guard_client_update();

CREATE FUNCTION public.pipeline_stages_protege_sistema()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if new.ai_trigger_criteria is distinct from old.ai_trigger_criteria
     or new.is_ai_managed is distinct from old.is_ai_managed then
    raise exception 'etapa_protegida: criterio e gestao da IA sao alterados so pela plataforma' using errcode = '42501';
  end if;
  if old.is_system
     and (new.title is distinct from old.title or new.is_active is distinct from old.is_active) then
    raise exception 'etapa_de_sistema: Ganho/Perdido nao podem ser renomeadas nem desativadas' using errcode = '42501';
  end if;

  return new;
end;
$function$;

REVOKE ALL ON FUNCTION public.pipeline_stages_protege_sistema() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER pipeline_stages_protege_sistema
  BEFORE UPDATE OR DELETE ON public.pipeline_stages
  FOR EACH ROW
  EXECUTE FUNCTION public.pipeline_stages_protege_sistema();
