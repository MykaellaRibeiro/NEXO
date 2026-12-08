-- ============================================================================
-- deals.ctwa_clid — o id do clique no anuncio "clique para o WhatsApp" do Meta
-- ============================================================================
-- A mensagem que nasce de anuncio traz `contextInfo.externalAdReply` no evento
-- da Evolution; o id do anuncio (`sourceId`) vai para `deals.ad_id`
-- (20260826160000) e o `ctwaClid`, quando vem, vai para ca. E o identificador
-- que a Meta pede para devolver a conversao do clique. So vem em parte das
-- mensagens de anuncio (9 de 19 da Cliente A em 30 dias, conferido 17/11).
--
-- `text` NULL-avel e sem indice, como as outras colunas de atribuicao: valor de
-- terceiro (132 a 142 caracteres hoje), gravado so quando vem e nunca
-- sobrescrito (guarda no WHERE do UPDATE em evolution-webhook/origem-anuncio.ts).
-- A RLS de `deals` ja cobre a coluna nova (policy por tenant_id da tabela).
-- ============================================================================

ALTER TABLE public.deals
  ADD COLUMN IF NOT EXISTS ctwa_clid text;

COMMENT ON COLUMN public.deals.ctwa_clid IS
  'ctwaClid do anuncio clique-para-WhatsApp do Meta que trouxe o card (externalAdReply.ctwaClid). Gravado pela evolution-webhook junto com ad_platform=meta e ad_id, so quando o card ainda nao tinha origem. NULL = sem anuncio ou anuncio que nao mandou o clid.';
