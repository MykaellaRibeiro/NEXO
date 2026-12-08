-- ============================================================================
-- profiles.email — Passo 0 de docs/DECISAO-MEMBROS.md
-- ============================================================================
-- POR QUE ESTA COLUNA EXISTE
-- A decisão de 09/09 fez `tenant_members` o escritor único de acesso e
-- identidade, e `team_members` vai morrer. A tela de Equipe mostra e-mail de
-- membro, e `team_members.email` era de onde ele vinha. `tenant_members` só
-- tem `user_id`, e o front NÃO lê `auth.users` — nem deve. `profiles` já
-- espelha `auth.users` (nome e avatar) desde 20251209152939, então o e-mail
-- entra onde o resto da identidade já vive, e não em uma tabela nova.
--
-- ----------------------------------------------------------------------------
-- POR QUE ESTENDER `handle_new_user` E AINDA ASSIM CRIAR UM TRIGGER
-- ----------------------------------------------------------------------------
-- O gancho de INSERT já existe: `on_auth_user_created AFTER INSERT ON
-- auth.users` (20251209152939:99) chamando `handle_new_user()`, que é quem já
-- faz o `INSERT INTO public.profiles`. Escrever `email` ali é uma linha na
-- função que já roda — nada de segundo trigger no mesmo evento, que seria dois
-- escritores da mesma linha de `profiles`.
--
-- Troca de e-mail é outro evento, e ela NÃO pode reusar `handle_new_user`:
-- essa função cria tenant, promove o usuário a owner e resgata convite. Ligada
-- a `UPDATE`, criaria um tenant a cada troca de e-mail. Então o `UPDATE OF
-- email` ganha `sync_profile_email()`, que faz uma coisa só.
--
-- Sem o trigger de UPDATE, `profiles.email` fica velho e a tela de Equipe passa
-- a mostrar um e-mail que não é mais o de login — o mesmo defeito de
-- `team_members.status`, que hoje diz `invited` para quem já tem acesso.
-- `auth.users` continua sendo a verdade; `profiles.email` é cópia mantida.
--
-- ----------------------------------------------------------------------------
-- O QUE ESTA MIGRATION NÃO FAZ
-- ----------------------------------------------------------------------------
-- Não toca a policy de `profiles` — `Users can view own profile`
-- (`auth.uid() = user_id`) fica exatamente como está. E-mail de co-membro sai
-- por `list_tenant_members`, não por policy, pela razão escrita em
-- 20260909120000:10-16.
-- Não toca `tenant_members`, `team_members`, nem dropa nada.
--
-- >>> MUDANÇA DE EXPOSIÇÃO, EXPLÍCITA <<<
-- Com `email` no retorno da RPC, o e-mail de um membro passa a ser legível por
-- QUALQUER membro do mesmo tenant — `viewer` e `agent` inclusive. É e-mail de
-- colega de trabalho dentro do mesmo cliente, e é o que a tela de Equipe
-- precisa mostrar. O que NÃO muda: ninguém lê membro de outro tenant (PT403 na
-- entrada) e ninguém lê `profiles` de co-membro por caminho direto.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. A coluna. Nula permitida: `auth.users.email` pode ser NULL (cadastro por
--    telefone). Sem UNIQUE — a unicidade é de `auth.users`, e duplicar a
--    restrição aqui faria o trigger falhar em vez de refletir a verdade.
-- ----------------------------------------------------------------------------
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS email text;

COMMENT ON COLUMN public.profiles.email IS
  'Copia de auth.users.email, mantida por handle_new_user (INSERT) e sync_profile_email (UPDATE OF email). Fonte da verdade e auth.users; nao escrever pelo front.';

-- ----------------------------------------------------------------------------
-- 2. `handle_new_user` — corpo idêntico ao que está vivo no banco (conferido
--    com `pg_get_functiondef` em 09/09/2026), com `email` no INSERT de
--    `profiles`. Nada mais mudou nesta função: a ordem, o resgate de convite e
--    a criação de tenant próprio continuam como estavam.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  new_tenant_id uuid;
  invite_row record;
  has_invite boolean := false;
BEGIN
  -- `email` junto do `full_name`: mesma linha, mesmo escritor.
  INSERT INTO public.profiles (user_id, full_name, email)
  VALUES (NEW.id, NEW.raw_user_meta_data ->> 'full_name', NEW.email);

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
$function$;

-- O trigger de INSERT já existe e não é recriado aqui: `on_auth_user_created`
-- (20251209152939:99) aponta para esta função e passa a executar a versão nova.

-- ----------------------------------------------------------------------------
-- 3. Troca de e-mail. Função de uma linha útil, e trigger com `WHEN` para não
--    rodar em UPDATE de qualquer outra coluna de `auth.users` (last_sign_in_at
--    muda a cada login — sem o `WHEN`, isto rodaria em todo login de todo
--    usuário do projeto).
--    `UPDATE` e não `UPSERT`: se não existe linha em `profiles`, quem cria é o
--    INSERT acima. Inventar linha aqui seria um segundo criador de identidade.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_profile_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  UPDATE public.profiles
     SET email = NEW.email,
         updated_at = now()
   WHERE user_id = NEW.id;
  RETURN NEW;
END;
$function$;

-- Mesma razão de 20260727154920:29-36: função de gatilho não é para ser
-- chamada por cliente. `anon`/`authenticated` não executam.
REVOKE EXECUTE ON FUNCTION public.sync_profile_email() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.sync_profile_email() IS
  'Gatilho: replica auth.users.email em profiles.email quando o email muda. Nao cria linha em profiles.';

DROP TRIGGER IF EXISTS on_auth_user_email_changed ON auth.users;
CREATE TRIGGER on_auth_user_email_changed
  AFTER UPDATE OF email ON auth.users
  FOR EACH ROW
  WHEN (OLD.email IS DISTINCT FROM NEW.email)
  EXECUTE FUNCTION public.sync_profile_email();

-- ----------------------------------------------------------------------------
-- 4. Backfill dos usuários que já existem. Ler `auth.users` direto de migration
--    é o que 20260715032122:154 já faz — o `db push` roda como dono do schema,
--    não há privilégio a pedir.
--    `IS DISTINCT FROM` para não sujar `updated_at` de linha que já está certa
--    (importante porque esta migration é idempotente e pode reaplicar).
-- ----------------------------------------------------------------------------
UPDATE public.profiles p
   SET email = u.email,
       updated_at = now()
  FROM auth.users u
 WHERE u.id = p.user_id
   AND p.email IS DISTINCT FROM u.email;

-- ----------------------------------------------------------------------------
-- 5. `list_tenant_members` com `email` no retorno.
--
--    `DROP` antes de `CREATE`, obrigatório: `CREATE OR REPLACE FUNCTION` NÃO
--    altera `RETURNS TABLE` — daria `cannot change return type of existing
--    function`. E porque a função é recriada, ela renasce executável por
--    PUBLIC (que inclui `anon`): o `REVOKE`/`GRANT` abaixo não é repetição
--    burocrática de 20260909120000:86-87, é o que impede a RPC de virar
--    pública ao trocar de assinatura.
--
--    Ordem das colunas: `email` depois de `full_name`, antes de `role`. A RPC
--    ainda não tem consumidor no front (só `types.ts`), então não há chamada
--    posicional para quebrar.
--
--    O resto do desenho é o de 20260909120000 e continua valendo palavra por
--    palavra: DEFINER bypassa RLS, `is_tenant_member` na entrada decide SE
--    responde, o `WHERE tm.tenant_id` decide O QUE responde, `LEFT JOIN` para
--    membro sem `profiles` não desaparecer da lista, e nenhum fallback
--    inventado — `full_name` e `email` voltam NULL quando não há dado.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.list_tenant_members(uuid);

CREATE FUNCTION public.list_tenant_members(p_tenant_id uuid)
RETURNS TABLE (user_id uuid, full_name text, email text, role text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- PRIMEIRA COISA DO CORPO. Ver 20260909120000:19-33.
  IF NOT public.is_tenant_member(p_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING
      ERRCODE = 'PT403',
      DETAIL = 'quem chama nao e membro do tenant pedido';
  END IF;

  -- TODA coluna qualificada por alias: `user_id`, `full_name`, `email` e `role`
  -- são variáveis de saída aqui dentro e colidem com as colunas homônimas das
  -- tabelas. `email` sem alias é `column reference is ambiguous` em tempo de
  -- execução, não erro de compilação.
  RETURN QUERY
    SELECT tm.user_id, p.full_name, p.email, tm.role::text
    FROM public.tenant_members tm
    LEFT JOIN public.profiles p ON p.user_id = tm.user_id
    WHERE tm.tenant_id = p_tenant_id
    ORDER BY tm.role::text, p.full_name NULLS LAST;
END;
$$;

REVOKE ALL ON FUNCTION public.list_tenant_members(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_tenant_members(uuid) TO authenticated;

COMMENT ON FUNCTION public.list_tenant_members(uuid) IS
  'CONTRATO: (p_tenant_id uuid) -> TABLE(user_id uuid, full_name text, email text, role text), uma linha por membro do tenant, ordenada por role e full_name. DEFINER: recusa quem nao e membro com PT403 e filtra por p_tenant_id explicitamente, porque RLS nao se aplica aqui. full_name e email podem ser NULL. email vem de profiles.email, copia de auth.users mantida por trigger. Legivel por qualquer membro do tenant, viewer incluso.';
