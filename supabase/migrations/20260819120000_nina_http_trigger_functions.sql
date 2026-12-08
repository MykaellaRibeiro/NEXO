-- ============================================================================
-- Triggers HTTP que acordam as Edge Functions (delta do CHAT_SYSTEM_SQL_SCRIPTS.sql)
-- ============================================================================
-- Origem: CHAT_SYSTEM_SQL_SCRIPTS.sql — PARTE 1 (extensões), PARTE 8 (funções)
-- e PARTE 9.3/9.4 (triggers). Todo o resto daquele script já está coberto pelas
-- migrations anteriores; só isto faltava.
--
-- Esta migration é reaplicável sobre um banco que JÁ tem a versão quebrada
-- destas funções (a que traz 'SEU_PROJECT_REF' fixo): as funções vêm com
-- CREATE OR REPLACE e os triggers com DROP IF EXISTS antes do CREATE.
--
-- ---------------------------------------------------------------------------
-- POR QUE A URL VEM DO VAULT
-- ---------------------------------------------------------------------------
-- A URL do projeto NÃO fica escrita aqui: esta migration é aplicada tanto no
-- projeto de construção quanto no de produção, e um ref fixo faria o banco de
-- produção chamar as Edge Functions do ambiente de construção.
--
-- A URL é CONFIGURAÇÃO, não segredo — ela é pública, aparece em qualquer
-- requisição do frontend. Ela está no Vault por um motivo operacional, não de
-- sigilo: no Supabase hospedado o papel do SQL Editor não é superuser, então
-- `ALTER DATABASE ... SET app.settings.*` é negado (42501) e `current_setting`
-- nunca resolve. O Vault é o único lugar por-projeto, gravável por você e
-- legível de dentro de uma função, que funciona nesse ambiente — e é o mesmo
-- mecanismo que o Passo 7 já exige para o cron.
--
-- Escrito uma vez por projeto, fora desta migration:
--   select vault.create_secret('https://<REF>.supabase.co', 'supabase_url',
--                              'URL base do projeto — usada pelos triggers HTTP');
--
-- Se o segredo faltar (ou o schema vault não existir), o trigger emite WARNING
-- e devolve NEW sem chamar nada: um insert na fila nunca pode falhar por causa
-- de configuração ausente. Isso é falha silenciosa por desenho — a verificação
-- de mudez está no teste do Passo 3.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "http";
-- pg_net entra junto porque o script original a declara; ainda sem consumidor
-- (as duas funções abaixo usam public.http). Registrado na lista "fora do escopo".
CREATE EXTENSION IF NOT EXISTS "pg_net";

-- ----------------------------------------------------------------------------
-- Auto-start nina-orchestrator quando entra mensagem na nina_processing_queue
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auto_start_nina_orchestrator()
RETURNS TRIGGER AS $$
DECLARE
    base_url TEXT;
    trigger_url TEXT;
    json_payload TEXT;
    http_request http_request;
    http_result http_response;
BEGIN
    IF TG_OP <> 'INSERT' OR NEW.status <> 'pending' THEN
        RETURN NEW;
    END IF;

    -- Leitura protegida: schema vault ausente ou sem permissão não pode
    -- derrubar o INSERT que disparou o trigger.
    BEGIN
        SELECT decrypted_secret INTO base_url
          FROM vault.decrypted_secrets
         WHERE name = 'supabase_url'
         LIMIT 1;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'auto_start_nina_orchestrator: falha ao ler o segredo supabase_url do Vault: %', SQLERRM;
        RETURN NEW;
    END;

    IF base_url IS NULL OR base_url = '' THEN
        RAISE WARNING 'auto_start_nina_orchestrator: segredo supabase_url ausente no Vault — trigger mudo, nenhuma chamada feita';
        RETURN NEW;
    END IF;

    trigger_url := rtrim(base_url, '/') || '/functions/v1/trigger-nina-orchestrator';

    json_payload := jsonb_build_object(
        'message_id', NEW.message_id,
        'triggered_by', 'db_trigger_insert'
    )::text;

    http_request := (
        'POST',
        trigger_url,
        ARRAY[http_header('Content-Type', 'application/json')],
        'application/json',
        json_payload
    );

    BEGIN
        http_result := public.http(http_request);
        RAISE NOTICE 'trigger-nina-orchestrator respondeu: %', http_result.status;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Erro ao chamar trigger-nina-orchestrator: %', SQLERRM;
    END;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions;

-- ----------------------------------------------------------------------------
-- Auto-start whatsapp-sender quando entra mensagem na send_queue
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auto_start_whatsapp_sender()
RETURNS TRIGGER AS $$
DECLARE
    base_url TEXT;
    trigger_url TEXT;
    json_payload TEXT;
    http_request http_request;
    http_result http_response;
    whatsapp_token TEXT;
BEGIN
    IF TG_OP <> 'INSERT' OR NEW.status <> 'pending' THEN
        RETURN NEW;
    END IF;

    BEGIN
        SELECT decrypted_secret INTO base_url
          FROM vault.decrypted_secrets
         WHERE name = 'supabase_url'
         LIMIT 1;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'auto_start_whatsapp_sender: falha ao ler o segredo supabase_url do Vault: %', SQLERRM;
        RETURN NEW;
    END;

    IF base_url IS NULL OR base_url = '' THEN
        RAISE WARNING 'auto_start_whatsapp_sender: segredo supabase_url ausente no Vault — trigger mudo, nenhuma chamada feita';
        RETURN NEW;
    END IF;

    trigger_url := rtrim(base_url, '/') || '/functions/v1/trigger-whatsapp-sender';

    -- Comportamento preservado do script original. Atenção: no Supabase
    -- hospedado esta setting nunca resolve (o ALTER DATABASE que a definiria é
    -- negado), então o valor efetivo é sempre o literal abaixo — e nenhuma Edge
    -- Function valida o header 'x-internal-token'. Está na lista "fora do
    -- escopo" (Passo 7 / Passo 28); não é consertado aqui.
    whatsapp_token := current_setting('app.settings.whatsapp_trigger_token', true);
    IF whatsapp_token IS NULL OR whatsapp_token = '' THEN
        whatsapp_token := 'whatsapp_internal_trigger_token';
    END IF;

    json_payload := jsonb_build_object(
        'action', 'start',
        'triggered_by', 'db_trigger_insert',
        'queue_id', NEW.id,
        'contact_id', NEW.contact_id,
        'timestamp', NOW()
    )::text;

    http_request := (
        'POST',
        trigger_url,
        ARRAY[
            http_header('x-internal-token', whatsapp_token),
            http_header('Content-Type', 'application/json')
        ],
        'application/json',
        json_payload
    );

    BEGIN
        http_result := public.http(http_request);
        RAISE NOTICE 'trigger-whatsapp-sender respondeu: %', http_result.status;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Erro ao chamar trigger-whatsapp-sender: %', SQLERRM;
    END;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions;

-- ----------------------------------------------------------------------------
-- Triggers
-- ----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trigger_auto_start_nina_orchestrator ON public.nina_processing_queue;
CREATE TRIGGER trigger_auto_start_nina_orchestrator
    AFTER INSERT ON public.nina_processing_queue
    FOR EACH ROW EXECUTE FUNCTION public.auto_start_nina_orchestrator();

DROP TRIGGER IF EXISTS trigger_auto_start_whatsapp_sender ON public.send_queue;
CREATE TRIGGER trigger_auto_start_whatsapp_sender
    AFTER INSERT ON public.send_queue
    FOR EACH ROW EXECUTE FUNCTION public.auto_start_whatsapp_sender();

COMMENT ON FUNCTION public.auto_start_nina_orchestrator() IS
    'Chama a Edge Function trigger-nina-orchestrator. URL base vem do segredo supabase_url no Vault (configuracao por projeto, nao segredo). Ausente: WARNING e nenhuma chamada.';
COMMENT ON FUNCTION public.auto_start_whatsapp_sender() IS
    'Chama a Edge Function trigger-whatsapp-sender. URL base vem do segredo supabase_url no Vault (configuracao por projeto, nao segredo). Ausente: WARNING e nenhuma chamada.';
