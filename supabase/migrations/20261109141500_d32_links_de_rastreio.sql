-- D32 · tabelas de link e atribuição (parte da sessão M). ADITIVA.
--   - `tracking_links`, `tracking_link_clicks` (quem grava clique é a D33);
--   - `contacts.tracking_link_id` com FK composta (tenant) e a trava de origem
--     estendida (só de NULL para um valor);
--   - `create_tracking_link` (owner ou admin).
-- A ATRIBUIÇÃO é NA CRIAÇÃO do contato, pelos webhooks (helper
-- `_shared/codigo-rastreio.ts`, sessão B): `attribute_contact_from_code` saiu do
-- contrato (a trava `contacts_origem_imutavel` da D21 continua inteira).
-- Base do link curto: Vault `tracking_redirect_url`, gravada à parte (nunca aqui).

-- ============================================================================
-- 1. tracking_links
-- ============================================================================
create table public.tracking_links (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  -- Global (um host, um espaço de códigos): 4 a 6 caracteres sem 0 O 1 I.
  code              text not null
                    check (code ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4,6}$'),
  name              text not null check (length(btrim(name)) > 0),
  channel           text not null
                    check (channel in ('meta_ads', 'google_ads', 'instagram', 'site', 'email', 'other')),
  campaign_name     text null,
  utm_source        text null,
  utm_medium        text null,
  utm_campaign      text null,
  utm_content       text null,
  -- Sem o código: o redirect (D33) acrescenta ' [NX-<code>]'.
  message_text      text not null check (length(btrim(message_text)) > 0),
  -- Copiado de `nina_settings.whatsapp_number` na criação; editável. E.164 sem '+'.
  destination_phone text not null check (destination_phone ~ '^[0-9]{10,15}$'),
  active            boolean not null default true,
  archived_at       timestamptz null,
  created_by        uuid null,               -- auth.uid() de quem criou (sem FK: o usuário pode sair)
  created_at        timestamptz not null default now(),
  constraint tracking_links_id_tenant_uniq unique (id, tenant_id)
);
create unique index tracking_links_code_uniq on public.tracking_links (code);
create index idx_tracking_links_tenant on public.tracking_links (tenant_id, created_at desc);

-- ============================================================================
-- 2. tracking_link_clicks — só INSERT pela `tracking-redirect` (D33, service_role).
-- ============================================================================
create table public.tracking_link_clicks (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  tracking_link_id uuid not null,
  clicked_at       timestamptz not null default now(),
  user_agent       text null,
  referer          text null,
  ip_hash          text null,                -- sha256 do IP + sal do dia; nunca o IP
  constraint tracking_link_clicks_link_tenant_fkey
    foreign key (tracking_link_id, tenant_id) references public.tracking_links (id, tenant_id) on delete cascade
);
create index idx_tracking_link_clicks_link on public.tracking_link_clicks (tracking_link_id, clicked_at);
create index idx_tracking_link_clicks_tenant on public.tracking_link_clicks (tenant_id, clicked_at);

-- ============================================================================
-- 3. RLS e grants. Os privilégios padrão do schema dariam INSERT/UPDATE/DELETE
--    a `authenticated` em tabela nova: tudo revogado e concedido só o que vale.
--   tracking_links: SELECT membro; UPDATE owner/admin SÓ em name, active,
--     message_text, destination_phone, archived_at (grant por coluna); INSERT
--     só pela RPC; DELETE ninguém.
--   tracking_link_clicks: SELECT membro; escrita ninguém (service_role).
-- ============================================================================
alter table public.tracking_links enable row level security;
alter table public.tracking_link_clicks enable row level security;

revoke all on table public.tracking_links from anon, authenticated;
revoke all on table public.tracking_link_clicks from anon, authenticated;
grant select on table public.tracking_links to authenticated;
grant update (name, active, message_text, destination_phone, archived_at) on table public.tracking_links to authenticated;
grant select on table public.tracking_link_clicks to authenticated;

create policy "Members read tenant tracking_links" on public.tracking_links
  as permissive for select to authenticated
  using (public.is_tenant_member(tenant_id));
create policy "Owners admins update tenant tracking_links" on public.tracking_links
  as permissive for update to authenticated
  using (public.has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role]))
  with check (public.has_tenant_role(tenant_id, array['owner'::tenant_role, 'admin'::tenant_role]));
create policy "Members read tenant tracking_link_clicks" on public.tracking_link_clicks
  as permissive for select to authenticated
  using (public.is_tenant_member(tenant_id));

-- ============================================================================
-- 4. contacts.tracking_link_id — o link que trouxe o contato (first-touch).
-- ============================================================================
alter table public.contacts
  add column tracking_link_id uuid null;
alter table public.contacts
  add constraint contacts_tracking_link_tenant_fkey
  foreign key (tracking_link_id, tenant_id) references public.tracking_links (id, tenant_id);
create index idx_contacts_tracking_link on public.contacts (tracking_link_id) where tracking_link_id is not null;

-- Trava de origem: corpo vigente (D21, 20261106233000) + o bloco do link.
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
  -- D32: o link que trouxe o contato so de NULL para um valor; depois, nunca.
  if new.tracking_link_id is distinct from old.tracking_link_id
     and old.tracking_link_id is not null then
    raise exception 'origem_imutavel: o link que trouxe o contato nao muda' using errcode = '42501';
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

-- ============================================================================
-- 5. create_tracking_link — owner ou admin. SECURITY DEFINER: BYPASSA RLS; o
--    papel e o tenant são conferidos na primeira linha e tudo leva `tenant_id`.
--    `p_utm`: chaves `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`.
--    `short_url` = Vault `tracking_redirect_url` + '/' + code (sem a base, nada
--    é criado).
-- ============================================================================
create or replace function public.create_tracking_link(
  p_tenant_id     uuid,
  p_name          text,
  p_channel       text,
  p_campaign_name text  default null,
  p_utm           jsonb default null,
  p_message_text  text  default null
)
 returns table(id uuid, code text, short_url text)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_alfabeto constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';  -- 32 símbolos
  v_fone     text;
  v_base     text;
  v_code     text;
  v_bytes    bytea;
  v_id       uuid;
  v_tent     int;
  i          int;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception 'papel_negado: so o dono ou um administrador cria link' using errcode = '42501';
  end if;
  if p_name is null or length(btrim(p_name)) = 0 then
    raise exception 'invalid_input: de um nome ao link' using errcode = '22023';
  end if;
  if p_channel is null or p_channel not in ('meta_ads', 'google_ads', 'instagram', 'site', 'email', 'other') then
    raise exception 'invalid_input: canal invalido' using errcode = '22023';
  end if;
  if p_message_text is null or length(btrim(p_message_text)) = 0 then
    raise exception 'invalid_input: escreva a mensagem que o lead vai enviar' using errcode = '22023';
  end if;
  if p_message_text like '%[NX-%' then
    raise exception 'invalid_input: a mensagem nao leva o codigo; ele e acrescentado no envio' using errcode = '22023';
  end if;
  if p_utm is not null and jsonb_typeof(p_utm) <> 'object' then
    raise exception 'invalid_input: p_utm deve ser um objeto' using errcode = '22023';
  end if;

  select nullif(btrim(ns.whatsapp_number), '') into v_fone
    from public.nina_settings ns where ns.tenant_id = p_tenant_id;
  if v_fone is null then
    raise exception 'invalid_input: conecte o WhatsApp antes de criar link' using errcode = '22023';
  end if;

  select nullif(btrim(ds.decrypted_secret), '') into v_base
    from vault.decrypted_secrets ds where ds.name = 'tracking_redirect_url';
  if v_base is null then
    raise exception 'configuracao_ausente: base do link curto nao configurada' using errcode = 'P0001';
  end if;

  -- Código de 5 símbolos (32^5 ≈ 33,5 milhões), aleatório e uniforme
  -- (256 é múltiplo de 32). Colisão: tenta de novo, até 5 vezes.
  for v_tent in 1..5 loop
    v_bytes := extensions.gen_random_bytes(5);
    v_code := '';
    for i in 0..4 loop
      v_code := v_code || substr(v_alfabeto, (get_byte(v_bytes, i) % 32) + 1, 1);
    end loop;

    insert into public.tracking_links as tl
      (tenant_id, code, name, channel, campaign_name, utm_source, utm_medium, utm_campaign, utm_content,
       message_text, destination_phone, created_by)
    values
      (p_tenant_id, v_code, btrim(p_name), p_channel, nullif(btrim(p_campaign_name), ''),
       nullif(btrim(p_utm ->> 'utm_source'), ''), nullif(btrim(p_utm ->> 'utm_medium'), ''),
       nullif(btrim(p_utm ->> 'utm_campaign'), ''), nullif(btrim(p_utm ->> 'utm_content'), ''),
       btrim(p_message_text), v_fone, auth.uid())
    on conflict (code) do nothing
    returning tl.id into v_id;

    if v_id is not null then
      id := v_id;
      code := v_code;
      short_url := rtrim(v_base, '/') || '/' || v_code;
      return next;
      return;
    end if;
  end loop;

  raise exception 'codigo_indisponivel: tente de novo' using errcode = 'P0001';
end;
$function$;

revoke all on function public.create_tracking_link(uuid, text, text, text, jsonb, text) from public, anon;
grant execute on function public.create_tracking_link(uuid, text, text, text, jsonb, text) to authenticated;
