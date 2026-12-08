-- ============================================================================
-- nina_settings.evolution_base_url — onde mora o servidor Evolution do tenant
-- ============================================================================
-- Arquivo separado do `ALTER TYPE` (20260908120000) pelo motivo explicado la:
-- valor de enum adicionado numa transacao nao pode ser usado nela. Este arquivo
-- nao usa 'evolution' em expressao nenhuma, mas fica separado do mesmo jeito
-- para que a ordem da cadeia continue obvia no replay.
--
-- POR QUE E COLUNA, e nao constante no codigo: o `whatsapp_access_token` /
-- `zapi_instance_id` dos outros providers ja vivem aqui, por tenant. A Evolution
-- e auto-hospedada — cada cliente pode ter um servidor diferente —, entao a base
-- URL e configuracao do tenant, igual as credenciais que ficam ao lado. Cravar a
-- URL da Wolf no codigo transformaria o primeiro cliente com servidor proprio em
-- um workaround permanente, que e o historico que este projeto ja tem.
--
-- SEM DEFAULT e NULLABLE de proposito: nenhum tenant existente usa Evolution
-- hoje, e um default apontando para um servidor especifico seria credencial de
-- ambiente escondida no schema. Quem for exigir o valor e a validacao do
-- provider, quando ele existir — nao esta neste passo.
--
-- FORMATO ESPERADO: origem sem barra no fim, ex. 'https://evolution.exemplo.com'.
-- Nao ha CHECK aqui: a normalizacao pertence a quem monta a URL da chamada, e
-- inventar regra de formato antes de existir um leitor seria abstracao de um caso
-- so. Registrado no COMMENT abaixo para o proximo passo nao ter que adivinhar.
--
-- Nao toca a view `nina_settings_public`: a coluna nova NAO entra nela neste
-- passo. Nada le esta coluna ainda.

ALTER TABLE public.nina_settings
  ADD COLUMN IF NOT EXISTS evolution_base_url text;

COMMENT ON COLUMN public.nina_settings.evolution_base_url IS
  'Base URL do servidor Evolution API do tenant, sem barra no fim (ex. https://evolution.exemplo.com). Usada como prefixo dos endpoints da Evolution — o envio de texto medido em 08/09/2026 e POST <base_url>/message/sendText/<instancia>, auth no header apikey, body {"number","text"}, resposta 201. NULL = tenant nao usa Evolution. A instancia e a apikey NAO ficam nesta coluna.';
