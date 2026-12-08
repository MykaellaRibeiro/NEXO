set lock_timeout = '3s';

-- e25 (ajuste da revisao do PR #17, 25/11): contato APAGADO (deleted_at) nao recebe nome_agenda.
-- A delete_contact so marca deleted_at e o telefone fica no banco; sem este filtro o nome da agenda
-- seria gravado num contato que a empresa ja apagou. So muda os dois UPDATE da funcao (create or
-- replace; mesmos grants, mesma assinatura, mesmo search_path).
-- Teste: supabase/tests/nome_da_agenda.sql (caso 7)

create or replace function public.gravar_nomes_da_agenda(p_tenant_id uuid, p_itens jsonb)
 returns integer
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
declare
  n integer;
  n_lid integer;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '22023';
  end if;
  if p_itens is null or jsonb_typeof(p_itens) <> 'array' then
    raise exception 'invalid_input: p_itens tem de ser uma lista' using errcode = '22023';
  end if;
  if jsonb_array_length(p_itens) > 1000 then
    raise exception 'invalid_input: no maximo 1000 itens por chamada' using errcode = '22023';
  end if;

  with itens as (
    select regexp_replace(coalesce(i.telefone, ''), '\D', '', 'g') as dig,
           left(btrim(i.nome), 200) as nome,
           ord
      from rows from (jsonb_to_recordset(p_itens) as (telefone text, lid text, nome text)) with ordinality as i(telefone, lid, nome, ord)
     where nullif(btrim(i.nome), '') is not null
  ),
  locais as (
    -- número local (DDD + assinante), sem o 55 do Brasil
    select case when dig like '55%' and length(dig) in (12, 13) then substr(dig, 3) else dig end as loc, nome, ord
      from itens
     where length(dig) between 10 and 13
  ),
  formas as (
    select l.loc as f, l.nome, l.ord from locais l where length(l.loc) in (10, 11)
    union
    -- celular com o 9 → sem o 9
    select substr(l.loc, 1, 2) || substr(l.loc, 4), l.nome, l.ord from locais l
     where length(l.loc) = 11 and substr(l.loc, 3, 1) = '9'
    union
    -- celular antigo sem o 9 (começa em 6-9) → com o 9
    select substr(l.loc, 1, 2) || '9' || substr(l.loc, 3), l.nome, l.ord from locais l
     where length(l.loc) = 10 and substr(l.loc, 3, 1) in ('6', '7', '8', '9')
  ),
  telefones as (
    -- cada forma com e sem 55; o mesmo telefone em dois itens fica com o ÚLTIMO da lista
    select distinct on (t.fone) t.fone, t.nome
      from (select f as fone, nome, ord from formas
            union all
            select '55' || f, nome, ord from formas) t
     order by t.fone, t.ord desc
  )
  update public.contacts c
     set nome_agenda = t.nome,
         nome_agenda_em = now()
    from telefones t
   where c.tenant_id = p_tenant_id
     and c.deleted_at is null
     and c.phone_number = t.fone
     and c.nome_agenda is distinct from t.nome;
  get diagnostics n = row_count;

  -- Itens @lid sem número: casa por whatsapp_lid (forma canônica dígitos@lid), mesmo tenant.
  with lids as (
    select distinct on (l.lid) l.lid, l.nome
      from (select lower(btrim(i.lid)) as lid, left(btrim(i.nome), 200) as nome, ord
              from rows from (jsonb_to_recordset(p_itens) as (lid text, nome text)) with ordinality as i(lid, nome, ord)
             where nullif(btrim(i.nome), '') is not null) l
     where l.lid ~ '^\d+@lid$'
     order by l.lid, l.ord desc
  )
  update public.contacts c
     set nome_agenda = l.nome,
         nome_agenda_em = now()
    from lids l
   where c.tenant_id = p_tenant_id
     and c.deleted_at is null
     and c.whatsapp_lid = l.lid
     and c.nome_agenda is distinct from l.nome;
  get diagnostics n_lid = row_count;
  return n + n_lid;
end;
$function$;

revoke all on function public.gravar_nomes_da_agenda(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.gravar_nomes_da_agenda(uuid, jsonb) to service_role;
