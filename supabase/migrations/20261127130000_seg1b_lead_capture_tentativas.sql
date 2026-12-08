-- SEG-1b · `lead-capture` sem limite de tentativas (OK do tech lead em 27/11).
-- Até 10 tentativas por `ip_hash` e 3 por hash do telefone em 10 min; acima disso a
-- função responde 429 `{error:'too_many_requests'}` sem ler o código nem gravar lead.
-- Mesmo padrão da §8 88 (20261110050000): o IP e o telefone NUNCA são gravados, só
-- sha256(valor | TRACKING_IP_SALT | dia), feito na função.
-- ADITIVA: tabela e função novas, nada existente muda.

-- 1. Tentativas. SEM `tenant_id` de propósito: a tentativa é contada ANTES de o código
--    ser lido (é isso que freia quem tenta adivinhar código), então ainda não há empresa.
--    Não é dado de negócio de nenhum cliente: RLS ligada e nenhuma policy (só
--    service_role, pela função abaixo). Linhas com mais de 1 dia são apagadas pela RPC.
create table if not exists public.lead_capture_tentativas (
  id bigint generated always as identity primary key,
  ip_hash text null,
  telefone_hash text null,
  created_at timestamptz not null default now()
);
comment on table public.lead_capture_tentativas is
  'SEG-1b: tentativas do lead-capture para o limite por IP/telefone. Só hashes (sha256 com TRACKING_IP_SALT e o dia), sem tenant (contada antes de ler o código). Só service_role; apagada após 1 dia pela registrar_tentativa_lead_capture.';

alter table public.lead_capture_tentativas enable row level security;
revoke all on table public.lead_capture_tentativas from public, anon, authenticated;

create index if not exists lead_capture_tentativas_ip_idx
  on public.lead_capture_tentativas (ip_hash, created_at) where ip_hash is not null;
create index if not exists lead_capture_tentativas_telefone_idx
  on public.lead_capture_tentativas (telefone_hash, created_at) where telefone_hash is not null;
create index if not exists lead_capture_tentativas_created_idx
  on public.lead_capture_tentativas (created_at);

-- 2. Quem conta. SECURITY DEFINER (bypassa RLS) e SÓ para service_role (a `lead-capture`).
--    Devolve 'ok' (tentativa gravada) | 'teto_ip' | 'teto_telefone' (recusada, não gravada).
--    A trava por (ip_hash, telefone_hash) serializa o mesmo par chegando junto; pares
--    diferentes ao mesmo tempo podem passar do teto por poucas linhas (limite de proteção).
create or replace function public.registrar_tentativa_lead_capture(p_ip_hash text, p_telefone_hash text)
 returns text
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
begin
  perform pg_advisory_xact_lock(hashtext('lead_capture|' || coalesce(p_ip_hash, '') || '|' || coalesce(p_telefone_hash, '')));

  if p_ip_hash is not null
     and (select count(*) from public.lead_capture_tentativas t
           where t.ip_hash = p_ip_hash and t.created_at > now() - interval '10 minutes') >= 10 then
    return 'teto_ip';
  end if;

  if p_telefone_hash is not null
     and (select count(*) from public.lead_capture_tentativas t
           where t.telefone_hash = p_telefone_hash and t.created_at > now() - interval '10 minutes') >= 3 then
    return 'teto_telefone';
  end if;

  insert into public.lead_capture_tentativas (ip_hash, telefone_hash) values (p_ip_hash, p_telefone_hash);
  delete from public.lead_capture_tentativas where created_at < now() - interval '1 day';
  return 'ok';
end;
$function$;

revoke all on function public.registrar_tentativa_lead_capture(text, text) from public, anon, authenticated;
grant execute on function public.registrar_tentativa_lead_capture(text, text) to service_role;
