-- ============================================================================
-- D17 (backend do Passo 1 do onboarding) · item 2 do pedido · PLANO §8 item 18
-- nina_settings.whatsapp_number + um numero conectado em UM tenant so
-- ============================================================================
-- ADITIVA: coluna nullable nova e indice parcial; nada apagado nem renomeado.
-- A coluna nasce vazia em todas as linhas, entao o indice nao tem conflito.
--
-- Quem grava: so a `whatsapp-connect` (service_role), junto com
-- `whatsapp_connection_status = 'connected'`, a partir do `ownerJid` da
-- Evolution (E.164 sem `+`). Nas outras transicoes o numero fica (e o ultimo
-- conectado); a unicidade so vale com status `connected`.
--
-- O BANCO e quem garante (05-BACKEND §nina_settings: "`whatsapp_number` unico
-- entre tenants com status `connected`"), nao uma consulta antes de gravar:
-- duas conexoes simultaneas do mesmo numero em tenants diferentes nao passam as
-- duas. A Edge recebe o 23505, faz logout da instancia deste tenant e devolve
-- 409 `number_in_use`.
-- ============================================================================

alter table public.nina_settings
  add column whatsapp_number text;

comment on column public.nina_settings.whatsapp_number is
  'Numero conectado (E.164 sem +), gravado pela whatsapp-connect quando o status vira connected. Unico entre linhas com whatsapp_connection_status = connected (nina_settings_whatsapp_number_conectado_key).';

create unique index nina_settings_whatsapp_number_conectado_key
  on public.nina_settings (whatsapp_number)
  where whatsapp_connection_status = 'connected' and whatsapp_number is not null;
