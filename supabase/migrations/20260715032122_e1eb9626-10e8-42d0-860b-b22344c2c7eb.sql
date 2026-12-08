
-- =====================================================================
-- FASE 2: MULTI-TENANT (empresa com múltiplos usuários)
-- =====================================================================

-- 1. Enum de papéis
DO $$ BEGIN
  CREATE TYPE public.tenant_role AS ENUM ('owner','admin','agent','viewer');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 2. Tabela tenants
CREATE TABLE IF NOT EXISTS public.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text UNIQUE,
  plan text NOT NULL DEFAULT 'free',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tenants TO authenticated;
GRANT ALL ON public.tenants TO service_role;
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;

-- 3. Tabela tenant_members
CREATE TABLE IF NOT EXISTS public.tenant_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.tenant_role NOT NULL DEFAULT 'agent',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_tenant_members_user ON public.tenant_members(user_id);
CREATE INDEX IF NOT EXISTS idx_tenant_members_tenant ON public.tenant_members(tenant_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tenant_members TO authenticated;
GRANT ALL ON public.tenant_members TO service_role;
ALTER TABLE public.tenant_members ENABLE ROW LEVEL SECURITY;

-- 4. Tabela tenant_invites
CREATE TABLE IF NOT EXISTS public.tenant_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  email text NOT NULL,
  role public.tenant_role NOT NULL DEFAULT 'agent',
  -- Qualificado como extensions.* de propósito (exceção de edição autorizada no
  -- Passo 4): este DEFAULT é avaliado no INSERT, por quem quer que insira, e o
  -- search_path desse papel não é o mesmo da migration. Sem qualificar, o
  -- convite de equipe quebraria em runtime. pgcrypto é declarada na cabeça da
  -- cadeia, em 20251126124558.
  token text NOT NULL UNIQUE DEFAULT encode(extensions.gen_random_bytes(24), 'hex'),
  invited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  accepted_at timestamptz,
  accepted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '14 days'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tenant_invites_email ON public.tenant_invites(lower(email));
CREATE INDEX IF NOT EXISTS idx_tenant_invites_tenant ON public.tenant_invites(tenant_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tenant_invites TO authenticated;
GRANT ALL ON public.tenant_invites TO service_role;
ALTER TABLE public.tenant_invites ENABLE ROW LEVEL SECURITY;

-- 5. Security definer helpers
CREATE OR REPLACE FUNCTION public.is_tenant_member(_tenant_id uuid, _user_id uuid DEFAULT auth.uid())
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tenant_members
    WHERE tenant_id = _tenant_id AND user_id = _user_id
  );
$$;

CREATE OR REPLACE FUNCTION public.has_tenant_role(_tenant_id uuid, _roles public.tenant_role[], _user_id uuid DEFAULT auth.uid())
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tenant_members
    WHERE tenant_id = _tenant_id AND user_id = _user_id AND role = ANY(_roles)
  );
$$;

CREATE OR REPLACE FUNCTION public.current_tenant_id(_user_id uuid DEFAULT auth.uid())
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT tenant_id FROM public.tenant_members
  WHERE user_id = _user_id
  ORDER BY created_at ASC
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.user_tenant_ids(_user_id uuid DEFAULT auth.uid())
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT tenant_id FROM public.tenant_members WHERE user_id = _user_id;
$$;

-- 6. Triggers de updated_at
DO $$ BEGIN
  CREATE TRIGGER trg_tenants_updated_at BEFORE UPDATE ON public.tenants
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TRIGGER trg_tenant_members_updated_at BEFORE UPDATE ON public.tenant_members
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TRIGGER trg_tenant_invites_updated_at BEFORE UPDATE ON public.tenant_invites
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 7. Policies das novas tabelas
DROP POLICY IF EXISTS "Members view their tenants" ON public.tenants;
CREATE POLICY "Members view their tenants" ON public.tenants FOR SELECT TO authenticated
  USING (public.is_tenant_member(id));

DROP POLICY IF EXISTS "Owners update tenant" ON public.tenants;
CREATE POLICY "Owners update tenant" ON public.tenants FOR UPDATE TO authenticated
  USING (public.has_tenant_role(id, ARRAY['owner']::public.tenant_role[]))
  WITH CHECK (public.has_tenant_role(id, ARRAY['owner']::public.tenant_role[]));

DROP POLICY IF EXISTS "Authenticated create tenants" ON public.tenants;
CREATE POLICY "Authenticated create tenants" ON public.tenants FOR INSERT TO authenticated
  WITH CHECK (created_by = auth.uid());

DROP POLICY IF EXISTS "Owners delete tenant" ON public.tenants;
CREATE POLICY "Owners delete tenant" ON public.tenants FOR DELETE TO authenticated
  USING (public.has_tenant_role(id, ARRAY['owner']::public.tenant_role[]));

DROP POLICY IF EXISTS "Members view members" ON public.tenant_members;
CREATE POLICY "Members view members" ON public.tenant_members FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS "Owners admins manage members" ON public.tenant_members;
CREATE POLICY "Owners admins manage members" ON public.tenant_members FOR ALL TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]));

DROP POLICY IF EXISTS "Owners admins manage invites" ON public.tenant_invites;
CREATE POLICY "Owners admins manage invites" ON public.tenant_invites FOR ALL TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]));

DROP POLICY IF EXISTS "Invitee reads invite by email" ON public.tenant_invites;
CREATE POLICY "Invitee reads invite by email" ON public.tenant_invites FOR SELECT TO authenticated
  USING (lower(email) = lower((SELECT email FROM auth.users WHERE id = auth.uid())));

-- 8. Backfill: cria 1 tenant por user_id existente
DO $$
DECLARE r record; new_tenant uuid;
BEGIN
  FOR r IN
    SELECT DISTINCT u.id, COALESCE(p.full_name, u.email, 'Minha Empresa') AS name
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.user_id = u.id
    WHERE NOT EXISTS (SELECT 1 FROM public.tenant_members tm WHERE tm.user_id = u.id)
  LOOP
    INSERT INTO public.tenants (name, created_by) VALUES (r.name, r.id) RETURNING id INTO new_tenant;
    INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES (new_tenant, r.id, 'owner');
  END LOOP;
END $$;

-- 9. Adicionar tenant_id nas tabelas operacionais + backfill
-- Helper macro via DO blocks
DO $$
DECLARE t text; tables text[] := ARRAY[
  'contacts','conversations','messages','deals','deal_activities','appointments',
  'pipeline_stages','tag_definitions','nina_settings','send_queue','teams','team_members','team_functions'
];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS tenant_id uuid REFERENCES public.tenants(id) ON DELETE CASCADE', t);
    EXECUTE format('UPDATE public.%I x SET tenant_id = tm.tenant_id FROM public.tenant_members tm WHERE tm.user_id = x.user_id AND tm.role = ''owner'' AND x.tenant_id IS NULL AND x.user_id IS NOT NULL', t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS idx_%s_tenant_id ON public.%I(tenant_id)', t, t);
  END LOOP;
END $$;

-- conversation_states: derivar do conversation
ALTER TABLE public.conversation_states ADD COLUMN IF NOT EXISTS tenant_id uuid REFERENCES public.tenants(id) ON DELETE CASCADE;
UPDATE public.conversation_states cs SET tenant_id = c.tenant_id FROM public.conversations c WHERE c.id = cs.conversation_id AND cs.tenant_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_conversation_states_tenant_id ON public.conversation_states(tenant_id);

-- filas: adicionar tenant_id nullable (backend gerencia)
ALTER TABLE public.message_grouping_queue ADD COLUMN IF NOT EXISTS tenant_id uuid REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE public.message_processing_queue ADD COLUMN IF NOT EXISTS tenant_id uuid REFERENCES public.tenants(id) ON DELETE CASCADE;
ALTER TABLE public.nina_processing_queue ADD COLUMN IF NOT EXISTS tenant_id uuid REFERENCES public.tenants(id) ON DELETE CASCADE;

-- Backfill via message_id → messages.tenant_id
UPDATE public.message_grouping_queue q SET tenant_id = m.tenant_id
  FROM public.messages m WHERE m.id = q.message_id AND q.tenant_id IS NULL;

-- 10. Reescrever policies existentes para tenant-based

-- contacts
DROP POLICY IF EXISTS "Users can manage their own contacts" ON public.contacts;
CREATE POLICY "Members manage tenant contacts" ON public.contacts FOR ALL TO authenticated
  USING (public.is_tenant_member(tenant_id))
  WITH CHECK (public.is_tenant_member(tenant_id));

-- conversations
DROP POLICY IF EXISTS "Users can manage their own conversations" ON public.conversations;
CREATE POLICY "Members manage tenant conversations" ON public.conversations FOR ALL TO authenticated
  USING (public.is_tenant_member(tenant_id))
  WITH CHECK (public.is_tenant_member(tenant_id));

-- messages
DROP POLICY IF EXISTS "Users can manage their own messages" ON public.messages;
CREATE POLICY "Members manage tenant messages" ON public.messages FOR ALL TO authenticated
  USING (public.is_tenant_member(tenant_id))
  WITH CHECK (public.is_tenant_member(tenant_id));

-- deals
DROP POLICY IF EXISTS "Users can manage their own deals" ON public.deals;
CREATE POLICY "Members manage tenant deals" ON public.deals FOR ALL TO authenticated
  USING (public.is_tenant_member(tenant_id))
  WITH CHECK (public.is_tenant_member(tenant_id));

-- deal_activities
DROP POLICY IF EXISTS "Users can manage their own deal activities" ON public.deal_activities;
CREATE POLICY "Members manage tenant deal_activities" ON public.deal_activities FOR ALL TO authenticated
  USING (public.is_tenant_member(tenant_id))
  WITH CHECK (public.is_tenant_member(tenant_id));

-- appointments
DROP POLICY IF EXISTS "Users can manage their own appointments" ON public.appointments;
CREATE POLICY "Members manage tenant appointments" ON public.appointments FOR ALL TO authenticated
  USING (public.is_tenant_member(tenant_id))
  WITH CHECK (public.is_tenant_member(tenant_id));

-- pipeline_stages
DROP POLICY IF EXISTS "Admins can manage their own pipeline stages" ON public.pipeline_stages;
DROP POLICY IF EXISTS "Users can read their own pipeline stages" ON public.pipeline_stages;
CREATE POLICY "Members read tenant pipeline_stages" ON public.pipeline_stages FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));
CREATE POLICY "Owners admins manage tenant pipeline_stages" ON public.pipeline_stages FOR ALL TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]));

-- tag_definitions
DROP POLICY IF EXISTS "Admins can modify tag_definitions" ON public.tag_definitions;
DROP POLICY IF EXISTS "Authenticated can read tag_definitions" ON public.tag_definitions;
CREATE POLICY "Members read tenant tag_definitions" ON public.tag_definitions FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));
CREATE POLICY "Owners admins manage tenant tag_definitions" ON public.tag_definitions FOR ALL TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]));

-- nina_settings
DROP POLICY IF EXISTS "Users can manage their own settings" ON public.nina_settings;
CREATE POLICY "Members read tenant nina_settings" ON public.nina_settings FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));
CREATE POLICY "Owners admins manage tenant nina_settings" ON public.nina_settings FOR ALL TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]));

-- send_queue
DROP POLICY IF EXISTS "Users can manage their own send queue" ON public.send_queue;
CREATE POLICY "Members manage tenant send_queue" ON public.send_queue FOR ALL TO authenticated
  USING (public.is_tenant_member(tenant_id))
  WITH CHECK (public.is_tenant_member(tenant_id));

-- teams
DROP POLICY IF EXISTS "Admins can modify teams" ON public.teams;
DROP POLICY IF EXISTS "Authenticated can read teams" ON public.teams;
CREATE POLICY "Members read tenant teams" ON public.teams FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));
CREATE POLICY "Owners admins manage tenant teams" ON public.teams FOR ALL TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]));

-- team_members
DROP POLICY IF EXISTS "Admins can modify team_members" ON public.team_members;
DROP POLICY IF EXISTS "Authenticated can read team_members" ON public.team_members;
CREATE POLICY "Members read tenant team_members" ON public.team_members FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));
CREATE POLICY "Owners admins manage tenant team_members" ON public.team_members FOR ALL TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]));

-- team_functions
DROP POLICY IF EXISTS "Admins can modify team_functions" ON public.team_functions;
DROP POLICY IF EXISTS "Authenticated can read team_functions" ON public.team_functions;
CREATE POLICY "Members read tenant team_functions" ON public.team_functions FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));
CREATE POLICY "Owners admins manage tenant team_functions" ON public.team_functions FOR ALL TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner','admin']::public.tenant_role[]));

-- conversation_states
DROP POLICY IF EXISTS "Users can access states of their conversations" ON public.conversation_states;
CREATE POLICY "Members manage tenant conversation_states" ON public.conversation_states FOR ALL TO authenticated
  USING (public.is_tenant_member(tenant_id))
  WITH CHECK (public.is_tenant_member(tenant_id));

-- 11. Atualiza handle_new_user: cria tenant + owner + resgata convites
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  new_tenant_id uuid;
  invite_row record;
  has_invite boolean := false;
BEGIN
  INSERT INTO public.profiles (user_id, full_name)
  VALUES (NEW.id, NEW.raw_user_meta_data ->> 'full_name');

  -- Papel legado
  IF (SELECT COUNT(*) FROM public.user_roles) = 0 THEN
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'admin');
  ELSE
    INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, 'user');
  END IF;

  -- Resgatar convites pendentes pelo email
  FOR invite_row IN
    SELECT * FROM public.tenant_invites
    WHERE lower(email) = lower(NEW.email)
      AND accepted_at IS NULL
      AND expires_at > now()
  LOOP
    has_invite := true;
    INSERT INTO public.tenant_members (tenant_id, user_id, role)
    VALUES (invite_row.tenant_id, NEW.id, invite_row.role)
    ON CONFLICT (tenant_id, user_id) DO NOTHING;
    UPDATE public.tenant_invites
      SET accepted_at = now(), accepted_by = NEW.id, updated_at = now()
      WHERE id = invite_row.id;
  END LOOP;

  -- Se não havia convite, cria tenant próprio e vira owner
  IF NOT has_invite THEN
    INSERT INTO public.tenants (name, created_by)
    VALUES (COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.email, 'Minha Empresa'), NEW.id)
    RETURNING id INTO new_tenant_id;
    INSERT INTO public.tenant_members (tenant_id, user_id, role)
    VALUES (new_tenant_id, NEW.id, 'owner');
  END IF;

  RETURN NEW;
END;
$$;
