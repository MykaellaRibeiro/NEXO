-- e60: de qual anúncio veio o lead, também para o agent (18/11).
--
-- A RLS de meta_ads só libera owner, admin e viewer (a tabela é da área de anúncios). O agent
-- precisa ver o nome do anúncio no negócio dele. Esta RPC devolve SÓ 4 campos por negócio:
--   deal_id, ad_platform (deals), nome_anuncio (meta_ads.name), nome_campanha (deals.ad_campaign_name).
-- Nada mais de meta_ads (nem status, nem miniatura, nem conta); gasto, impressão e clique não são
-- lidos.
--
-- Regras (as mesmas da leitura do front, api.ts fetchAnunciosDosNegocios):
--   - só negócio da empresa com ad_id; negócio sem ad_id não volta;
--   - nome pelo par (tenant_id, ad_id): o da sincronização MAIS RECENTE que não esteja vazio
--     (o mesmo ad_id pode estar em mais de uma conta de anúncio);
--   - no máximo 100 ids (22023); lista nula ou vazia = nada.
-- Acesso: plataforma_age_em(empresa) ou membro (owner/admin/agent/viewer); senão 42501. Plataforma,
-- owner, admin e viewer recebem todos os pedidos; o agent só os que agent_sees_deal libera
-- (sem dono ou dele). SECURITY DEFINER ignora a RLS: as duas tabelas filtram tenant_id explícito.
--
-- Teste: supabase/tests/anuncios_dos_negocios.sql

create or replace function public.anuncios_dos_negocios(p_tenant_id uuid, p_deal_ids uuid[])
 returns table (deal_id uuid, ad_platform text, nome_anuncio text, nome_campanha text)
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_ve_tudo boolean;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not (public.plataforma_age_em(p_tenant_id)
          or public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[])) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  if coalesce(cardinality(p_deal_ids), 0) > 100 then
    raise exception 'invalid_input: no maximo 100 negocios por chamada' using errcode = '22023';
  end if;
  if coalesce(cardinality(p_deal_ids), 0) = 0 then
    return;
  end if;
  v_ve_tudo := public.plataforma_age_em(p_tenant_id)
            or public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'viewer']::tenant_role[]);

  return query
  select d.id,
         d.ad_platform,
         (select nullif(btrim(a.name), '')
            from public.meta_ads a
           where a.tenant_id = p_tenant_id
             and a.ad_id = d.ad_id
             and nullif(btrim(a.name), '') is not null
           order by a.synced_at desc, a.id
           limit 1),
         nullif(btrim(d.ad_campaign_name), '')
    from public.deals d
   where d.tenant_id = p_tenant_id
     and d.id = any(p_deal_ids)
     and d.ad_id is not null
     and (v_ve_tudo or public.agent_sees_deal(p_tenant_id, d.owner_id));
end;
$function$;

revoke all on function public.anuncios_dos_negocios(uuid, uuid[]) from public, anon;
grant execute on function public.anuncios_dos_negocios(uuid, uuid[]) to authenticated;
