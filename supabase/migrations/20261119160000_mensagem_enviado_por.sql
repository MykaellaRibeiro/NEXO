-- e71: quem mandou a última mensagem (lista do Atendimento, pedido da Cliente E, 19/11).
--
-- Até aqui nenhuma mensagem registrava quem da equipe enviou: o envio pela tela grava
-- user_id = o dono herdado da conversa (api.ts sendMessage), e 100% das mensagens da
-- equipe e da IA nos últimos 7 dias (19/11) tinham o criador da empresa em user_id.
--
-- Este gatilho grava metadata.enviado_por = auth.uid() em TODA mensagem `human` inserida
-- com sessão de usuário (a tela, qualquer caminho). Com sessão o valor é sempre o de quem
-- está logado — a tela não consegue gravar outro nome. Sem sessão (service_role: webhooks,
-- celular da loja, Edges) não mexe: se o servidor já mandou enviado_por, fica o dele.
-- Mensagem da IA (`nina`) e do cliente (`user`) não ganham o campo.
-- Mensagens antigas não ganham nada: a tela mostra "Equipe: " para elas e para o celular.
--
-- Teste: supabase/tests/mensagem_enviado_por.sql

create or replace function public.gravar_enviado_por()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_quem uuid := auth.uid();
begin
  if new.from_type = 'human' and v_quem is not null then
    new.metadata := coalesce(new.metadata, '{}'::jsonb) || jsonb_build_object('enviado_por', v_quem::text);
  end if;
  return new;
end;
$$;

comment on function public.gravar_enviado_por() is
  'e71: BEFORE INSERT em messages — mensagem human com sessão de usuário ganha metadata.enviado_por = auth.uid(); sem sessão (service_role) não mexe.';

drop trigger if exists trg_messages_enviado_por on public.messages;
create trigger trg_messages_enviado_por
  before insert on public.messages
  for each row execute function public.gravar_enviado_por();
