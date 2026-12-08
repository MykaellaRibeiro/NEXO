-- e70: "Marcar como não lida" no Atendimento (pedido da Cliente E, 19/11).
--
-- A não lida de hoje continua vindo das mensagens (from_type 'user' com status <> 'read',
-- api.ts consultaDaListaDeConversas) — NÃO mexe. Esta marca é À PARTE: a conversa aparece
-- como não lida mesmo sem mensagem nova, para a empresa toda (todos veem), e abrir a
-- conversa limpa. Nada vai ao WhatsApp; o status das mensagens não muda.
--
-- Escrita SÓ pela RPC (sem UPDATE direto pela tela). SECURITY DEFINER: a checagem de quem
-- pode é a mesma da RLS de `conversations` — owner/admin de qualquer conversa da empresa,
-- agent só das que vê (agent_sees_contact); viewer só lê (não marca). Conversa inexistente
-- ou de outra empresa: o mesmo 42501, para não revelar se o id existe.
-- O UPDATE só toca a coluna nova (e o updated_at do gatilho): mark_conversation_handoff
-- só age quando o status muda; o aviso de atribuição só quando assigned_user_id muda.
--
-- Teste: supabase/tests/marcar_conversa_nao_lida.sql

alter table public.conversations add column if not exists marcada_nao_lida_em timestamptz null;

comment on column public.conversations.marcada_nao_lida_em is
  'e70: conversa marcada como não lida pela equipe (vale para a empresa toda); null = sem marca. Escrita só por marcar_conversa_nao_lida.';

create or replace function public.marcar_conversa_nao_lida(p_conversation_id uuid, p_marcar boolean)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant uuid;
  v_contact uuid;
  v_valor timestamptz;
begin
  if p_conversation_id is null or p_marcar is null then
    raise exception 'invalid_input: informe a conversa e se marca ou desmarca' using errcode = '22023';
  end if;

  select c.tenant_id, c.contact_id into v_tenant, v_contact
    from public.conversations c
   where c.id = p_conversation_id;

  if v_tenant is null
     or not (
       public.has_tenant_role(v_tenant, array['owner', 'admin']::tenant_role[])
       or (public.has_tenant_role(v_tenant, array['agent']::tenant_role[]) and public.agent_sees_contact(v_tenant, v_contact))
     ) then
    raise exception 'forbidden: voce nao pode marcar esta conversa' using errcode = '42501';
  end if;

  v_valor := case when p_marcar then now() else null end;

  update public.conversations
     set marcada_nao_lida_em = v_valor
   where id = p_conversation_id
     and tenant_id = v_tenant;

  return v_valor;
end;
$$;

revoke all on function public.marcar_conversa_nao_lida(uuid, boolean) from public, anon;
grant execute on function public.marcar_conversa_nao_lida(uuid, boolean) to authenticated;

comment on function public.marcar_conversa_nao_lida(uuid, boolean) is
  'e70: marca (now()) ou desmarca (null) conversations.marcada_nao_lida_em. Owner/admin da empresa da conversa ou agent que a vê; senão 42501. Nada vai ao WhatsApp.';
