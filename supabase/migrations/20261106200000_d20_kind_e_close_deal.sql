-- D20 · `pipeline_stages.kind` + `close_deal`. ADITIVA: nada e apagado nem
-- renomeado. O que ja existia com outro nome fica (decisao da D20):
--   - `move_deal_stage` e o `move_deal` do PLANO (nao ha RPC nova de mover);
--   - `deal_stage_history` (`entered_at`, `source`) + `trg_deal_stage_history`;
--   - `deals.stage_entered_at` NOT NULL (o backfill `= created_at` tem 0 linhas);
--   - motivo de perda = `deal_lost_reasons` por empresa + `deals.lost_reason_id`.

-- ============================================================================
-- 1. KIND: a etapa de fechamento por COLUNA, nao por titulo.
-- ============================================================================
-- So `open`, `won`, `lost`. `ai`/`human` duplicariam `is_ai_managed`/`ia_atende`
-- (duas fontes da mesma verdade). `won`/`lost` so em etapa de sistema.
alter table public.pipeline_stages
  add column kind text not null default 'open';

alter table public.pipeline_stages
  add constraint pipeline_stages_kind_check
  check (kind in ('open', 'won', 'lost') and (kind = 'open' or is_system is true));

-- Backfill pelo titulo, que e como o codigo acha Ganho/Perdido hoje
-- (`api.ts` getSystemStageIds, `followup-sweeper`). Titulo de etapa de sistema
-- nao muda (`pipeline_stages_protege_sistema`), entao o casamento e estavel.
update public.pipeline_stages
   set kind = 'won'
 where is_system is true and lower(btrim(title)) = 'ganho';

update public.pipeline_stages
   set kind = 'lost'
 where is_system is true and lower(btrim(title)) = 'perdido';

-- GUARDA: todo tenant com etapas termina com EXATAMENTE 1 won e 1 lost. Se nao,
-- a migration inteira aborta (o `db push` roda cada arquivo numa transacao).
do $$
declare
  v_ruins int;
begin
  select count(*)
    into v_ruins
    from (
      select s.tenant_id
        from public.pipeline_stages s
       group by s.tenant_id
      having count(*) filter (where s.kind = 'won') <> 1
          or count(*) filter (where s.kind = 'lost') <> 1
    ) x;
  if v_ruins > 0 then
    raise exception 'D20: % tenant(s) sem exatamente 1 etapa won e 1 lost; migration abortada', v_ruins;
  end if;
end $$;

-- No maximo um won e um lost por tenant, daqui para frente.
create unique index pipeline_stages_um_won_por_tenant
  on public.pipeline_stages (tenant_id) where kind = 'won';
create unique index pipeline_stages_um_lost_por_tenant
  on public.pipeline_stages (tenant_id) where kind = 'lost';

-- ============================================================================
-- 2. `kind` nao muda fora da plataforma. Corpo vigente (catalogo de 06/11)
--    repetido inteiro; o UNICO bloco novo e o `kind`.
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

-- ============================================================================
-- 3. Empresa nova nasce com `kind`. Corpo vigente (catalogo de 06/11, ultima
--    versao em 20260917120000) repetido inteiro; o UNICO bloco que muda e o
--    INSERT das etapas, que ganha a coluna `kind`.
-- ============================================================================
create or replace function public.seed_tenant_defaults(_tenant_id uuid, _user_id uuid)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
BEGIN
  IF _tenant_id IS NULL THEN
    RETURN;
  END IF;

  IF _user_id IS NULL THEN
    RAISE NOTICE '[seed_tenant_defaults] tenant % PULADO: sem dono (created_by nulo e nenhum tenant_members). Confira docs/testes/verifica-seed.sql', _tenant_id;
    RETURN;
  END IF;

  -- 2.1 settings do tenant
  IF NOT EXISTS (SELECT 1 FROM public.nina_settings WHERE tenant_id = _tenant_id) THEN
    INSERT INTO public.nina_settings (tenant_id, user_id, is_active, whatsapp_verify_token)
    VALUES (_tenant_id, _user_id, true, encode(extensions.gen_random_bytes(24), 'hex'));
  END IF;

  -- 2.2 estagios do Kanban (D20: com `kind`)
  IF NOT EXISTS (
    SELECT 1 FROM public.pipeline_stages
     WHERE tenant_id = _tenant_id AND is_active = true
  ) THEN
    INSERT INTO public.pipeline_stages
      (tenant_id, user_id, title, color, position, is_system, is_active, is_ai_managed, ai_trigger_criteria, kind)
    VALUES
      (_tenant_id, _user_id, 'Novos Leads',     'border-blue-500',   0,   false, true, false,
       'Estágio inicial - todo novo contato começa aqui automaticamente', 'open'),
      (_tenant_id, _user_id, 'Em Qualificação', 'border-yellow-500', 1,   false, true, true,
       'Mover quando: lead responde mensagens, demonstra interesse inicial, faz perguntas sobre produto/serviço, ou menciona necessidade/problema que podemos resolver', 'open'),
      (_tenant_id, _user_id, 'Oportunidade',    'border-purple-500', 2,   false, true, true,
       'Mover quando: lead demonstra intenção de compra, pede preços/propostas/orçamentos, agenda reunião ou demonstração, ou confirma interesse em fechar negócio', 'open'),
      (_tenant_id, _user_id, 'Fechamento',      'border-orange-500', 3,   false, true, false,
       'Negociação final - requer intervenção humana para fechar o deal', 'open'),
      (_tenant_id, _user_id, 'Ganho',           'border-green-500',  100, true,  true, false,
       'Deal fechado com sucesso - cliente confirmou compra', 'won'),
      (_tenant_id, _user_id, 'Perdido',         'border-red-500',    101, true,  true, false,
       'Deal perdido - cliente desistiu ou escolheu concorrente', 'lost');
  END IF;

  -- 2.3 motivos de perda de fabrica
  INSERT INTO public.deal_lost_reasons (tenant_id, label, system_key, position)
  VALUES
    (_tenant_id, 'Sem resposta',  'sem_resposta',  0),
    (_tenant_id, 'Sem interesse', 'sem_interesse', 1)
  ON CONFLICT (tenant_id, system_key) DO NOTHING;

  -- 2.4 horario por dia: os 7 dias sempre, seg-sex 09-18 aberto, sabado e
  -- domingo fechados.
  INSERT INTO public.nina_business_hours (tenant_id, weekday, opens_at, closes_at, is_closed)
  SELECT _tenant_id,
         d.weekday,
         CASE WHEN d.weekday BETWEEN 1 AND 5 THEN TIME '09:00' END,
         CASE WHEN d.weekday BETWEEN 1 AND 5 THEN TIME '18:00' END,
         NOT (d.weekday BETWEEN 1 AND 5)
  FROM generate_series(0, 6) AS d(weekday)
  ON CONFLICT (tenant_id, weekday) DO NOTHING;
END;
$function$;

-- ============================================================================
-- 4. close_deal — o escritor unico de Ganho/Perdido pela tela.
-- ============================================================================
-- SECURITY DEFINER: BYPASSA RLS. Por isso cada leitura e escrita leva
-- `tenant_id = p_tenant_id`, e as checagens de papel sao as do `move_deal_stage`
-- (owner/admin/agent; agent so no deal que ve). A etapa de destino sai do
-- `kind`, nunca do titulo. O historico e o `stage_entered_at` sao do
-- `trg_deal_stage_history` (source `usuario`: o JWT continua o de quem chamou).
--
-- Motivo: `p_lost_reason_id` (FK de `deal_lost_reasons`, por empresa).
-- OBRIGATORIO em `lost`, porque a tela exige (o botao do `LostReasonModal` fica
-- desabilitado sem motivo); PROIBIDO em `won`. `lost_reason` (texto) e zerado
-- e o trigger `deals_deriva_lost_reason` o refaz a partir do id.
create or replace function public.close_deal(
  p_tenant_id      uuid,
  p_deal_id        uuid,
  p_outcome        text,
  p_value          numeric default null,
  p_lost_reason_id uuid    default null
)
 returns json
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_owner_id uuid;
  v_stage_id uuid;
  v_won_at   timestamptz;
  v_lost_at  timestamptz;
  v_entered  timestamptz;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if p_deal_id is null or p_outcome is null or p_outcome not in ('won', 'lost') then
    raise exception 'invalid_input: informe o negocio e o resultado (won ou lost)' using errcode = '22023';
  end if;
  if p_outcome = 'won' and p_lost_reason_id is not null then
    raise exception 'invalid_input: motivo de perda so vale para negocio perdido' using errcode = '22023';
  end if;
  if p_outcome = 'lost' and p_lost_reason_id is null then
    raise exception 'invalid_input: escolha o motivo da perda' using errcode = '22023';
  end if;

  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent']::tenant_role[]) then
    raise exception 'papel_negado: seu papel nesta empresa nao fecha negocio' using errcode = '42501';
  end if;

  select d.owner_id
    into v_owner_id
    from public.deals d
   where d.id = p_deal_id
     and d.tenant_id = p_tenant_id;
  if not found then
    raise exception 'linha_de_outro_tenant: o negocio nao pertence a empresa informada' using errcode = '42501';
  end if;

  -- Agent: so o deal que a RLS dele ve ("Agents manage own deals").
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[])
     and not public.agent_sees_deal(p_tenant_id, v_owner_id) then
    raise exception 'papel_negado: agente so fecha negocio que e dele ou sem dono' using errcode = '42501';
  end if;

  if p_lost_reason_id is not null then
    perform 1
       from public.deal_lost_reasons r
      where r.id = p_lost_reason_id
        and r.tenant_id = p_tenant_id;
    if not found then
      raise exception 'linha_de_outro_tenant: o motivo nao pertence a empresa informada' using errcode = '42501';
    end if;
  end if;

  select s.id
    into v_stage_id
    from public.pipeline_stages s
   where s.tenant_id = p_tenant_id
     and s.kind = p_outcome;
  if not found then
    raise exception 'etapa_ausente: a empresa nao tem a etapa de %', p_outcome using errcode = '22023';
  end if;

  update public.deals d
     set stage_id       = v_stage_id,
         stage          = p_outcome,
         won_at         = case when p_outcome = 'won'  then now() end,
         lost_at        = case when p_outcome = 'lost' then now() end,
         lost_reason_id = p_lost_reason_id,
         lost_reason    = null,
         value          = coalesce(p_value, d.value)
   where d.id = p_deal_id
     and d.tenant_id = p_tenant_id;

  -- RELIDO, e nao `returning`: o `trg_deal_stage_history` e AFTER e atualiza
  -- `stage_entered_at` no fim do UPDATE acima; o `returning` traria o de antes.
  select d.won_at, d.lost_at, d.stage_entered_at
    into v_won_at, v_lost_at, v_entered
    from public.deals d
   where d.id = p_deal_id
     and d.tenant_id = p_tenant_id;

  return json_build_object(
    'tenant_id',        p_tenant_id,
    'deal_id',          p_deal_id,
    'stage_id',         v_stage_id,
    'outcome',          p_outcome,
    'won_at',           v_won_at,
    'lost_at',          v_lost_at,
    'lost_reason_id',   p_lost_reason_id,
    'stage_entered_at', v_entered
  );
end;
$function$;

revoke all on function public.close_deal(uuid, uuid, text, numeric, uuid) from public, anon;
grant execute on function public.close_deal(uuid, uuid, text, numeric, uuid) to authenticated;
