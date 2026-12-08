-- e93 (24/11/2026): gasto REAL de IA por empresa e por function.
--
-- Uma linha por resposta de modelo (Anthropic) ou por audio transcrito (xAI, Grok STT),
-- gravada pelo helper unico `supabase/functions/_shared/uso-ia.ts` com o custo calculado
-- pela tabela de precos versionada `_shared/precos-ia.ts`. Substitui a estimativa da aba
-- "Gasto IA por cliente" da planilha.
--
-- Sem texto de cliente: nem prompt, nem resposta, nem id de conversa. So numeros.
-- `custo_usd` null = modelo sem preco conferido (ou cache sem a divisao 5 min / 1 h,
-- ou audio sem duracao): o helper nunca chuta.
--
-- Leitura: SO a equipe Wolf (platform_admins). Escrita: SO service_role (nenhuma policy
-- de escrita; authenticated e anon sem INSERT/UPDATE/DELETE).

create table if not exists public.ai_usage (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references public.tenants(id) on delete cascade,
  funcao               text not null,
  fornecedor           text not null check (fornecedor in ('anthropic', 'xai')),
  modelo               text not null,
  tokens_entrada       integer check (tokens_entrada >= 0),
  tokens_saida         integer check (tokens_saida >= 0),
  tokens_cache_escrita integer check (tokens_cache_escrita >= 0),
  tokens_cache_leitura integer check (tokens_cache_leitura >= 0),
  segundos_audio       numeric(10,2) check (segundos_audio >= 0),
  custo_usd            numeric(12,6) check (custo_usd >= 0),
  created_at           timestamptz not null default now()
);

create index if not exists ai_usage_tenant_created_idx on public.ai_usage (tenant_id, created_at desc);

alter table public.ai_usage enable row level security;
revoke all on table public.ai_usage from public, anon, authenticated;
grant select on table public.ai_usage to authenticated;
grant all on table public.ai_usage to service_role;

drop policy if exists ai_usage_so_wolf_le on public.ai_usage;
create policy ai_usage_so_wolf_le on public.ai_usage
  for select to authenticated
  using (public.is_platform_admin());
