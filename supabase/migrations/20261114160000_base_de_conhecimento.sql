-- BASE DE CONHECIMENTO (tech lead, 14/11; contrato docs/05-BACKEND.md §2.9, §3, §4.8;
-- desenho docs/provas/BASE-CONHECIMENTO-DESENHO.md).
--
-- O cliente sobe o material dele (texto, PDF, link); a `knowledge-ingest` extrai o
-- texto, corta em pedacos e grava por `gravar_material_conhecimento` com o JWT de
-- quem subiu. A IA busca por `search_knowledge` (tool `buscar_conhecimento`).
-- Busca TEXTUAL em portugues, sem acento (F-07 do PRD: sem embeddings, sem vector).
-- O arquivo original nao e guardado.

-- ---------------------------------------------------------------------------
-- Configuracao de busca: portugues sem acento ("garantia" acha "GARANTÍA").
-- ---------------------------------------------------------------------------
create text search configuration public.pt_sem_acento (copy = pg_catalog.portuguese);
alter text search configuration public.pt_sem_acento
  alter mapping for hword, hword_part, word with extensions.unaccent, pg_catalog.portuguese_stem;

-- ---------------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------------
create table public.knowledge_materials (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  tipo text not null check (tipo in ('texto', 'pdf', 'link')),
  titulo text not null check (char_length(btrim(titulo)) between 1 and 120),
  caracteres int not null check (caracteres between 1 and 200000),
  pedacos int not null check (pedacos between 1 and 400),
  paginas int null check (paginas is null or paginas between 1 and 30),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (id, tenant_id)
);
create index knowledge_materials_tenant_idx on public.knowledge_materials (tenant_id, created_at desc);

create table public.knowledge_chunks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  material_id uuid not null,
  ordem int not null check (ordem >= 0),
  conteudo text not null check (char_length(conteudo) between 1 and 1500),
  busca tsvector generated always as (to_tsvector('public.pt_sem_acento'::regconfig, conteudo)) stored,
  -- FK composta: o pedaco nunca fica preso a material de outra empresa.
  foreign key (material_id, tenant_id) references public.knowledge_materials (id, tenant_id) on delete cascade
);
create index knowledge_chunks_busca_idx on public.knowledge_chunks using gin (busca);
create index knowledge_chunks_tenant_idx on public.knowledge_chunks (tenant_id, material_id, ordem);

-- ---------------------------------------------------------------------------
-- RLS e grants. Material: owner/admin leem e apagam (pedacos em cascata).
-- Pedacos: ninguem pela API (o texto so sai pela search_knowledge, service_role).
-- Inserir: so pela RPC abaixo. `has_tenant_role` ja recusa empresa arquivada.
-- ---------------------------------------------------------------------------
alter table public.knowledge_materials enable row level security;
alter table public.knowledge_chunks enable row level security;

revoke all on public.knowledge_materials from public, anon, authenticated;
revoke all on public.knowledge_chunks from public, anon, authenticated;
grant select, delete on public.knowledge_materials to authenticated;
grant all on public.knowledge_materials, public.knowledge_chunks to service_role;

create policy knowledge_materials_select on public.knowledge_materials
  for select to authenticated
  using (public.has_tenant_role(tenant_id, array['owner', 'admin']::public.tenant_role[]));
create policy knowledge_materials_delete on public.knowledge_materials
  for delete to authenticated
  using (public.has_tenant_role(tenant_id, array['owner', 'admin']::public.tenant_role[]));

-- ---------------------------------------------------------------------------
-- gravar_material_conhecimento · DEFINER, com o JWT de quem subiu (sem
-- service_role na Edge). Material e pedacos juntos, tudo ou nada. Limites
-- conferidos DENTRO da transacao, com trava por empresa (dois envios ao mesmo
-- tempo nao passam juntos do teto). Erro por codigo no texto da excecao.
--
-- `caracteres` = texto extraido (o que a tela mostra e o teto de 200 mil e de
-- 1 milhao contam). Os pedacos se sobrepoem (~150 caracteres): a soma deles
-- pode passar de `caracteres` em ate 25% (+1.500); mais que isso e recusado,
-- para o teto da empresa nao ser contornado declarando `caracteres` baixo.
-- ---------------------------------------------------------------------------
create function public.gravar_material_conhecimento(p_tenant_id uuid, p_material jsonb, p_pedacos jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tipo text;
  v_titulo text;
  v_caracteres int;
  v_paginas int;
  v_qtd int;
  v_soma_pedacos bigint;
  v_materiais int;
  v_total bigint;
  v_id uuid;
begin
  if auth.uid() is null or p_tenant_id is null
     or not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::public.tenant_role[], auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_material is null or jsonb_typeof(p_material) <> 'object'
     or p_pedacos is null or jsonb_typeof(p_pedacos) <> 'array' then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  v_tipo := p_material->>'tipo';
  v_titulo := btrim(coalesce(p_material->>'titulo', ''));
  if v_tipo is null or v_tipo not in ('texto', 'pdf', 'link') or char_length(v_titulo) not between 1 and 120 then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p_material->'caracteres'), '') <> 'number' then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  v_caracteres := (p_material->>'caracteres')::numeric::int;
  if v_caracteres < 1 then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  if v_caracteres > 200000 then
    raise exception 'texto_grande' using errcode = '22023';
  end if;
  if jsonb_typeof(p_material->'paginas') = 'number' then
    v_paginas := (p_material->>'paginas')::numeric::int;
    if v_paginas not between 1 and 30 then
      raise exception 'invalid_input' using errcode = '22023';
    end if;
  end if;

  v_qtd := jsonb_array_length(p_pedacos);
  if v_qtd < 1 or v_qtd > 400 or exists (
       select 1 from jsonb_array_elements(p_pedacos) e
        where jsonb_typeof(e) <> 'string' or char_length(e #>> '{}') not between 1 and 1500) then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  select sum(char_length(e #>> '{}')) into v_soma_pedacos from jsonb_array_elements(p_pedacos) e;
  if v_soma_pedacos > v_caracteres * 1.25 + 1500 then
    raise exception 'invalid_input' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('knowledge_materials:' || p_tenant_id::text, 0));
  select count(*), coalesce(sum(caracteres), 0) into v_materiais, v_total
    from public.knowledge_materials where tenant_id = p_tenant_id;
  if v_materiais >= 20 or v_total + v_caracteres > 1000000 then
    raise exception 'limite_da_empresa' using errcode = 'P0001';
  end if;

  insert into public.knowledge_materials (tenant_id, tipo, titulo, caracteres, pedacos, paginas, created_by)
  values (p_tenant_id, v_tipo, v_titulo, v_caracteres, v_qtd, v_paginas, auth.uid())
  returning id into v_id;

  insert into public.knowledge_chunks (tenant_id, material_id, ordem, conteudo)
  select p_tenant_id, v_id, (t.o - 1)::int, t.e #>> '{}'
    from jsonb_array_elements(p_pedacos) with ordinality as t(e, o);

  return v_id;
end;
$$;

revoke all on function public.gravar_material_conhecimento(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.gravar_material_conhecimento(uuid, jsonb, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- search_knowledge · INVOKER, so service_role (a IA). Com service_role a RLS
-- nao vale: `tenant_id = p_tenant_id` e o UNICO recorte entre empresas. As
-- palavras da consulta viram OR (plainto da AND; trocado por |), o cast direto
-- para tsquery mantem os lexemas ja normalizados. Consulta so com palavra vazia
-- ou stopword: nada.
-- ---------------------------------------------------------------------------
create function public.search_knowledge(p_tenant_id uuid, p_query text, p_limit int default 4)
returns table (material_id uuid, titulo text, conteudo text, rank real)
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with q as (
    select nullif(replace(plainto_tsquery('public.pt_sem_acento'::regconfig, left(coalesce(p_query, ''), 200))::text,
                          ' & ', ' | '), '')::tsquery as consulta
  )
  select c.material_id, m.titulo, c.conteudo, ts_rank_cd(c.busca, q.consulta) as rank
    from q
    join public.knowledge_chunks c on c.tenant_id = p_tenant_id and c.busca @@ q.consulta
    join public.knowledge_materials m on m.id = c.material_id and m.tenant_id = p_tenant_id
   where p_tenant_id is not null and q.consulta is not null
   order by 4 desc, c.material_id, c.ordem
   limit greatest(1, least(coalesce(p_limit, 4), 8));
$$;

revoke all on function public.search_knowledge(uuid, text, int) from public, anon, authenticated;
grant execute on function public.search_knowledge(uuid, text, int) to service_role;
