-- Provider enum for WhatsApp
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'whatsapp_provider') THEN
    CREATE TYPE public.whatsapp_provider AS ENUM ('cloud_api', 'zapi');
  END IF;
END $$;

-- Add Z-API and ElevenLabs platform-account columns to nina_settings
ALTER TABLE public.nina_settings
  ADD COLUMN IF NOT EXISTS whatsapp_provider public.whatsapp_provider NOT NULL DEFAULT 'cloud_api',
  ADD COLUMN IF NOT EXISTS zapi_instance_id text,
  ADD COLUMN IF NOT EXISTS zapi_token text,
  ADD COLUMN IF NOT EXISTS zapi_client_token text,
  ADD COLUMN IF NOT EXISTS zapi_webhook_url text,
  ADD COLUMN IF NOT EXISTS elevenlabs_use_platform_account boolean NOT NULL DEFAULT false;

-- Add tenant column to tables that need direct isolation
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS user_id uuid;

ALTER TABLE public.send_queue
  ADD COLUMN IF NOT EXISTS user_id uuid;

ALTER TABLE public.deal_activities
  ADD COLUMN IF NOT EXISTS user_id uuid;

-- Backfill user_id from related tables
UPDATE public.messages m
SET user_id = c.user_id
FROM public.conversations c
WHERE m.conversation_id = c.id AND m.user_id IS NULL;

UPDATE public.send_queue sq
SET user_id = c.user_id
FROM public.conversations c
WHERE sq.conversation_id = c.id AND sq.user_id IS NULL;

UPDATE public.deal_activities da
SET user_id = d.user_id
FROM public.deals d
WHERE da.deal_id = d.id AND da.user_id IS NULL;

-- Backfill remaining null user_id values to the first admin (or first user)
DO $$
DECLARE
  fallback_user_id uuid;
BEGIN
  SELECT user_id INTO fallback_user_id
  FROM public.user_roles
  WHERE role = 'admin'
  ORDER BY created_at ASC
  LIMIT 1;

  IF fallback_user_id IS NULL THEN
    SELECT id INTO fallback_user_id
    FROM auth.users
    ORDER BY created_at ASC
    LIMIT 1;
  END IF;

  IF fallback_user_id IS NOT NULL THEN
    UPDATE public.contacts SET user_id = fallback_user_id WHERE user_id IS NULL;
    UPDATE public.conversations SET user_id = fallback_user_id WHERE user_id IS NULL;
    UPDATE public.deals SET user_id = fallback_user_id WHERE user_id IS NULL;
    UPDATE public.appointments SET user_id = fallback_user_id WHERE user_id IS NULL;
    UPDATE public.nina_settings SET user_id = fallback_user_id WHERE user_id IS NULL;
    UPDATE public.pipeline_stages SET user_id = fallback_user_id WHERE user_id IS NULL;
    UPDATE public.messages SET user_id = fallback_user_id WHERE user_id IS NULL;
    UPDATE public.send_queue SET user_id = fallback_user_id WHERE user_id IS NULL;
    UPDATE public.deal_activities SET user_id = fallback_user_id WHERE user_id IS NULL;
  END IF;
END $$;

-- Enforce tenant isolation at the schema level
ALTER TABLE public.contacts ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.conversations ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.deals ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.appointments ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.nina_settings ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.pipeline_stages ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.messages ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.send_queue ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.deal_activities ALTER COLUMN user_id SET NOT NULL;

-- Ensure Data API privileges for authenticated users and service role
GRANT SELECT, INSERT, UPDATE, DELETE ON public.contacts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.conversations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.messages TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.deals TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.appointments TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.nina_settings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pipeline_stages TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.send_queue TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.deal_activities TO authenticated;

GRANT ALL ON public.contacts TO service_role;
GRANT ALL ON public.conversations TO service_role;
GRANT ALL ON public.messages TO service_role;
GRANT ALL ON public.deals TO service_role;
GRANT ALL ON public.appointments TO service_role;
GRANT ALL ON public.nina_settings TO service_role;
GRANT ALL ON public.pipeline_stages TO service_role;
GRANT ALL ON public.send_queue TO service_role;
GRANT ALL ON public.deal_activities TO service_role;

-- Replace shared-access RLS policies with per-tenant policies
DROP POLICY IF EXISTS "Authenticated users can access all contacts" ON public.contacts;
DROP POLICY IF EXISTS "Authenticated users can access all conversations" ON public.conversations;
DROP POLICY IF EXISTS "Authenticated users can access all messages" ON public.messages;
DROP POLICY IF EXISTS "Authenticated users can access all deals" ON public.deals;
DROP POLICY IF EXISTS "Authenticated users can access all appointments" ON public.appointments;
DROP POLICY IF EXISTS "Authenticated users can access all nina_settings" ON public.nina_settings;
DROP POLICY IF EXISTS "Authenticated can read pipeline_stages" ON public.pipeline_stages;
DROP POLICY IF EXISTS "Admins can modify pipeline_stages" ON public.pipeline_stages;
DROP POLICY IF EXISTS "Authenticated access send_queue" ON public.send_queue;
DROP POLICY IF EXISTS "Users can access activities of their deals" ON public.deal_activities;

CREATE POLICY "Users can manage their own contacts" ON public.contacts
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE POLICY "Users can manage their own conversations" ON public.conversations
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE POLICY "Users can manage their own messages" ON public.messages
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE POLICY "Users can manage their own deals" ON public.deals
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE POLICY "Users can manage their own appointments" ON public.appointments
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE POLICY "Users can manage their own settings" ON public.nina_settings
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE POLICY "Users can read their own pipeline stages" ON public.pipeline_stages
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

CREATE POLICY "Admins can manage their own pipeline stages" ON public.pipeline_stages
  FOR ALL TO authenticated
  USING (user_id = auth.uid() AND public.has_role(auth.uid(), 'admin'::public.app_role))
  WITH CHECK (user_id = auth.uid() AND public.has_role(auth.uid(), 'admin'::public.app_role));

CREATE POLICY "Users can manage their own send queue" ON public.send_queue
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE POLICY "Users can manage their own deal activities" ON public.deal_activities
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());