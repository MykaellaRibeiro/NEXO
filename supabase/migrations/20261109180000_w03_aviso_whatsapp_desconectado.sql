-- W03 · aviso de WhatsApp desconectado (PLANO §8 itens 52 e 62).
--
-- O `whatsapp_connection_status` passa a ter dois escritores que dizem a verdade
-- da conexão: a `whatsapp-connect` (tela) e o `evolution-webhook`
-- (`connection.update`). O AVISO não fica em nenhum dos dois: fica AQUI, num
-- trigger, para haver uma fonte só (decisão de 09/11/2026). Consequência aceita:
-- o "Desconectar" da tela também avisa os outros owners e admins.
--
-- Dispara só na PASSAGEM connected -> disconnected. Enquanto continuar caído
-- (disconnected -> disconnected, ou connecting -> disconnected nas tentativas de
-- reconexão) não dispara de novo: não repete. Volta a avisar depois de um
-- connected novo.
--
-- Vale para TODOS os tenants (aviso operacional, não comportamento da IA; a regra
-- 11 do PLANO não se aplica).

-- a) CHECK de notifications.kind — de 6 para 7 valores
alter table public.notifications
  drop constraint if exists notifications_kind_check;

alter table public.notifications
  add constraint notifications_kind_check
  check (kind in (
    'stage_moved',
    'conversation_assigned',
    'note_created',
    'task_created',
    'stage_created',
    'new_message',
    'whatsapp_disconnected'
  ));

-- b) quem recebe: owner e admin de `tenant_members` do tenant da linha. O tenant
-- vem de NEW (a linha de nina_settings que mudou), nunca de parâmetro.
create or replace function public.notificar_whatsapp_desconectado()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.notifications (tenant_id, recipient_user_id, kind, title, body, meta)
  select distinct
         new.tenant_id,
         tm.user_id,
         'whatsapp_disconnected',
         'WhatsApp desconectado',
         'As mensagens dos leads não estão chegando no Nexo. Abra Configurações → WhatsApp para reconectar.',
         jsonb_build_object('provider', new.whatsapp_provider)
    from public.tenant_members tm
   where tm.tenant_id = new.tenant_id
     and tm.user_id is not null
     and tm.role in ('owner', 'admin');
  return null;
end;
$$;

revoke all on function public.notificar_whatsapp_desconectado() from public, anon, authenticated;

comment on function public.notificar_whatsapp_desconectado() is
  'W03: trigger de nina_settings; avisa owner/admin do tenant quando whatsapp_connection_status '
  'passa de connected para disconnected. NAO conceder a authenticated.';

drop trigger if exists trg_nina_settings_whatsapp_desconectado on public.nina_settings;
create trigger trg_nina_settings_whatsapp_desconectado
  after update of whatsapp_connection_status on public.nina_settings
  for each row
  when (old.whatsapp_connection_status = 'connected' and new.whatsapp_connection_status = 'disconnected')
  execute function public.notificar_whatsapp_desconectado();
