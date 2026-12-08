-- CAT1.2 (Nexo Joias): guia de tamanhos. ADITIVA: tabela size_guides e 2 funções novas.
-- Nenhuma tabela, função, policy ou grant existente muda.
--
-- size_guides: um guia por tipo de peça por empresa (unique (tenant_id, piece_type), que também é o
--   índice por tenant_id). piece_type com o mesmo check de products.piece_type (20261119080001).
--   Título e texto não vazios; texto até 4.000 caracteres; image_url só http/https; active nasce true
--   (a RPC não muda active: não está na assinatura do 05). updated_at é gravado pela RPC (sem gatilho).
--   RLS ligada; SELECT para membro (qualquer papel) ou plataforma_age_em, o mesmo predicado de
--   reseller_settings (20261119070002:55-56). Sem escrita direta: revoke total de
--   public/anon/authenticated (o ALTER DEFAULT PRIVILEGES de 20260819170000:74-75 daria tudo) e
--   SELECT por coluna a authenticated. Quem escreve é save_size_guide.
--
-- RPCs (SECURITY DEFINER, search_path vazio; BYPASSAM RLS: todo acesso filtra por p_tenant_id):
--   save_size_guide(p_tenant_id, p_piece_type, p_title, p_content, p_image_url) → a linha.
--     Owner/admin. Empresa joias. Cria ou atualiza pelo (tenant_id, piece_type). Título, texto e
--     link aparados; link vazio = null.
--   list_size_guides(p_tenant_id) → piece_type, title, content, image_url, active, updated_at, na
--     ordem anel, brinco, colar, pulseira, conjunto, outro. Membro ou plataforma_age_em. Empresa joias.
--   Revendedora e mini site leem depois por RPC própria (REV2.1) e pela storefront-public (CAT3.1).
-- Erros: '<código>: <frase>' com errcode 42501/22023 e HINT fixo em snake_case (o front escolhe o
--   texto do 03 pelo HINT): sem_permissao, empresa_nao_joias, piece_type_invalido, titulo_invalido,
--   texto_vazio, texto_longo, imagem_invalida.
--
-- Teste: supabase/tests/guia_de_tamanhos.sql

create table public.size_guides (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  piece_type text not null check (piece_type in ('anel', 'brinco', 'colar', 'pulseira', 'conjunto', 'outro')),
  title      text not null check (btrim(title) <> ''),
  content    text not null check (btrim(content) <> '' and char_length(content) <= 4000),
  image_url  text null check (image_url ~ '^https?://\S+$'),
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint size_guides_tenant_piece_type_key unique (tenant_id, piece_type)
);

comment on table public.size_guides is
  'Guia de tamanhos por tipo de peça da empresa joias (CAT1.2). Escrita só por save_size_guide; leitura pela list_size_guides.';

alter table public.size_guides enable row level security;

revoke all on public.size_guides from public, anon, authenticated;
grant select (id, tenant_id, piece_type, title, content, image_url, active, created_at, updated_at)
  on public.size_guides to authenticated;
grant all on public.size_guides to service_role;

create policy "Membros e Wolf leem size_guides" on public.size_guides for select to authenticated
  using (public.is_tenant_member(tenant_id) or public.plataforma_age_em(tenant_id));


create function public.save_size_guide(p_tenant_id uuid, p_piece_type text, p_title text, p_content text, p_image_url text)
 returns public.size_guides
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_title   text := pg_catalog.btrim(coalesce(p_title, ''));
  v_content text := pg_catalog.btrim(coalesce(p_content, ''));
  v_image   text := nullif(pg_catalog.btrim(coalesce(p_image_url, '')), '');
  r public.size_guides;
begin
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[]) then
    raise exception 'forbidden: só owner ou admin da empresa' using errcode = '42501', hint = 'sem_permissao';
  end if;
  if not public.tenant_is_joias(p_tenant_id) then
    raise exception 'invalid_input: a empresa não é da edição joias' using errcode = '22023', hint = 'empresa_nao_joias';
  end if;
  if p_piece_type is null or p_piece_type not in ('anel', 'brinco', 'colar', 'pulseira', 'conjunto', 'outro') then
    raise exception 'invalid_input: tipo de peça inválido' using errcode = '22023', hint = 'piece_type_invalido';
  end if;
  if v_title = '' then
    raise exception 'invalid_input: informe o título' using errcode = '22023', hint = 'titulo_invalido';
  end if;
  if v_content = '' then
    raise exception 'invalid_input: escreva o texto do guia' using errcode = '22023', hint = 'texto_vazio';
  end if;
  if pg_catalog.char_length(v_content) > 4000 then
    raise exception 'invalid_input: o guia pode ter até 4.000 caracteres' using errcode = '22023', hint = 'texto_longo';
  end if;
  if v_image is not null and v_image !~ '^https?://\S+$' then
    raise exception 'invalid_input: o link da imagem tem de começar com http:// ou https://' using errcode = '22023', hint = 'imagem_invalida';
  end if;

  insert into public.size_guides as g (tenant_id, piece_type, title, content, image_url)
  values (p_tenant_id, p_piece_type, v_title, v_content, v_image)
  on conflict (tenant_id, piece_type) do update
     set title = excluded.title,
         content = excluded.content,
         image_url = excluded.image_url,
         updated_at = pg_catalog.now()
  returning g.* into r;
  return r;
end;
$function$;


create function public.list_size_guides(p_tenant_id uuid)
 returns table (piece_type text, title text, content text, image_url text, active boolean, updated_at timestamptz)
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
begin
  if not (public.is_tenant_member(p_tenant_id) or public.plataforma_age_em(p_tenant_id)) then
    raise exception 'forbidden: só membro da empresa' using errcode = '42501', hint = 'sem_permissao';
  end if;
  if not public.tenant_is_joias(p_tenant_id) then
    raise exception 'invalid_input: a empresa não é da edição joias' using errcode = '22023', hint = 'empresa_nao_joias';
  end if;

  return query
    select g.piece_type, g.title, g.content, g.image_url, g.active, g.updated_at
      from public.size_guides g
     where g.tenant_id = p_tenant_id
     order by pg_catalog.array_position(array['anel', 'brinco', 'colar', 'pulseira', 'conjunto', 'outro'], g.piece_type);
end;
$function$;


revoke all on function public.save_size_guide(uuid, text, text, text, text) from public, anon;
revoke all on function public.list_size_guides(uuid) from public, anon;
grant execute on function public.save_size_guide(uuid, text, text, text, text) to authenticated, service_role;
grant execute on function public.list_size_guides(uuid) to authenticated, service_role;
