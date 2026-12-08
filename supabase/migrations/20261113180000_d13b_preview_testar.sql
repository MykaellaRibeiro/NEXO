-- ============================================================================
-- D13b · teste da IA sem WhatsApp: pendencia "testar" + cota de uso do preview
-- ============================================================================
-- ADITIVA: tabela nova, 1 RPC nova, `onboarding_pendencias` recriada com a 3a
-- regra (as 2 primeiras e a ordem nao mudam). Nada apagado nem renomeado.
--
-- `agent_preview_uso`: a contagem do limite por empresa (30 chamadas por hora,
-- janela = hora cheia). So a Edge `agent-preview` (service_role) escreve, pela
-- `consumir_cota_preview`. RLS ligada e nenhuma policy: o front nao le nem grava.
-- E a 2a escrita da Edge, alem de `agent_tested_at` — sem ela o limite nao existe.
--
-- A pendencia "Teste a IA antes de ativar" SO vale para empresa com o onboarding
-- ainda aberto (`tenants.onboarding_completed_at` nulo). Decisao do tech lead,
-- 13/11: a conferencia em rollback mostrou que, sem esse filtro, as 13 empresas de
-- cliente ja concluidas ganhavam a pendencia (nenhuma tem `agent_tested_at`, o
-- preview nunca rodou em producao). Com o filtro, empresa concluida nao muda nada.
--
-- Escrita em 07/11 e guardada em docs/provas ate a publicacao da agent-preview;
-- aplicada em 13/11 com este timestamp. A `onboarding_pendencias` anterior e a de
-- 20261106235500 (d17_4_ativacao); backup em docs/provas/D13b.md.
-- ============================================================================

create table public.agent_preview_uso (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  janela timestamptz not null,
  chamadas integer not null default 0 check (chamadas >= 0),
  primary key (tenant_id, janela)
);

alter table public.agent_preview_uso enable row level security;
revoke all on public.agent_preview_uso from anon, authenticated;

comment on table public.agent_preview_uso is
  'D13b. Chamadas da agent-preview por empresa e hora cheia (limite de custo da Anthropic). Escrita so pela consumir_cota_preview (service_role).';

-- Atomica: so incrementa se ainda ha cota; duas chamadas simultaneas nao passam
-- do limite. true = pode chamar a IA; false = limite da hora atingido.
create or replace function public.consumir_cota_preview(p_tenant_id uuid, p_limite integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ok boolean;
begin
  insert into public.agent_preview_uso as u (tenant_id, janela, chamadas)
  values (p_tenant_id, date_trunc('hour', now()), 1)
  on conflict (tenant_id, janela) do update
     set chamadas = u.chamadas + 1
   where u.chamadas < p_limite
  returning true into v_ok;
  return coalesce(v_ok, false);
end;
$$;

revoke all on function public.consumir_cota_preview(uuid, integer) from public, anon, authenticated;
grant execute on function public.consumir_cota_preview(uuid, integer) to service_role;

comment on function public.consumir_cota_preview(uuid, integer) is
  'D13b. Conta uma chamada da agent-preview na hora cheia do tenant; false quando ja chegou a p_limite. So service_role.';

create or replace function public.onboarding_pendencias(p_tenant_id uuid)
returns table (motivo text, passo text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s record;
begin
  if auth.uid() is null
     or not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[], auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select ns.whatsapp_connection_status, ns.company_name, ns.sdr_name, ns.agent_profile, ns.system_prompt_override,
         ns.agent_tested_at, t.onboarding_completed_at
    into s
    from public.nina_settings ns
    join public.tenants t on t.id = ns.tenant_id
   where ns.tenant_id = p_tenant_id;

  if not found then
    raise exception 'settings_not_found' using errcode = 'P0002';
  end if;

  if s.whatsapp_connection_status is distinct from 'connected' then
    motivo := 'WhatsApp não conectado'; passo := 'whatsapp'; return next;
  end if;
  if nullif(btrim(coalesce(s.company_name, '')), '') is null then
    motivo := 'Falta responder: Nome da empresa'; passo := 'ia'; return next;
  end if;
  if nullif(btrim(coalesce(s.sdr_name, '')), '') is null then
    motivo := 'Falta responder: Nome da IA'; passo := 'ia'; return next;
  end if;
  if nullif(btrim(coalesce(s.agent_profile ->> 'products', '')), '') is null then
    motivo := 'Falta responder: O que você vende'; passo := 'ia'; return next;
  end if;
  if nullif(btrim(coalesce(s.agent_profile ->> 'differentials', '')), '') is null then
    motivo := 'Falta responder: Por que escolher vocês'; passo := 'ia'; return next;
  end if;
  if nullif(btrim(coalesce(s.agent_profile ->> 'tone', '')), '') is null then
    motivo := 'Falta responder: Tom de voz'; passo := 'ia'; return next;
  end if;
  -- Perfil salvo sem o prompt gerado (o Continuar do Passo 2 parou no meio):
  -- ativar com o prompt padrao nao pode acontecer.
  if s.system_prompt_override is null then
    motivo := 'Falta salvar o passo Sua IA'; passo := 'ia'; return next;
  end if;
  -- D13b: so a agent-preview grava agent_tested_at, e so com resposta da IA.
  -- So com o onboarding aberto: empresa concluida nao ganha pendencia nova (13/11).
  if s.agent_tested_at is null and s.onboarding_completed_at is null then
    motivo := 'Teste a IA antes de ativar'; passo := 'testar'; return next;
  end if;
  return;
end;
$$;

