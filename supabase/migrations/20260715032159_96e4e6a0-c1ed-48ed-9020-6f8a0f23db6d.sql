
-- Trigger genérico: preenche tenant_id no INSERT quando NULL
CREATE OR REPLACE FUNCTION public.set_tenant_id_from_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.tenant_id IS NULL THEN
    NEW.tenant_id := public.current_tenant_id(auth.uid());
  END IF;
  RETURN NEW;
END;
$$;

DO $$
DECLARE t text; tables text[] := ARRAY[
  'contacts','conversations','messages','deals','deal_activities','appointments',
  'pipeline_stages','tag_definitions','nina_settings','send_queue','teams','team_members','team_functions'
];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_set_tenant_id ON public.%I', t);
    EXECUTE format('CREATE TRIGGER trg_set_tenant_id BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id_from_user()', t);
  END LOOP;
END $$;

-- Corrigir triggers de deals para copiar tenant_id do contato
CREATE OR REPLACE FUNCTION public.create_deal_for_new_contact()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = 'public' AS $$
DECLARE first_stage_id UUID;
BEGIN
  SELECT id INTO first_stage_id
  FROM public.pipeline_stages
  WHERE is_active = true AND (tenant_id = NEW.tenant_id OR tenant_id IS NULL)
  ORDER BY position LIMIT 1;

  IF first_stage_id IS NULL THEN RETURN NEW; END IF;

  INSERT INTO public.deals (contact_id, title, company, stage, stage_id, priority, user_id, tenant_id)
  VALUES (NEW.id, COALESCE(NEW.name, NEW.call_name, 'Novo Lead'), NULL, 'new', first_stage_id, 'medium', NEW.user_id, NEW.tenant_id);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.auto_create_deal_on_contact()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = 'public' AS $$
DECLARE first_stage_id uuid;
BEGIN
  SELECT id INTO first_stage_id FROM public.pipeline_stages
  WHERE is_active = true AND (tenant_id = NEW.tenant_id OR tenant_id IS NULL)
  ORDER BY position ASC LIMIT 1;

  IF first_stage_id IS NOT NULL THEN
    INSERT INTO public.deals (title, contact_id, stage_id, user_id, tenant_id)
    VALUES (COALESCE(NEW.name, NEW.phone_number), NEW.id, first_stage_id, NEW.user_id, NEW.tenant_id);
  END IF;
  RETURN NEW;
END;
$$;

-- Corrigir trigger de atualização de last_message para não depender de user_id
CREATE OR REPLACE FUNCTION public.update_conversation_last_message()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = 'public' AS $$
BEGIN
  UPDATE public.conversations
    SET last_message_at = NOW(), updated_at = NOW()
    WHERE id = NEW.conversation_id;
  UPDATE public.contacts
    SET last_activity = NOW(), updated_at = NOW()
    WHERE id = (SELECT contact_id FROM public.conversations WHERE id = NEW.conversation_id);
  RETURN NEW;
END;
$$;
