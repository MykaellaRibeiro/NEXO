-- D21 · origem do contato e apagar contato.
-- ADITIVO: `deleted_at`, `deleted_by`, `lead_capture_code_id` (+ unique de apoio
-- e FK composta), trigger de origem imutavel, motivo de fabrica
-- `contato_apagado` (seed + backfill), `delete_contact`.
-- EXCECAO APROVADA (nao aditiva), com backup por SQL antes
-- (C:\Users\wolfa\nexo-dumps\D21-2026-11-06, fora do repo):
--   - CHECK `contacts_source_check` ampliado (valores atuais + os do BACKEND),
--     sem mudar dado e sem default;
--   - CHECK `deal_lost_reasons_system_key_check` ampliado (`contato_apagado`);
--   - unicos de telefone e de `@lid` passam a parciais (`deleted_at is null`):
--     os novos sao criados ANTES de remover os antigos, na mesma transacao;
--   - policies de DELETE fisico em `contacts` removidas (o cascade apagaria
--     conversas, deals e notas): a policy ALL de owner/admin vira SELECT +
--     INSERT + UPDATE com as MESMAS expressoes.
-- Fica para a D32/Meta: `tracking_link_id`, `meta_campaign_id`.

-- ============================================================================
-- 1. Colunas novas
-- ============================================================================
alter table public.contacts
  add column deleted_at timestamptz null,
  add column deleted_by uuid null,               -- auth.uid() de quem apagou (sem FK: o usuario pode sair)
  add column lead_capture_code_id uuid null;     -- LP que trouxe o contato (first-touch)

-- FK composta com tenant: o codigo de outra empresa nao entra.
alter table public.lead_capture_codes
  add constraint lead_capture_codes_id_tenant_uniq unique (id, tenant_id);
alter table public.contacts
  add constraint contacts_lead_capture_code_tenant_fkey
  foreign key (lead_capture_code_id, tenant_id) references public.lead_capture_codes (id, tenant_id);

-- ============================================================================
-- 2. CHECK de source: valores atuais + os do BACKEND. NULL segue valendo
--    (= origem desconhecida); sem default novo, nenhum dado muda.
-- ============================================================================
alter table public.contacts drop constraint contacts_source_check;
alter table public.contacts
  add constraint contacts_source_check
  check (source is null or source = any (array[
    'instagram', 'facebook', 'google', 'indicacao', 'csv', 'landing_page', 'whatsapp',
    'tracking_link', 'meta_ads', 'manual', 'unknown'
  ]::text[]));

-- ============================================================================
-- 3. Unicos parciais: contato apagado libera o numero e o @lid. Os novos
--    primeiro; depois os antigos saem; os novos herdam os nomes antigos (o
--    codigo e os comentarios citam esses nomes).
-- ============================================================================
create unique index contacts_tenant_phone_number_unique_ativo
  on public.contacts (tenant_id, phone_number) where deleted_at is null;
create unique index contacts_tenant_whatsapp_lid_uniq_ativo
  on public.contacts (tenant_id, whatsapp_lid) where whatsapp_lid is not null and deleted_at is null;

alter table public.contacts drop constraint contacts_tenant_phone_number_unique;
drop index public.contacts_tenant_whatsapp_lid_uniq;

alter index public.contacts_tenant_phone_number_unique_ativo rename to contacts_tenant_phone_number_unique;
alter index public.contacts_tenant_whatsapp_lid_uniq_ativo rename to contacts_tenant_whatsapp_lid_uniq;

-- ============================================================================
-- 4. Sem DELETE fisico de contato por API. ALL de owner/admin -> SELECT +
--    INSERT + UPDATE com as mesmas expressoes; o DELETE do agent sai. Apagar
--    e so pela `delete_contact` (abaixo).
-- ============================================================================
drop policy "Owners admins manage tenant contacts" on public.contacts;
drop policy "Agents delete own contacts" on public.contacts;

create policy "Owners admins read tenant contacts" on public.contacts
  as permissive for select to authenticated
  using (has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role]));
create policy "Owners admins insert tenant contacts" on public.contacts
  as permissive for insert to authenticated
  with check (has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role]));
create policy "Owners admins update tenant contacts" on public.contacts
  as permissive for update to authenticated
  using (has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role]))
  with check (has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role]));

-- ============================================================================
-- 5. Imutabilidade da origem e do apagamento (vale para todos, service_role
--    inclusive):
--   - `source` so muda de NULL/'unknown' para um valor; depois, nunca;
--   - `lead_capture_code_id` so de NULL para um valor;
--   - `deleted_at`/`deleted_by` so mudam pela `delete_contact` (GUC local
--     `nexo.apagar_contato`), e `deleted_at` nunca volta a NULL.
-- O telefone segue com o `contacts_telefone_imutavel` de sempre.
-- ============================================================================
create or replace function public.contacts_origem_imutavel()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
begin
  if new.source is distinct from old.source
     and old.source is not null and old.source <> 'unknown' then
    raise exception 'origem_imutavel: a origem do contato e gravada uma vez, na criacao' using errcode = '42501';
  end if;
  if new.lead_capture_code_id is distinct from old.lead_capture_code_id
     and old.lead_capture_code_id is not null then
    raise exception 'origem_imutavel: o codigo da LP do contato nao muda' using errcode = '42501';
  end if;
  if (new.deleted_at is distinct from old.deleted_at or new.deleted_by is distinct from old.deleted_by)
     and coalesce(current_setting('nexo.apagar_contato', true), '') <> 'on' then
    raise exception 'apagamento_protegido: contato so e apagado pela delete_contact' using errcode = '42501';
  end if;
  if old.deleted_at is not null and new.deleted_at is null then
    raise exception 'apagamento_protegido: contato apagado nao volta' using errcode = '42501';
  end if;
  return new;
end;
$function$;

create trigger contacts_origem_imutavel
  before update on public.contacts
  for each row execute function public.contacts_origem_imutavel();

-- ============================================================================
-- 6. Motivo de fabrica `contato_apagado`: inativo (nao aparece no modal de
--    perda), usado pela `delete_contact`. Backfill em todo tenant; o seed
--    passa a criar.
-- ============================================================================
alter table public.deal_lost_reasons drop constraint deal_lost_reasons_system_key_check;
alter table public.deal_lost_reasons
  add constraint deal_lost_reasons_system_key_check
  check (system_key is null or system_key = any (array['sem_resposta', 'sem_interesse', 'contato_apagado']::text[]));

insert into public.deal_lost_reasons (tenant_id, label, system_key, position, is_active)
select t.id, 'Contato apagado', 'contato_apagado', 99, false
  from public.tenants t
on conflict do nothing;

-- GUARDA: todo tenant fica com o motivo (um rotulo "Contato apagado" proprio
-- ja existente faria o ON CONFLICT pular o tenant).
do $$
declare
  v_sem int;
begin
  select count(*) into v_sem
    from public.tenants t
   where not exists (select 1 from public.deal_lost_reasons r
                      where r.tenant_id = t.id and r.system_key = 'contato_apagado');
  if v_sem > 0 then
    raise exception 'D21: % tenant(s) sem o motivo contato_apagado; migration abortada', v_sem;
  end if;
end $$;

-- Corpo vigente (D20, 20261106200000) repetido inteiro; o UNICO bloco que muda
-- e o 2.3, que ganha o motivo `contato_apagado` (inativo).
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

  -- 2.3 motivos de perda de fabrica (D21: + `contato_apagado`, inativo)
  INSERT INTO public.deal_lost_reasons (tenant_id, label, system_key, position, is_active)
  VALUES
    (_tenant_id, 'Sem resposta',    'sem_resposta',    0,  true),
    (_tenant_id, 'Sem interesse',   'sem_interesse',   1,  true),
    (_tenant_id, 'Contato apagado', 'contato_apagado', 99, false)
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
-- 7. delete_contact — o UNICO jeito de apagar contato.
-- ============================================================================
-- SECURITY DEFINER: BYPASSA RLS. Cada leitura e escrita leva `tenant_id`.
-- So owner/admin (decisao da D21). Marca `deleted_at`/`deleted_by`; as
-- conversas ficam; cada deal ABERTO do contato vira Perdido pela `close_deal`
-- (escritor unico) com o motivo `contato_apagado`. O numero fica livre: a
-- proxima mensagem dele cria contato novo (unicos parciais).
create or replace function public.delete_contact(p_tenant_id uuid, p_contact_id uuid)
 returns json
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_apagado  timestamptz;
  v_motivo   uuid;
  v_deal     record;
  v_perdidos int := 0;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if p_contact_id is null then
    raise exception 'invalid_input: informe o contato' using errcode = '22023';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception 'papel_negado: so o dono ou um administrador apaga contato' using errcode = '42501';
  end if;

  select c.deleted_at
    into v_apagado
    from public.contacts c
   where c.id = p_contact_id
     and c.tenant_id = p_tenant_id
   for update;
  if not found then
    raise exception 'linha_de_outro_tenant: o contato nao pertence a empresa informada' using errcode = '42501';
  end if;
  if v_apagado is not null then
    raise exception 'invalid_input: o contato ja foi apagado' using errcode = '22023';
  end if;

  select r.id
    into v_motivo
    from public.deal_lost_reasons r
   where r.tenant_id = p_tenant_id
     and r.system_key = 'contato_apagado';
  if not found then
    raise exception 'motivo_ausente: a empresa nao tem o motivo contato_apagado' using errcode = '22023';
  end if;

  for v_deal in
    select d.id
      from public.deals d
     where d.tenant_id = p_tenant_id
       and d.contact_id = p_contact_id
       and d.won_at is null
       and d.lost_at is null
  loop
    perform public.close_deal(p_tenant_id, v_deal.id, 'lost', null, v_motivo);
    v_perdidos := v_perdidos + 1;
  end loop;

  perform set_config('nexo.apagar_contato', 'on', true);
  update public.contacts c
     set deleted_at = now(),
         deleted_by = auth.uid()
   where c.id = p_contact_id
     and c.tenant_id = p_tenant_id
  returning c.deleted_at into v_apagado;
  perform set_config('nexo.apagar_contato', '', true);

  return json_build_object(
    'tenant_id',      p_tenant_id,
    'contact_id',     p_contact_id,
    'deleted_at',     v_apagado,
    'deals_perdidos', v_perdidos
  );
end;
$function$;

revoke all on function public.delete_contact(uuid, uuid) from public, anon;
grant execute on function public.delete_contact(uuid, uuid) to authenticated;
