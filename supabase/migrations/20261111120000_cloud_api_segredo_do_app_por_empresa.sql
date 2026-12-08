-- Virada pela API oficial (decisão do tech lead em 11/11): segredo do app Meta POR EMPRESA.
--
-- No Nexo antigo cada cliente tem o PRÓPRIO app Meta (meta_app_id / meta_app_secret por
-- workspace), e a Meta assina cada POST do webhook (X-Hub-Signature-256) com o segredo
-- DESSE app. O `whatsapp-webhook` só conhecia um segredo global (`META_APP_SECRET`, o app da
-- Wolf) e recusaria tudo dos apps dos clientes. Esta coluna guarda o segredo de cada empresa;
-- o webhook confere a assinatura com ele e só cai no global se a empresa não tiver o próprio.
--
-- SEGREDO: nenhum grant para `authenticated`/`anon` — só o `service_role` (webhook, script de
-- credenciais) lê e grava. `nina_settings` usa SELECT POR COLUNA desde a W06
-- (20261109233000:148-160), então coluna nova nasce sem SELECT para `authenticated`.
-- A tela vê só a presença, pela coluna gerada `tem_whatsapp_app_secret` (grant abaixo).
alter table public.nina_settings
  add column if not exists whatsapp_app_secret text,
  add column if not exists tem_whatsapp_app_secret boolean
    generated always as (coalesce(whatsapp_app_secret, '') <> '') stored;

comment on column public.nina_settings.whatsapp_app_secret is
  'Segredo do app Meta da empresa (Cloud API). Confere o X-Hub-Signature-256 no whatsapp-webhook. Só service_role.';
comment on column public.nina_settings.tem_whatsapp_app_secret is
  'Presença de whatsapp_app_secret, sem o valor. Legível pela tela.';

grant select (tem_whatsapp_app_secret) on public.nina_settings to authenticated;
