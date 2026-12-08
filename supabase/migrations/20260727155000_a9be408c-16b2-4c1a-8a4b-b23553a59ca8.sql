
-- Prevent self privilege escalation in tenant_members.
-- Only owners/admins of the tenant (or service role via SECURITY DEFINER) may
-- insert or promote a member to owner/admin.
CREATE OR REPLACE FUNCTION public.prevent_tenant_member_self_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
BEGIN
  -- Server side (service role) has no auth.uid(), allow.
  IF uid IS NULL THEN
    RETURN NEW;
  END IF;

  -- A user cannot assign or change their own membership row.
  IF NEW.user_id = uid THEN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'cannot_self_assign_membership';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.role IS DISTINCT FROM NEW.role THEN
      RAISE EXCEPTION 'cannot_self_change_role';
    END IF;
  END IF;

  -- To create or promote to owner/admin, caller must already be owner/admin of the tenant.
  IF NEW.role IN ('owner', 'admin') THEN
    IF NOT public.has_tenant_role(NEW.tenant_id, ARRAY['owner','admin']::tenant_role[], uid) THEN
      RAISE EXCEPTION 'insufficient_privilege_for_role_assignment';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS prevent_tenant_member_self_escalation_trg ON public.tenant_members;
CREATE TRIGGER prevent_tenant_member_self_escalation_trg
BEFORE INSERT OR UPDATE ON public.tenant_members
FOR EACH ROW EXECUTE FUNCTION public.prevent_tenant_member_self_escalation();

-- ----------------------------------------------------------------------------
-- EDIÇÃO DE MIGRATION HISTÓRICA — exceção autorizada no Passo 4 (NEXO 2.0)
-- ----------------------------------------------------------------------------
-- A regra "migration aplicada não se edita" foi dispensada porque nenhum
-- ambiente depende do conteúdo antigo: o banco de construção está sendo
-- reconstruído a partir desta cadeia e produção ainda não existe. A regra volta
-- a valer no minuto em que o projeto de produção existir.
--
-- O QUE ENTROU E POR QUÊ
-- Esta migration referenciava `public.zapi_webhook_log` sem que NENHUMA
-- migration da cadeia criasse a tabela: ela tinha sido criada à mão, no SQL
-- Editor do projeto antigo. O `IF EXISTS` do DROP POLICY cobre a POLICY, não a
-- TABELA, então em replay do zero a cadeia aborta com
--   ERROR: relation "public.zapi_webhook_log" does not exist (SQLSTATE 42P01)
--
-- A tabela é requisito de runtime, não sobra: supabase/functions/zapi-webhook
-- insere nela (index.ts:47) e atualiza o desfecho depois (index.ts:28). As 6
-- colunas abaixo são exatamente as de src/integrations/supabase/types.ts:1377,
-- que foram geradas a partir do banco antigo.
--
-- Criada aqui, e não em migration nova, porque um arquivo novo teria timestamp
-- POSTERIOR a este — e este continuaria estourando. A criação fica colada na
-- policy que a protege.
--
-- SEM `tenant_id` de propósito: acrescentar mudaria os tipos gerados e é escopo
-- de outro passo. A tabela guarda `payload` CRU do webhook (conteúdo de
-- mensagem de lead) e está no inventário do Passo 5; a retenção está na lista
-- "fora do escopo" para o Passo 7.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.zapi_webhook_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id text,
  outcome text,
  detail text,
  payload jsonb,
  received_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.zapi_webhook_log ENABLE ROW LEVEL SECURITY;

-- Explicit deny policy on zapi_webhook_log so the fail-closed intent is documented.
-- Sem policy permissiva nenhuma: quem escreve é a Edge Function com service_role,
-- que bypassa RLS. Cliente (authenticated/anon) não lê nem escreve.
DROP POLICY IF EXISTS "zapi_webhook_log_no_client_access" ON public.zapi_webhook_log;
CREATE POLICY "zapi_webhook_log_no_client_access"
ON public.zapi_webhook_log
FOR ALL
TO authenticated, anon
USING (false)
WITH CHECK (false);
