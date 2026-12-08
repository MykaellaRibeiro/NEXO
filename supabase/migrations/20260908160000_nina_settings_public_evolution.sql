-- ============================================================================
-- nina_settings_public ganha base_url e instance_name do Evolution
-- ============================================================================
-- O BUG QUE ISTO CONSERTA: as quatro colunas de Evolution (20260908120100,
-- 20260908130000, 20260908150000) nasceram fora desta view. A view enumera
-- coluna por coluna, entao coluna nova NAO entra sozinha — e e ela que o front
-- le. Resultado: o usuario salva base URL e nome da instancia, da F5, e ve campo
-- vazio, porque a leitura volta sem as colunas. Salvo no banco, invisivel na
-- tela.
--
-- AS DUAS ENTRAM NO FIM, depois de `grouping_delay_seconds`: `CREATE OR REPLACE
-- VIEW` so aceita ACRESCENTAR no fim — nunca reordenar, renomear ou retipar o
-- que ja existe. As 36 colunas anteriores estao na ORDEM EXATA em que a view
-- vive hoje (lida de `information_schema.columns` por `ordinal_position` em
-- 08/09/2026, nao transcrita de memoria). O corpo vem repetido inteiro porque
-- `CREATE OR REPLACE` exige a query completa. Mesma mecanica de
-- 20260821140000:79-82, que foi quem acrescentou `grouping_delay_seconds`.
--
-- `evolution_api_key` E `evolution_webhook_secret` NAO ENTRAM, e isto e o ponto
-- da view: as duas sao credencial. O criterio e o mesmo que ja deixou
-- `zapi_instance_id` e `zapi_webhook_url` DENTRO e `zapi_token` FORA —
-- identificador entra, segredo nao. A tela grava esses dois e nunca le o valor.
--
-- LEMBRETE QUE A VIEW NAO RESOLVE: ela e a select-list recomendada, nao uma
-- barreira. `authenticated` tem SELECT nas colunas da TABELA BASE e RLS filtra
-- LINHA e nao COLUNA (medido em 08/09/2026), entao quem pedir `evolution_api_key`
-- direto de `nina_settings` recebe o valor. O REVOKE por coluna segue pendente no
-- item do wizard.
--
-- SEM DROP: medido em 08/09/2026 em view temporaria — depois de um
-- `CREATE OR REPLACE` sem repetir a clausula, `reloptions` continuou
-- `security_invoker=true` e o SELECT de `authenticated` continuou valendo. Ou
-- seja, nada aqui precisa de DROP + CREATE.

CREATE OR REPLACE VIEW public.nina_settings_public AS
SELECT
    id,
    tenant_id,
    user_id,
    is_active,
    auto_response_enabled,
    adaptive_response_enabled,
    message_breaking_enabled,
    response_delay_min,
    response_delay_max,
    timezone,
    business_hours_start,
    business_hours_end,
    business_days,
    async_booking_enabled,
    route_all_to_receiver_enabled,
    company_name,
    sdr_name,
    ai_model_mode,
    audio_response_enabled,
    ai_scheduling_enabled,
    whatsapp_provider,
    whatsapp_phone_number_id,
    whatsapp_business_account_id,
    zapi_instance_id,
    zapi_webhook_url,
    elevenlabs_voice_id,
    elevenlabs_model,
    elevenlabs_stability,
    elevenlabs_similarity_boost,
    elevenlabs_style,
    elevenlabs_speaker_boost,
    elevenlabs_speed,
    elevenlabs_use_platform_account,
    created_at,
    updated_at,
    grouping_delay_seconds,
    -- As duas novas, no fim. Nao mova nada acima desta linha.
    evolution_base_url,
    evolution_instance_name
FROM public.nina_settings
WHERE public.is_tenant_member(tenant_id);

-- Repetidos seguindo 20260821140000:102-107, e nao por engano: `CREATE OR
-- REPLACE` preserva os dois (medido), mas quem um dia precisar de DROP/CREATE
-- para reordenar ou retipar coluna vai copiar o bloco desta migration — e sem
-- estas duas linhas a view fica silenciosa para o `authenticated` e passa a
-- rodar com privilegio de dono. Sao idempotentes.
GRANT SELECT ON public.nina_settings_public TO authenticated;
ALTER VIEW public.nina_settings_public SET (security_invoker = true);
