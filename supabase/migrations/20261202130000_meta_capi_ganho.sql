-- §8 258 (passo 2, 01/12): ganho volta para a campanha — API de Conversoes da Meta.
--
-- Esta migration so cria o ESTADO e o ENFILEIRAMENTO. O envio e da Edge meta-capi-sender
-- (outra etapa, nao publicada sem OK do tech lead) e o agendador dela e outra migration.
--
-- Decisoes (Pessoa A/tech lead, 01/12):
--   - AJUSTE 01/12: pixel/dataset comum (Purchase por <dataset_id>/events) para TODAS as empresas,
--     API oficial ou Evolution; sem exigir WABA nem page_id. A linha grava o canal da empresa
--     (api_oficial | evolution | outro) so para comparar a qualidade do casamento depois;
--   - moeda BRL fixa (moeda por empresa = item do §8);
--   - token no Vault (vault.create_secret / update_secret); a tabela guarda so o id do segredo,
--     nunca o texto, e o authenticated nem le essa coluna;
--   - config gravada so pela equipe Wolf (plataforma_age_em), como definir_metricas_marketing;
--   - ganho desfeito: nada na Meta; a linha de envio fica como esta (event_id unico por empresa,
--     entao um re-ganho nao duplica).
--
-- O gancho mora em fechar_deal_nucleo (ponto unico do ganho; close_deal e o arrasto delegam a ela).
-- Telefone e e-mail NUNCA sao gravados em claro: so o SHA-256 (telefone = digitos E.164 sem +; e-mail = minusculo, sem espacos).
-- Falha no enfileiramento nao derruba o ganho (aviso no log do banco, a venda segue).

-- 1. config por empresa ------------------------------------------------------------------
create table public.meta_capi_config (
  tenant_id       uuid primary key references public.tenants(id) on delete cascade,
  dataset_id      text not null check (dataset_id ~ '^[0-9]{5,25}$'),
  token_secret_id uuid not null,
  test_event_code text null check (test_event_code is null or test_event_code ~ '^[A-Za-z0-9_-]{1,40}$'),
  ativo           boolean not null default true,
  alterado_por    uuid,
  alterado_em     timestamptz not null default now()
);
comment on table public.meta_capi_config is
  '§8 258: dataset da Meta por empresa. O token NAO esta aqui: token_secret_id aponta para vault.secrets e authenticated nao le essa coluna (grant por coluna). test_event_code so em empresa de QA/teste.';

alter table public.meta_capi_config enable row level security;
create policy meta_capi_config_select on public.meta_capi_config
  for select to authenticated
  using (public.plataforma_age_em(tenant_id));

revoke all on table public.meta_capi_config from public, anon, authenticated;
grant select (tenant_id, dataset_id, test_event_code, ativo, alterado_em) on public.meta_capi_config to authenticated;
grant all on table public.meta_capi_config to service_role;

-- 2. fila e registro de envios -------------------------------------------------------------
create table public.meta_capi_envios (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references public.tenants(id) on delete cascade,
  deal_id              uuid not null,
  event_id             text not null,
  event_time           timestamptz not null,
  valor                numeric(12,2) not null check (valor > 0),
  moeda                text not null default 'BRL',
  ctwa_clid            text null,
  ad_id                text null,
  ph_hash              text not null check (ph_hash ~ '^[0-9a-f]{64}$'),
  em_hash              text null check (em_hash is null or em_hash ~ '^[0-9a-f]{64}$'),
  external_id_hash     text null check (external_id_hash is null or external_id_hash ~ '^[0-9a-f]{64}$'),
  fn_hash              text null check (fn_hash is null or fn_hash ~ '^[0-9a-f]{64}$'),
  ln_hash              text null check (ln_hash is null or ln_hash ~ '^[0-9a-f]{64}$'),
  ct_hash              text null check (ct_hash is null or ct_hash ~ '^[0-9a-f]{64}$'),
  st_hash              text null check (st_hash is null or st_hash ~ '^[0-9a-f]{64}$'),
  order_id             text null,
  itens                jsonb null,
  canal                text not null check (canal in ('api_oficial', 'evolution', 'outro')),
  status               text not null default 'pendente' check (status in ('pendente', 'enviado', 'falhou')),
  tentativas           int  not null default 0,
  proxima_tentativa_em timestamptz not null default now(),
  resposta_resumo      text null check (resposta_resumo is null or length(resposta_resumo) <= 300),
  enviado_em           timestamptz null,
  criado_em            timestamptz not null default now(),
  constraint meta_capi_envios_deal_fk foreign key (deal_id, tenant_id)
    references public.deals (id, tenant_id) on delete cascade,
  constraint meta_capi_envios_evento_uniq unique (tenant_id, event_id)
);
comment on table public.meta_capi_envios is
  '§8 258: um Purchase por negocio ganho (event_id = won-<deal_id>, unico por empresa). ph_hash/em_hash = sha256 do telefone (digitos) e do e-mail (minusculo), nunca o texto. external_id/fn/ln/ct/st_hash = sha256 do id do contato e de nome/cidade/estado (minusculo, sem acento); order_id = id do negocio; itens = product_id, nome, quantidade, preco dos itens do negocio (nulo se sem itens ou leitura falhou). canal = api_oficial | evolution | outro. resposta_resumo: codigo ou frase curta, nunca o corpo da Meta.';
create index meta_capi_envios_fila on public.meta_capi_envios (proxima_tentativa_em) where status = 'pendente';

alter table public.meta_capi_envios enable row level security;
create policy meta_capi_envios_select on public.meta_capi_envios
  for select to authenticated
  using (public.has_tenant_role(tenant_id, array['owner', 'admin']::tenant_role[])
         or public.plataforma_age_em(tenant_id));

revoke all on table public.meta_capi_envios from public, anon, authenticated;
grant select (id, tenant_id, deal_id, event_id, event_time, valor, moeda, canal, status, tentativas, enviado_em, criado_em)
  on public.meta_capi_envios to authenticated;
grant all on table public.meta_capi_envios to service_role;

-- 3. escrita da config: so a equipe Wolf, token no Vault ---------------------------------------
create function public.definir_meta_capi(
  p_tenant_id uuid, p_dataset_id text, p_token text default null,
  p_test_event_code text default null, p_ativo boolean default true)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_secret uuid;
  v_dataset text := btrim(coalesce(p_dataset_id, ''));
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.plataforma_age_em(p_tenant_id) then
    raise exception 'papel_negado: so a equipe Wolf configura a Meta' using errcode = '42501';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    raise exception 'not_found: empresa inexistente' using errcode = 'P0002';
  end if;
  if v_dataset !~ '^[0-9]{5,25}$' then
    raise exception 'invalid_input: dataset invalido' using errcode = '22023';
  end if;
  if p_test_event_code is not null and p_test_event_code !~ '^[A-Za-z0-9_-]{1,40}$' then
    raise exception 'invalid_input: codigo de teste invalido' using errcode = '22023';
  end if;

  select c.token_secret_id into v_secret from public.meta_capi_config c where c.tenant_id = p_tenant_id;
  if p_token is not null and btrim(p_token) <> '' then
    if v_secret is null then
      v_secret := vault.create_secret(btrim(p_token), 'meta_capi_' || p_tenant_id::text, 'token CAPI da empresa');
    else
      perform vault.update_secret(v_secret, btrim(p_token));
    end if;
  elsif v_secret is null then
    raise exception 'invalid_input: informe o token na primeira configuracao' using errcode = '22023';
  end if;

  insert into public.meta_capi_config (tenant_id, dataset_id, token_secret_id, test_event_code, ativo, alterado_por, alterado_em)
  values (p_tenant_id, v_dataset, v_secret, p_test_event_code, coalesce(p_ativo, true), auth.uid(), now())
  on conflict (tenant_id) do update
    set dataset_id = excluded.dataset_id, token_secret_id = excluded.token_secret_id,
        test_event_code = excluded.test_event_code, ativo = excluded.ativo,
        alterado_por = excluded.alterado_por, alterado_em = excluded.alterado_em;

  return jsonb_build_object('tenant_id', p_tenant_id, 'dataset_id', v_dataset,
                            'test_event_code', p_test_event_code, 'ativo', coalesce(p_ativo, true));
end;
$function$;
revoke all on function public.definir_meta_capi(uuid, text, text, text, boolean) from public, anon;
grant execute on function public.definir_meta_capi(uuid, text, text, text, boolean) to authenticated;

-- 4. leitura do token: so a Edge (service_role) ---------------------------------------------------
create function public.meta_capi_token(p_tenant_id uuid)
 returns text
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select s.decrypted_secret
    from public.meta_capi_config c
    join vault.decrypted_secrets s on s.id = c.token_secret_id
   where c.tenant_id = p_tenant_id and c.ativo;
$function$;
revoke all on function public.meta_capi_token(uuid) from public, anon, authenticated;
grant execute on function public.meta_capi_token(uuid) to service_role;

-- 5. o gancho: fechar_deal_nucleo (corpo de 20261110071500 + enfileiramento no ganho) ----------
create or replace function public.fechar_deal_nucleo(
  p_tenant_id uuid,
  p_deal_id uuid,
  p_outcome text,
  p_value numeric,
  p_lost_reason_id uuid,
  p_stage_id_lido uuid
)
 returns text
 language plpgsql
 security invoker
 set search_path to 'public'
as $function$
declare
  v_stage_id uuid;
  v_itens jsonb;
begin
  select s.id
    into v_stage_id
    from public.pipeline_stages s
   where s.tenant_id = p_tenant_id
     and s.kind = p_outcome;
  if not found then
    return 'sem_etapa';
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
     and d.tenant_id = p_tenant_id
     and (p_stage_id_lido is null or d.stage_id = p_stage_id_lido);
  if not found then
    return 'corrida_perdida';
  end if;

  -- §8 258: ganho com origem de anuncio, empresa com dataset da Meta (qualquer canal) => 1 Purchase na fila.
  -- Sem origem, sem Meta ou sem valor: nao faz nada. Nao derruba o ganho.
  if p_outcome = 'won' then
    -- itens do negocio (so para o evento): se a leitura falhar, o evento entra na fila com itens nulo.
    begin
      select jsonb_agg(jsonb_build_object('product_id', di.product_id, 'nome', p.name,
                                          'quantidade', di.quantidade, 'preco', di.preco_unitario)
                       order by di.criado_em, di.id)
        into v_itens
        from public.deal_items di
        join public.products p on p.id = di.product_id and p.tenant_id = di.tenant_id
       where di.deal_id = p_deal_id
         and di.tenant_id = p_tenant_id;
    exception when others then
      v_itens := null;
      raise warning 'meta_capi: leitura dos itens falhou (deal %, sqlstate %)', p_deal_id, sqlstate;
    end;
    begin
      insert into public.meta_capi_envios
             (tenant_id, deal_id, event_id, event_time, valor, moeda, ctwa_clid, ad_id, ph_hash, em_hash,
              external_id_hash, fn_hash, ln_hash, ct_hash, st_hash, order_id, itens, canal)
      select d.tenant_id, d.id, 'won-' || d.id::text, coalesce(d.won_at, now()), d.value, 'BRL',
             d.ctwa_clid, d.ad_id,
             encode(extensions.digest(regexp_replace(c.phone_number, '\D', '', 'g'), 'sha256'), 'hex'),
             case when nullif(btrim(coalesce(c.email, '')), '') is not null
                  then encode(extensions.digest(lower(btrim(c.email)), 'sha256'), 'hex') end,
             encode(extensions.digest(c.id::text, 'sha256'), 'hex'),
             encode(extensions.digest(x.fn, 'sha256'), 'hex'),
             encode(extensions.digest(x.ln, 'sha256'), 'hex'),
             encode(extensions.digest(x.ct, 'sha256'), 'hex'),
             encode(extensions.digest(x.st, 'sha256'), 'hex'),
             d.id::text, v_itens,
             case when ns.whatsapp_provider = 'cloud_api'
                       and coalesce(btrim(ns.whatsapp_business_account_id), '') <> '' then 'api_oficial'
                  when ns.whatsapp_provider = 'evolution' then 'evolution'
                  else 'outro' end
        from public.deals d
        join public.contacts c           on c.id = d.contact_id and c.tenant_id = d.tenant_id
        join public.meta_capi_config cfg on cfg.tenant_id = d.tenant_id and cfg.ativo
        join public.nina_settings ns     on ns.tenant_id = d.tenant_id
        -- minusculas, sem acento, sem espaco nas pontas; vazio = null (nunca string vazia).
        -- fn = primeira palavra do nome, ln = o resto (null se o nome tem uma palavra so).
        cross join lateral (
          select split_part(n.nome, ' ', 1) as fn,
                 nullif(btrim(substr(n.nome, length(split_part(n.nome, ' ', 1)) + 1)), '') as ln,
                 nullif(btrim(lower(extensions.unaccent(coalesce(c.city, '')))), '') as ct,
                 nullif(btrim(lower(extensions.unaccent(coalesce(c.state, '')))), '') as st
            from (select nullif(regexp_replace(btrim(lower(extensions.unaccent(coalesce(c.name, '')))), '\s+', ' ', 'g'), '') as nome) n
        ) x
       where d.id = p_deal_id
         and d.tenant_id = p_tenant_id
         and coalesce(d.value, 0) > 0
         and coalesce(c.phone_number, '') <> ''
         and (d.ctwa_clid is not null or d.ad_id is not null)
      on conflict (tenant_id, event_id) do nothing;
    exception when others then
      raise warning 'meta_capi: enfileiramento falhou (deal %, sqlstate %)', p_deal_id, sqlstate;
    end;
  end if;

  return 'fechado';
end;
$function$;

revoke all on function public.fechar_deal_nucleo(uuid, uuid, text, numeric, uuid, uuid)
  from public, anon, authenticated, service_role;
