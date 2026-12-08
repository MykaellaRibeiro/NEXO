-- §8 88 · `tracking-redirect` sem limite de taxa (OK do tech lead em 10/11).
-- Clique ÚNICO por link + `ip_hash` + navegador em 10 min, e teto de 300 cliques
-- GRAVADOS por minuto por link. A resposta ao lead não muda (sempre o mesmo 302): o
-- limite é só no registro; o clique não contado vira uma linha de log na função.
-- Sem tabela nova: o contador é a própria `tracking_link_clicks`.

-- 1. ADITIVA: hash curto do navegador (16 hex = sha256 do user-agent com o MESMO sal e
--    o MESMO dia do `ip_hash`, feito na função). O user-agent cru deixa de ser gravado
--    (a coluna `user_agent` fica, para as linhas antigas, e não recebe mais nada).
alter table public.tracking_link_clicks add column if not exists ua_hash text null;
comment on column public.tracking_link_clicks.ua_hash is
  '§8 88: sha256(user-agent | TRACKING_IP_SALT | dia) em 16 hex. O user-agent cru não é gravado.';

-- 2. Índice do "clique igual nos últimos 10 min". O do teto já existe
--    (`idx_tracking_link_clicks_link`: tracking_link_id, clicked_at).
create index if not exists idx_tracking_link_clicks_unico
  on public.tracking_link_clicks (tracking_link_id, ip_hash, ua_hash, clicked_at);

-- 3. Quem grava o clique. SECURITY DEFINER (bypassa RLS) e SÓ para service_role (a
--    `tracking-redirect`). O `tenant_id` vem da LINHA DO LINK (regra da D33), nunca do
--    pedido. A trava por (link, ip_hash, ua_hash) serializa o mesmo clique chegando ao
--    mesmo tempo: o segundo espera o primeiro e encontra a linha dele.
--    Devolve 'gravado' | 'repetido' (igual em 10 min) | 'teto' (300/min no link) |
--    'link_inexistente'. O teto é contado por chave travada, então com chaves diferentes
--    ao mesmo tempo pode passar de 300 por poucas linhas (limite de proteção, não de cobrança).
create or replace function public.registrar_clique_link(p_link_id uuid, p_ip_hash text, p_ua_hash text, p_referer text)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_tenant uuid;
begin
  select l.tenant_id into v_tenant from public.tracking_links l where l.id = p_link_id;
  if not found then
    return 'link_inexistente';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_link_id::text || coalesce(p_ip_hash, '') || coalesce(p_ua_hash, '')));

  if exists (select 1 from public.tracking_link_clicks k
              where k.tenant_id = v_tenant and k.tracking_link_id = p_link_id
                and k.ip_hash is not distinct from p_ip_hash
                and k.ua_hash is not distinct from p_ua_hash
                and k.clicked_at > now() - interval '10 minutes') then
    return 'repetido';
  end if;

  if (select count(*) from public.tracking_link_clicks k
       where k.tenant_id = v_tenant and k.tracking_link_id = p_link_id
         and k.clicked_at > now() - interval '1 minute') >= 300 then
    return 'teto';
  end if;

  insert into public.tracking_link_clicks (tenant_id, tracking_link_id, ip_hash, ua_hash, referer)
  values (v_tenant, p_link_id, p_ip_hash, p_ua_hash, left(p_referer, 300));
  return 'gravado';
end;
$function$;

revoke all on function public.registrar_clique_link(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.registrar_clique_link(uuid, text, text, text) to service_role;
