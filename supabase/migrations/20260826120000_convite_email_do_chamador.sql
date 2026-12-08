-- ============================================================================
-- Convite de equipe: o e-mail do chamador para de vir de auth.users na policy
-- ============================================================================
-- O BUG, reproduzido pela tela em 26/08
-- "Convidar" em /settings/team (TeamSettings.tsx:67-71) faz INSERT em
-- tenant_invites com `.select()`, o que o PostgREST traduz em
-- `INSERT ... RETURNING`. RETURNING sujeita a linha às policies de SELECT, e uma
-- delas — "Invitee reads invite by email" (20260715032122:143-144) — tem um
-- subselect INLINE em auth.users:
--     USING (lower(email) = lower((SELECT email FROM auth.users WHERE id = auth.uid())))
-- Expressão de policy é avaliada com os privilégios de QUEM CHAMA, não do dono
-- da tabela. `authenticated` não tem SELECT em auth.users (nenhuma migration da
-- cadeia concede esse grant) => `permission denied for table users`, e o INSERT
-- inteiro aborta. A checagem de privilégio de tabela acontece na abertura do
-- plano, antes de qualquer OR curto-circuitar a outra policy — por isso falha
-- SEMPRE, e não "às vezes".
--
-- O B8 (20260824190000) NÃO causou isso: ele dropou policies de nina_settings e
-- user_roles, e o caminho do convite não passa por nenhuma das duas. A policy
-- defeituosa nasceu na MESMA migration que criou a tabela, em 15/07, e nenhuma
-- posterior a substituiu (conferido: `Invitee reads invite` só aparece ali). O
-- convite nunca funcionou neste banco — bate com a única linha de
-- tenant_members, que veio de create_tenant() e não de convite aceito.
--
-- A MESMA POLICY QUEBRAVA MAIS DOIS PONTOS, EM SILÊNCIO: o select de convites
-- pendentes (TeamSettings.tsx:47) e o de fallback (:76-83) morrem pelo mesmo
-- motivo, e o front descarta o erro dos dois — a seção "Convites pendentes"
-- simplesmente nunca aparecia. Os três se resolvem com a troca abaixo.
--
-- O QUE NÃO MUDA, DE PROPÓSITO: "Owners admins manage invites"
-- (20260715032122:138-140). Quem pode convidar é owner/admin DO TENANT, via
-- has_tenant_role — escopo por tenant, sem papel global, já correto e fora do
-- que o B8 mexeu. E nada de front: o insert do browser volta a passar sem tocar
-- src/.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. current_user_email() — o molde dos helpers vizinhos
-- ----------------------------------------------------------------------------
-- Declaração idêntica às três de 20260715032122:67-89 (is_tenant_member,
-- has_tenant_role, current_tenant_id): `LANGUAGE sql STABLE SECURITY DEFINER
-- SET search_path = public`. É o SECURITY DEFINER que resolve o bug — o corpo
-- roda como dono da função, que lê auth.users, e o chamador nunca precisa desse
-- privilégio. `lower()` fica DENTRO da função para a normalização não se repetir
-- em cada ponto de uso.
--
-- DUAS DIFERENÇAS DELIBERADAS em relação às vizinhas, com o motivo de cada uma:
--
-- (a) SEM o parâmetro `_user_id uuid DEFAULT auth.uid()`. As três vizinhas têm,
--     e copiar aqui criaria um oráculo de e-mail: qualquer authenticated faria
--     `select public.current_user_email('<uuid de outro>')` e leria o e-mail de
--     quem quisesse. As vizinhas devolvem booleano de pertencimento; esta
--     devolveria dado pessoal, que é outra classe. O parâmetro também não teria
--     chamador — a policy chama sem argumento — então só abriria superfície.
--
-- (b) COM REVOKE/GRANT explícito. As vizinhas não têm nenhum e ficam executáveis
--     por PUBLIC, o que inclui anon. A forma seguida aqui é a de
--     accept_tenant_invite (20260731135022:95-96), que já é a convenção da
--     cadeia para função SECURITY DEFINER sensível. anon nunca precisa desta: a
--     policy que a usa é `TO authenticated`.
--
-- Falha fechada: com auth.uid() nulo a função devolve NULL, a comparação da
-- policy vira NULL (não true) e nenhuma linha é liberada.
CREATE OR REPLACE FUNCTION public.current_user_email()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT lower(email) FROM auth.users WHERE id = auth.uid();
$$;

REVOKE ALL ON FUNCTION public.current_user_email() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_email() TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. A policy do convidado, agora sem auth.users
-- ----------------------------------------------------------------------------
-- Mesmo nome, mesmo comando, mesmo papel, mesma regra de negócio — só a FONTE
-- do e-mail muda. O nome é preservado de propósito: quem procurar a policy por
-- ele (o teste de isolamento, um grep, um relatório antigo) acha a mesma coisa.
DROP POLICY IF EXISTS "Invitee reads invite by email" ON public.tenant_invites;
CREATE POLICY "Invitee reads invite by email" ON public.tenant_invites FOR SELECT TO authenticated
  USING (lower(email) = public.current_user_email());

-- ----------------------------------------------------------------------------
-- 3. Um convite pendente por (tenant, e-mail)
-- ----------------------------------------------------------------------------
-- COLUNAS REAIS da tabela (20260715032122:42-59): NÃO existe coluna `status`.
-- Existem `accepted_at timestamptz` (NULL = não aceito), `expires_at timestamptz
-- NOT NULL`, e cancelar é DELETE da linha (TeamSettings.tsx:118). Então
-- "pendente" = `accepted_at IS NULL` — exatamente a definição que o front já usa
-- para listar (`.is('accepted_at', null)`, TeamSettings.tsx:47) e a que
-- accept_tenant_invite usa para aceitar (20260731135022:73). Nenhuma definição
-- nova de "pendente" entra no sistema com este índice.
--
-- POR QUE `expires_at > now()` NÃO ENTRA no predicado, e não é gosto: predicado
-- de índice tem de ser IMMUTABLE, e `now()` é STABLE — o Postgres recusa com
-- "functions in index predicate must be marked IMMUTABLE". Índice não pode mudar
-- de conteúdo com a passagem do tempo. CONSEQUÊNCIA A SABER: convite vencido e
-- não aceito continua ocupando o par, então reconvidar o mesmo e-mail depois dos
-- 14 dias dá 23505 em vez de criar linha nova. Vai para a lista "fora do
-- escopo" — o conserto é o front cancelar (DELETE) ou revalidar o vencido, e é
-- trabalho de src/.
--
-- Índice e não constraint: UNIQUE parcial só existe como índice, pelo mesmo
-- argumento de 20260820130000:26-30. `lower(email)` porque o front normaliza
-- antes de inserir (TeamSettings.tsx:65) mas nada no banco garante isso.
-- Sem CONCURRENTLY: ele não roda dentro de transação, e não há o que otimizar
-- numa tabela deste tamanho.
--
-- A criação SÓ falha se JÁ houver duplicata. Confira com:
--   SELECT tenant_id, lower(email), count(*) FROM public.tenant_invites
--    WHERE accepted_at IS NULL GROUP BY 1, 2 HAVING count(*) > 1;
-- Esperado: 0 linhas — nenhum INSERT chegou a commitar neste banco, porque o
-- erro de permissão abortava a transação inteira. Se vier linha, o push aborta
-- em 23505 e NADA é aplicado (a migration roda em transação): resolva as
-- duplicatas antes de repetir, sem forçar o índice.
CREATE UNIQUE INDEX IF NOT EXISTS tenant_invites_pendente_por_email_uniq
  ON public.tenant_invites (tenant_id, lower(email))
  WHERE accepted_at IS NULL;
