-- e75: etiqueta "Ganho" / "Perdido: <motivo>" e as pastas Em aberto / Ganhos / Perdidos no
-- Atendimento (22/11).
--
-- A lista precisa do estado do negócio MAIS RECENTE de cada contato. Pela RLS de deals o agent
-- só vê o negócio sem dono ou dele: se o mais recente é de outro membro, a leitura direta daria
-- o estado de um negócio antigo (etiqueta errada). Esta RPC devolve SÓ 3 campos por contato:
--   contact_id, estado ('aberto' | 'ganho' | 'perdido' | null = contato sem negócio),
--   motivo (deal_lost_reasons.label, só quando perdido).
-- Nada de valor, dono, título ou etapa.
--
-- Regras:
--   - negócio mais recente = deals.created_at desc, desempate por id desc, do mesmo tenant;
--   - ganho = won_at preenchido; perdido = lost_at preenchido (e won_at vazio); senão aberto;
--   - só contato da empresa pedida: id de outra empresa (ou inexistente) é ignorado;
--   - no máximo 500 ids (22023); lista nula ou vazia = nada.
-- Acesso: plataforma_age_em(empresa) ou membro (owner/admin/agent/viewer); senão 42501.
-- Plataforma, owner, admin e viewer recebem todos os contatos pedidos; o agent só os que
-- agent_sees_contact libera — o MESMO filtro da RLS de conversations e contacts para o agent,
-- ou seja, só as conversas que ele já vê na lista. SECURITY DEFINER ignora a RLS: as três
-- tabelas filtram tenant_id explícito.
--
-- Teste: supabase/tests/estado_dos_negocios_dos_contatos.sql

create or replace function public.estado_dos_negocios_dos_contatos(p_tenant_id uuid, p_contact_ids uuid[])
 returns table (contact_id uuid, estado text, motivo text)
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
  if coalesce(cardinality(p_contact_ids), 0) > 500 then
    raise exception 'invalid_input: no maximo 500 contatos por chamada' using errcode = '22023';
  end if;
  if coalesce(cardinality(p_contact_ids), 0) = 0 then
    return;
  end if;
  v_ve_tudo := public.plataforma_age_em(p_tenant_id)
            or public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'viewer']::tenant_role[]);

  return query
  select c.id,
         case
           when d.id is null then null::text
           when d.won_at is not null then 'ganho'
           when d.lost_at is not null then 'perdido'
           else 'aberto'
         end,
         case
           when d.won_at is null and d.lost_at is not null then nullif(btrim(r.label), '')
           else null::text
         end
    from public.contacts c
    left join lateral (
      select x.id, x.won_at, x.lost_at, x.lost_reason_id
        from public.deals x
       where x.tenant_id = p_tenant_id
         and x.contact_id = c.id
       order by x.created_at desc, x.id desc
       limit 1
    ) d on true
    left join public.deal_lost_reasons r
      on r.tenant_id = p_tenant_id
     and r.id = d.lost_reason_id
   where c.tenant_id = p_tenant_id
     and c.id = any(p_contact_ids)
     and (v_ve_tudo or public.agent_sees_contact(p_tenant_id, c.id));
end;
$function$;

revoke all on function public.estado_dos_negocios_dos_contatos(uuid, uuid[]) from public, anon;
grant execute on function public.estado_dos_negocios_dos_contatos(uuid, uuid[]) to authenticated;
