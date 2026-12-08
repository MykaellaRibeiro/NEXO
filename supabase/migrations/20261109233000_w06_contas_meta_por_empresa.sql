-- W06 · contas de anúncio do Meta: N por empresa, só a equipe Wolf conecta/desconecta.
--
-- FONTE ÚNICA: `tenant_ad_accounts`. Conta ativa = `disconnected_at is null`. A
-- `meta-ads-sync` deixa de ler `nina_settings.meta_ad_account_id` e
-- `nina_settings.meta_access_token` (as duas colunas ficam até o DROP da D40, regra 10).
-- Desconectar NÃO apaga campanhas, anúncios, insights nem rodadas: elas já levam
-- `ad_account_id` na chave e somem só da visão padrão (contas ativas).
--
-- TRAVA POR CONTA: `tenant_ad_accounts.meta_sync_last_attempt_at` substitui a de
-- `nina_settings` (mesma regra: < 15 min recusa; cron só > 20 h).
--
-- Decisões de 09/11/2026 (regra provisória, a Pessoa A confirma depois):
--   * "Pessoa A" (id-13): só a conta em uso fica ativa; as outras 2
--     entram desconectadas (dados mantidos). Regra geral do backfill abaixo:
--     vínculo que não é a conta de `nina_settings` entra desconectado — hoje só ela.
--   * Conta de final 0123 (Cliente C, Pessoa B, Pessoa C): não muda; é a
--     conta em uso nas três, então segue ativa nas três.

-- a) colunas
alter table public.tenant_ad_accounts
  add column connected_at              timestamptz not null default now(),
  add column connected_by              uuid null,
  add column disconnected_at           timestamptz null,
  add column disconnected_by           uuid null,
  add column meta_sync_last_attempt_at timestamptz null;

-- b) backfill: conexão = criação; a trava herda a última tentativa da conta em uso;
--    o que não é a conta em uso entra desconectado.
update public.tenant_ad_accounts a
   set connected_at = a.created_at,
       meta_sync_last_attempt_at = case
         when s.meta_ad_account_id is not null
          and (a.ad_account_id = s.meta_ad_account_id or a.ad_account_id = 'act_' || s.meta_ad_account_id)
         then s.meta_sync_last_attempt_at end,
       disconnected_at = case
         when s.meta_ad_account_id is null
           or not (a.ad_account_id = s.meta_ad_account_id or a.ad_account_id = 'act_' || s.meta_ad_account_id)
         then now() end
  from public.nina_settings s
 where s.tenant_id = a.tenant_id;

-- Vínculo sem linha em nina_settings: desconectado (não havia quem o usasse).
update public.tenant_ad_accounts a
   set connected_at = a.created_at, disconnected_at = now()
 where not exists (select 1 from public.nina_settings s where s.tenant_id = a.tenant_id);

-- GUARDA QUE ABORTA: o backfill tem de dar exatamente o que foi medido em 09/11
-- (11 vínculos; 2 desconectados, os dois de id-13). Qualquer outra coisa = o banco
-- mudou desde a medição, e a decisão precisa ser revista antes.
do $$
declare
  v_total int; v_desc int; v_desc_fora int; v_ativos_00365 int;
begin
  select count(*), count(*) filter (where disconnected_at is not null),
         count(*) filter (where disconnected_at is not null and tenant_id::text not like 'id-13%'),
         count(*) filter (where disconnected_at is null and tenant_id::text like 'id-13%')
    into v_total, v_desc, v_desc_fora, v_ativos_00365
    from public.tenant_ad_accounts;
  if v_desc <> 2 or v_desc_fora <> 0 or v_ativos_00365 <> 1 then
    raise exception 'W06 backfill fora do medido: total=% desconectados=% fora_de_id-13=% ativos_id-13=%',
      v_total, v_desc, v_desc_fora, v_ativos_00365;
  end if;
end $$;

create index if not exists tenant_ad_accounts_ativas_fila
  on public.tenant_ad_accounts (meta_sync_last_attempt_at nulls first)
  where disconnected_at is null;

-- c) conectar / desconectar: SÓ equipe Wolf (`is_platform_admin()` na primeira linha).
create or replace function public.connect_meta_ad_account(p_tenant_id uuid, p_ad_account_id text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_conta text := btrim(coalesce(p_ad_account_id, ''));
begin
  if not public.is_platform_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_tenant_id is null or not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    raise exception 'invalid_input: empresa' using errcode = '22023';
  end if;
  if v_conta !~ '^(act_)?[0-9]{5,20}$' then
    raise exception 'invalid_input: conta de anúncio (act_ + números)' using errcode = '22023';
  end if;
  if v_conta !~ '^act_' then
    v_conta := 'act_' || v_conta;
  end if;

  insert into public.tenant_ad_accounts (tenant_id, ad_account_id, connected_at, connected_by)
  values (p_tenant_id, v_conta, now(), auth.uid())
  on conflict (tenant_id, ad_account_id) do update
     set connected_at = now(), connected_by = auth.uid(),
         disconnected_at = null, disconnected_by = null
   where public.tenant_ad_accounts.disconnected_at is not null;

  return v_conta;
end;
$$;

create or replace function public.disconnect_meta_ad_account(p_tenant_id uuid, p_ad_account_id text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_conta text := btrim(coalesce(p_ad_account_id, ''));
begin
  if not public.is_platform_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_conta !~ '^act_' then
    v_conta := 'act_' || v_conta;
  end if;
  if not exists (select 1 from public.tenant_ad_accounts a where a.tenant_id = p_tenant_id and a.ad_account_id = v_conta) then
    raise exception 'not_found: conta não vinculada a esta empresa' using errcode = 'P0002';
  end if;

  -- Já desconectada: nada muda (idempotente). Dados ficam (ver o cabeçalho).
  update public.tenant_ad_accounts
     set disconnected_at = now(), disconnected_by = auth.uid()
   where tenant_id = p_tenant_id and ad_account_id = v_conta and disconnected_at is null;

  return v_conta;
end;
$$;

revoke all on function public.connect_meta_ad_account(uuid, text) from public, anon;
revoke all on function public.disconnect_meta_ad_account(uuid, text) from public, anon;
grant execute on function public.connect_meta_ad_account(uuid, text) to authenticated;
grant execute on function public.disconnect_meta_ad_account(uuid, text) to authenticated;

comment on function public.connect_meta_ad_account(uuid, text) is
  'W06: equipe Wolf (is_platform_admin) conecta ou reconecta uma conta de anúncio do Meta numa empresa. Devolve o act_…';
comment on function public.disconnect_meta_ad_account(uuid, text) is
  'W06: equipe Wolf desconecta uma conta; campanhas, anúncios e insights dela ficam (escondidos da visão padrão).';

-- d) a escolha pelo cliente fecha: `claim_meta_ad_account` deixa de ser chamável
--    pela API (fica no banco até a D40; o front antigo que a chama passa a receber 42501).
revoke execute on function public.claim_meta_ad_account(uuid, text) from authenticated, public, anon;

-- e) `nina_settings.meta_access_token` deixa de ser legível pela API. Owner/admin
--    liam pela policy "Owners admins manage tenant nina_settings" + o SELECT da tabela
--    inteira. Coluna não se esconde com REVOKE de coluna quando o GRANT é de tabela:
--    troca-se o SELECT de tabela pelo SELECT de TODAS AS OUTRAS colunas.
--    ATENÇÃO para migrations futuras: coluna nova em nina_settings precisa de
--    `grant select (<coluna>) on public.nina_settings to authenticated` explícito.
revoke select on public.nina_settings from authenticated;
do $$
declare v_cols text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position)
    into v_cols
    from information_schema.columns
   where table_schema = 'public' and table_name = 'nina_settings' and column_name <> 'meta_access_token';
  execute format('grant select (%s) on public.nina_settings to authenticated', v_cols);
end $$;
