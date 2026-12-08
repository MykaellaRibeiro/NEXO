-- ============================================================================
-- Destrava a criação de tenant: exceção estreita para o primeiro owner
-- ============================================================================
-- O PROBLEMA
-- `create_tenant()` (20260715040223:19-24) insere
-- tenant_members(novo_tenant, auth.uid(), 'owner'). O trigger
-- prevent_tenant_member_self_escalation via NEW.user_id = auth.uid() num INSERT,
-- não achava convite válido (o tenant tinha nascido três linhas antes) e
-- levantava `cannot_self_assign_membership`. SECURITY DEFINER contorna RLS; não
-- contorna trigger. Resultado: ninguém conseguia criar workspace.
--
-- A EXCEÇÃO, E POR QUE ELA NÃO ABRE MAIS QUE O NECESSÁRIO
-- Vale se e somente se as QUATRO forem verdadeiras juntas:
--   1. TG_OP = 'INSERT'          (já garantido pelo ramo onde ela está)
--   2. NEW.role = 'owner'        ('admin' não passa)
--   3. o tenant não tem NENHUM membro
--   4. tenants.created_by = auth.uid()
-- É irrepetível por construção: existindo um membro, a condição (3) fica falsa
-- para sempre naquele tenant. Não serve para entrar em tenant alheio (que tem
-- membros) nem para se promover depois.
--
-- O `RETURN NEW` é essencial, não estilo: ele sai da função ali. Sem isso o
-- fluxo cairia no portão seguinte (NEW.role IN ('owner','admin') exige
-- has_tenant_role), que é falso em tenant vazio, e o INSERT morreria em
-- `insufficient_privilege_for_role_assignment`.
--
-- POR QUE A VARIANTE PERMISSIVA
-- A condição não distingue "tenant recém-criado" de "tenant que ficou vazio":
-- as duas satisfazem (3). Foi decisão consciente, não descuido — entre duas
-- escolhas defensáveis, ganha a mais fácil de desfazer. Permissivo se estreita
-- depois (com um marcador de bootstrap, ou com guarda de último owner);
-- estrito, para afrouxar, exigiria reabrir código de segurança com tenants
-- presos no meio.
--
-- ATENÇÃO — A PERMISSIVIDADE É DO TRIGGER, E A POLICY HOJE A NEUTRALIZA
-- A única policy de INSERT em tenant_members é "Owners admins manage members"
-- (20260715032122:133-135), com WITH CHECK has_tenant_role(owner/admin) — que é
-- falso para TODO MUNDO em tenant sem membros. Ou seja: um INSERT direto de
-- usuário autenticado nessa situação passa por esta função e é recusado pelo
-- RLS logo depois. O único caminho que de fato alcança esta exceção é uma
-- função SECURITY DEFINER, que contorna RLS — hoje, `create_tenant()`.
-- RLS e trigger discordam nesse ponto: está registrado na lista "fora do
-- escopo" como decisão a alinhar, e NÃO é resolvido aqui.
--
-- Arquivo novo, com CREATE OR REPLACE: nenhuma migration histórica é editada.
-- Os DOIS triggers BEFORE INSERT que existem hoje em tenant_members
-- (prevent_tenant_member_self_escalation_trg, de 20260727155000:41, e
-- prevent_tenant_member_self_escalation, de 20260731135022:51) chamam esta mesma
-- função, então ambos passam a valer a versão abaixo. A duplicação em si está na
-- lista "fora do escopo".
--
-- Testes: docs/testes/teste-create-tenant.sql (7 casos, incluindo 7a/7b).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.prevent_tenant_member_self_escalation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  uid uuid := auth.uid();
  uemail text;
  has_valid_invite boolean := false;
BEGIN
  IF uid IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT lower(email) INTO uemail FROM auth.users WHERE id = uid;

  IF NEW.user_id = uid THEN
    IF TG_OP = 'INSERT' THEN
      SELECT EXISTS (
        SELECT 1 FROM public.tenant_invites i
        WHERE i.tenant_id = NEW.tenant_id
          AND lower(i.email) = uemail
          AND i.role = NEW.role
          AND i.accepted_at IS NULL
          AND i.expires_at > now()
      ) INTO has_valid_invite;

      IF has_valid_invite THEN
        RETURN NEW;
      END IF;

      -- Bootstrap do primeiro owner. Ver o cabeçalho: as quatro condições, o
      -- porquê do RETURN aqui, e a ressalva sobre a policy de INSERT.
      IF NEW.role = 'owner'
         AND NOT EXISTS (
           SELECT 1 FROM public.tenant_members m WHERE m.tenant_id = NEW.tenant_id
         )
         AND EXISTS (
           SELECT 1 FROM public.tenants t
           WHERE t.id = NEW.tenant_id AND t.created_by = uid
         )
      THEN
        RETURN NEW;
      END IF;

      RAISE EXCEPTION 'cannot_self_assign_membership';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.role IS DISTINCT FROM NEW.role THEN
      RAISE EXCEPTION 'cannot_self_change_role';
    END IF;
  END IF;

  IF NEW.role IN ('owner', 'admin') THEN
    IF NOT public.has_tenant_role(NEW.tenant_id, ARRAY['owner','admin']::tenant_role[], uid) THEN
      RAISE EXCEPTION 'insufficient_privilege_for_role_assignment';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
