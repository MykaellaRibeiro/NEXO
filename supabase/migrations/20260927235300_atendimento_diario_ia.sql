-- ============================================================================
-- Volume do Dashboard: contatos DISTINTOS que a IA atendeu por dia, no fuso do
-- tenant (espec §4.2). Substitui a leitura paginada de TODA mensagem `nina` que
-- `api.fetchChartData` fazia no navegador (em "Todo o período", a tabela inteira
-- do tenant ia para o browser para virar um COUNT DISTINCT).
--
-- SECURITY INVOKER, de propósito: a leitura de antes passava pela RLS de
-- messages/conversations com o papel de quem olha, e esta também passa — o
-- agent continua vendo o volume do que a RLS dele mostra. Nada de bypass novo.
-- `p_tenant_id` é SELETOR; o papel é conferido com erro 42501 legível, como em
-- funnel_stage_counts. O fuso vem de nina_settings_public (qualquer membro lê;
-- nina_settings só abre para owner/admin).
--
-- p_from/p_to: dias de calendário NO FUSO DO TENANT, pontas inclusivas; nulo =
-- sem corte daquele lado ("Todo o período" = os dois nulos). Devolve só os dias
-- com atendimento, em ordem; quem desenha a série completa os dias vazios.
-- ============================================================================
create or replace function public.atendimento_diario_ia(
  p_tenant_id uuid,
  p_from      date default null,
  p_to        date default null
)
returns json
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_tz text;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '42501';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'agent', 'viewer']::tenant_role[]) then
    raise exception 'papel_negado: voce nao e membro desta empresa' using errcode = '42501';
  end if;
  if p_from is not null and p_to is not null and p_from > p_to then
    raise exception 'atendimento_diario_ia: p_from nao pode ser depois de p_to' using errcode = '22023';
  end if;

  select ns.timezone into v_tz
    from public.nina_settings_public ns
   where ns.tenant_id = p_tenant_id;
  v_tz := coalesce(v_tz, 'America/Sao_Paulo');

  return coalesce((
    select json_agg(json_build_object('dia', d.dia, 'chats', d.chats) order by d.dia)
      from (
        select (m.sent_at at time zone v_tz)::date as dia,
               count(distinct c.contact_id)::int  as chats
          from public.messages m
          join public.conversations c
            on c.id = m.conversation_id
           and c.tenant_id = p_tenant_id
         where m.tenant_id = p_tenant_id
           and m.from_type = 'nina'
           and (p_from is null or (m.sent_at at time zone v_tz)::date >= p_from)
           and (p_to   is null or (m.sent_at at time zone v_tz)::date <= p_to)
         group by 1
      ) d
  ), '[]'::json);
end;
$$;

comment on function public.atendimento_diario_ia(uuid, date, date) is
  'Volume do Dashboard: [{dia, chats}] = contatos distintos com mensagem from_type=nina por dia, no fuso '
  'de nina_settings_public.timezone. p_from/p_to em dias do fuso, inclusivos; nulo = sem corte. SECURITY '
  'INVOKER (RLS de messages/conversations vale). 42501 tenant_obrigatorio/papel_negado; 22023 periodo invertido.';

revoke all on function public.atendimento_diario_ia(uuid, date, date) from public, anon;
grant execute on function public.atendimento_diario_ia(uuid, date, date) to authenticated, service_role;
