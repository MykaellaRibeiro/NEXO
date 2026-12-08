-- §8 88 · correção do Codex (rodada 3, 10/11): o teto de 300 cliques/min por link não era
-- serializado. A trava da 20261110050000 (:40) era por link + ip_hash + ua_hash, então duas
-- chaves DIFERENTES no mesmo link contavam o teto ao mesmo tempo e as duas gravavam
-- (301 ou mais). Agora:
--   1. trava por LINK (`pg_advisory_xact_lock`) antes da contagem do teto e da inserção:
--      todo clique do mesmo link passa em fila, e o teto não passa de 300;
--   2. a trava do clique único (link + ip_hash + ua_hash) continua, sempre DEPOIS da do
--      link (a mesma ordem para todos, sem deadlock).
-- Mesma assinatura, mesmo retorno ('gravado' | 'repetido' | 'teto' | 'link_inexistente'),
-- mesmo DEFINER e search_path, mesmos grants (execute só para service_role).
-- O namespace 'clique_link:' separa a chave da trava do link da chave da trava do clique.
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

  -- 1. o LINK: serializa o teto (contagem + inserção) entre chaves diferentes.
  perform pg_advisory_xact_lock(hashtext('clique_link:' || p_link_id::text));
  -- 2. o CLIQUE ÚNICO (link + ip_hash + ua_hash), como na 20261110050000.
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
