-- ============================================================================
-- meta_ads.format + meta_ads.video_id — formato do criativo (B7.3)
-- ============================================================================
-- Fonte: doc oficial do AdCreative. `object_type` ("The type of Facebook object
-- you want to advertise": PHOTO, VIDEO, SHARE...) e `video_id` ("Facebook object
-- ID for video in this ad creative") vem no MESMO `creative{...}` que o /ads ja
-- expande — nenhuma chamada a mais por anuncio.
--
-- `format` e NOSSO, tres valores: 'video' (object_type VIDEO ou video_id
-- presente), 'image' (PHOTO), 'other' (o resto, inclusive carrossel, que nao e
-- object_type). NULL = anuncio sem creative na resposta.
--
-- `video_id` e o duravel, como `creative_id`. A URL tocavel (`source` do no
-- Video) NAO entra ate a medicao com o token real.
--
-- SEM GRANT NOVO: `authenticated` ja tem SELECT na tabela inteira
-- (20260824180000:106) e as escritas seguem revogadas (:107).
-- ============================================================================

ALTER TABLE public.meta_ads
  ADD COLUMN IF NOT EXISTS format text,
  ADD COLUMN IF NOT EXISTS video_id text;

ALTER TABLE public.meta_ads
  ADD CONSTRAINT meta_ads_format_check CHECK (format IN ('image', 'video', 'other'));

COMMENT ON COLUMN public.meta_ads.format IS
  'Formato do criativo, mapeado pela meta-ads-sync: video (object_type VIDEO ou video_id presente), image (object_type PHOTO), other (qualquer outro, inclusive carrossel). NULL quando a Meta nao devolveu creative.';

COMMENT ON COLUMN public.meta_ads.video_id IS
  'creative.video_id da Graph — id do video, duravel. Nao e URL tocavel: o source do no Video nao e sincronizado.';
