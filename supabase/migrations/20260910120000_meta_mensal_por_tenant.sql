-- ============================================================================
-- Meta mensal do workspace — uma linha por tenant, em reais
-- ============================================================================
-- POR QUE TABELA PRÓPRIA E NÃO COLUNA EM `nina_settings`
--
-- A coluna seria mais barata e a permissão de ESCRITA sairia de graça: a
-- policy `Owners admins manage tenant nina_settings` (20260715032122:250) é
-- `FOR ALL` com `has_tenant_role(tenant_id, {owner,admin})`, exatamente o que
-- se quer para gravar a meta.
--
-- O que a coluna NÃO resolve é a leitura. A meta existe para o time
-- acompanhar, então o vendedor (`agent`) precisa VER. E aquela policy é a
-- ÚNICA de `nina_settings`: sendo `FOR ALL`, ela também é a única regra de
-- SELECT, então quem não é owner/admin não lê nada da tabela.
--
-- `nina_settings_public` não é saída: a view é `security_invoker=true`
-- (20260908160000:35 e o `ALTER VIEW` que a acompanha), então a RLS da
-- tabela-base vale para quem chama. MEDIDO em 10/09/2026: o `agent`
-- id-17 do tenant Pessoa A vê **0 linhas** na view, apesar do
-- `WHERE is_tenant_member(tenant_id)` que ela carrega.
--
-- E abrir SELECT de `nina_settings` para membro não é uma opção: RLS é por
-- LINHA, não por coluna. A mesma linha que tem a meta tem
-- `elevenlabs_api_key`, `whatsapp_access_token`, `zapi_token` e
-- `meta_access_token`. Dar a meta ao vendedor por esse caminho dá as
-- credenciais junto.
--
-- Tabela própria resolve as duas pontas sem tocar em nenhuma delas: leitura
-- para qualquer membro do tenant, escrita para owner/admin, e nenhuma
-- credencial atrás da mesma policy.
--
-- SEM HISTÓRICO, DE PROPÓSITO — e o custo está registrado no COMMENT da
-- coluna, não só aqui. É `tenant_id` como CHAVE PRIMÁRIA: uma linha por
-- workspace, por construção, não por convenção de quem escreve.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.tenant_goals (
  -- PK, não apenas FK: é o que torna "uma meta por workspace" uma verdade do
  -- banco. Sem isso, dois `insert` concorrentes da tela criariam duas metas e
  -- a leitura escolheria uma sem ordem definida — o defeito que o
  -- `maybeSingle()` de `fetchMarketingSettings` (api.ts:1754-1757) existe para
  -- transformar em erro em vez de mentira.
  tenant_id      uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,

  -- `numeric` porque é o que o projeto já usa para dinheiro em `deals.value`.
  -- Centavos em `integer` seria um segundo vocabulário para o mesmo tipo de
  -- dado, e as duas telas teriam que concordar na conversão.
  --
  -- SEM COMPETÊNCIA (`mes`/`ano`): ver o COMMENT desta coluna. A ausência é
  -- decisão registrada, não esquecimento.
  monthly_target numeric NOT NULL CHECK (monthly_target >= 0),

  -- Autoria da última troca. Não é escopo — o escopo é `tenant_id` — e não é
  -- histórico: guarda QUEM trocou por último, nunca o que havia antes.
  updated_by     uuid,

  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- Convenção da casa (20260304184800:90-96).
DROP TRIGGER IF EXISTS set_updated_at ON public.tenant_goals;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.tenant_goals
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ----------------------------------------------------------------------------
-- PRIVILÉGIOS — o REVOKE não é cerimônia
-- ----------------------------------------------------------------------------
-- 20260819170000:73-74 tem `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL
-- ON TABLES TO authenticated, service_role`: esta tabela NASCE com ALL para
-- `authenticated`, incluindo TRUNCATE e REFERENCES, sem ninguém ter escrito
-- isso. O REVOKE + GRANT abaixo troca o herdado por uma lista declarada.
REVOKE ALL ON public.tenant_goals FROM authenticated;
REVOKE ALL ON public.tenant_goals FROM anon;
REVOKE ALL ON public.tenant_goals FROM PUBLIC;

-- `authenticated` recebe os quatro comandos porque a tela usa os quatro; QUEM
-- pode cada um é decidido pelas policies abaixo, não aqui. GRANT é por comando,
-- RLS é por linha: os dois juntos é que fecham.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tenant_goals TO authenticated;

ALTER TABLE public.tenant_goals ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- POLICIES — leitura e escrita SEPARADAS, nunca `FOR ALL`
-- ----------------------------------------------------------------------------
-- `FOR ALL` seria uma policy só e conflacionaria as duas regras: foi assim que
-- `nina_settings` acabou com "só owner/admin lê" como efeito colateral de "só
-- owner/admin grava". Aqui as duas regras são diferentes de propósito, então
-- são declarações diferentes.
--
-- Escrita é TRÊS policies porque no Postgres escrita se declara por comando:
-- INSERT, UPDATE e DELETE. Juntá-las exigiria `FOR ALL`, que traria SELECT
-- junto e apagaria a regra de leitura.

CREATE POLICY "Members read tenant goal" ON public.tenant_goals
  FOR SELECT TO authenticated
  USING (is_tenant_member(tenant_id));

CREATE POLICY "Owners admins insert tenant goal" ON public.tenant_goals
  FOR INSERT TO authenticated
  WITH CHECK (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

-- `USING` e `WITH CHECK` nos dois: `USING` diz qual linha pode ser alcançada,
-- `WITH CHECK` diz como ela pode ficar. Só o primeiro deixaria um admin do
-- tenant A reescrever `tenant_id` para o tenant B na mesma linha.
CREATE POLICY "Owners admins update tenant goal" ON public.tenant_goals
  FOR UPDATE TO authenticated
  USING (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]))
  WITH CHECK (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

CREATE POLICY "Owners admins delete tenant goal" ON public.tenant_goals
  FOR DELETE TO authenticated
  USING (has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

-- ----------------------------------------------------------------------------
-- COMMENTS
-- ----------------------------------------------------------------------------
COMMENT ON TABLE public.tenant_goals IS
  'Meta mensal do workspace, em reais. UMA linha por tenant (tenant_id é a PK) — é meta do time, não por vendedor. Leitura: qualquer membro. Escrita: owner/admin. Tabela separada de nina_settings porque RLS é por linha: abrir a leitura de nina_settings para membro abriria as credenciais da mesma linha.';

COMMENT ON COLUMN public.tenant_goals.monthly_target IS
  'Valor da meta em reais (numeric, como deals.value). SEM HISTÓRICO: trocar o valor SOBRESCREVE o anterior e o valor antigo some sem rastro — não há linha, log ou coluna que o guarde, e ele não é recuperável depois. Consequência: "meta vs realizado do mês passado" NÃO tem resposta hoje e exige migration de histórico (competência mês/ano + linha por mês), que ainda deixaria cego todo o período anterior a ela.';

COMMENT ON COLUMN public.tenant_goals.updated_by IS
  'Quem trocou o valor por último. Autoria, nunca escopo — o escopo é tenant_id. Não é histórico: não guarda o valor anterior.';
