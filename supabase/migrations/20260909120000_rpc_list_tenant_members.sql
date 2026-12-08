-- ============================================================================
-- RPC list_tenant_members — nome dos membros do tenant, legível para o tenant
-- ============================================================================
-- O PROBLEMA QUE ELA RESOLVE
-- `profiles` tem policy ÚNICA de SELECT, `auth.uid() = user_id`
-- (20251209152939:55-57): cada um só lê a PRÓPRIA linha. O nome do co-membro
-- está correto no banco e simplesmente não é visível para quem olha a tela de
-- Membros — daí o `user_id.slice(0,8)` que aparece hoje no lugar do nome.
--
-- POR QUE RPC, E NÃO AFROUXAR A POLICY
-- Uma policy que deixasse membro ler `profiles` de co-membro precisaria de um
-- EXISTS contra `tenant_members` dentro da policy de `profiles`, e passaria a
-- valer para TODA leitura da tabela, em todo caminho, para sempre. A RPC expõe
-- exatamente três colunas, de um tenant por chamada, e o resto de `profiles`
-- (hoje `avatar_url`, amanhã o que entrar) continua privado. A policy de
-- `profiles` NÃO é tocada por esta migration.
--
-- ----------------------------------------------------------------------------
-- SECURITY DEFINER: O QUE ISSO CUSTA, E ONDE ESTÁ PAGO
-- ----------------------------------------------------------------------------
-- >>> DEFINER BYPASSA RLS. As duas tabelas lidas aqui são lidas SEM policy. <<<
-- Então o isolamento entre clientes não vem do banco nesta função: vem das
-- duas linhas do corpo, e é por isso que elas são as duas primeiras coisas que
-- acontecem.
--
--   1. `is_tenant_member(p_tenant_id)` na ENTRADA. Sem isso, qualquer usuário
--      autenticado passaria um `tenant_id` de outro cliente e leria a lista de
--      membros dele. É o helper que já existe (20260715032122:67), com o
--      segundo argumento no default `auth.uid()` — nenhum helper novo.
--   2. `WHERE tm.tenant_id = p_tenant_id` EXPLÍCITO. Com RLS fora do caminho,
--      esse filtro é a única coisa que impede a query de varrer
--      `tenant_members` inteira. Ele não é redundante com a checagem de cima:
--      a de cima decide SE responde, esta decide o QUE responde.
--
-- ----------------------------------------------------------------------------
-- DECISÕES DE RETORNO
-- ----------------------------------------------------------------------------
-- `LEFT JOIN profiles`, e `full_name` volta NULL quando não há nome. Não há
-- fallback para e-mail, para id, nem para string vazia: inventar texto aqui
-- faria a tela exibir um nome que não existe no banco, e o front perderia a
-- informação de que o cadastro está incompleto. Quem decide o que mostrar no
-- lugar do nulo é a tela.
--
-- `role::text` porque a coluna é enum e o contrato do front é texto. O cast
-- fica aqui, uma vez, e não em cada consumidor.
--
-- `LEFT JOIN` e não `JOIN`: membro sem linha em `profiles` é dado incompleto,
-- não motivo para desaparecer da lista de membros. Com `JOIN` ele sumiria da
-- tela sem ninguém saber por quê.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.list_tenant_members(p_tenant_id uuid)
RETURNS TABLE (user_id uuid, full_name text, role text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- PRIMEIRA COISA DO CORPO. Ver o bloco de DEFINER acima.
  -- `PT403` é a convenção deste repo para "não pode" (`20260827140000:101`): o
  -- PostgREST traduz `PTxxx` no HTTP xxx, então o front recebe 403 e não um 500
  -- genérico que pareceria falha do servidor.
  IF NOT public.is_tenant_member(p_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING
      ERRCODE = 'PT403',
      DETAIL = 'quem chama nao e membro do tenant pedido';
  END IF;

  -- TODA coluna qualificada por alias, de propósito: os nomes do `RETURNS
  -- TABLE` (`user_id`, `full_name`, `role`) são variáveis dentro do plpgsql e
  -- colidem com as colunas homônimas das tabelas. Uma referência sem alias aqui
  -- não é questão de estilo — é `column reference is ambiguous` em tempo de
  -- execução.
  RETURN QUERY
    SELECT tm.user_id, p.full_name, tm.role::text
    FROM public.tenant_members tm
    LEFT JOIN public.profiles p ON p.user_id = tm.user_id
    WHERE tm.tenant_id = p_tenant_id
    ORDER BY tm.role::text, p.full_name NULLS LAST;
END;
$$;

-- Função nasce executável por PUBLIC, e PUBLIC inclui `anon`. O REVOKE é
-- obrigatório, não zelo — mesma razão escrita em `20260827140000:145-149`.
REVOKE ALL ON FUNCTION public.list_tenant_members(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_tenant_members(uuid) TO authenticated;

COMMENT ON FUNCTION public.list_tenant_members(uuid) IS
  'Nome e papel dos membros de um tenant. DEFINER: recusa quem nao e membro com PT403 e filtra por p_tenant_id explicitamente, porque RLS nao se aplica aqui. full_name pode ser NULL.';
