-- ============================================================================
-- MOTIVOS DE PERDA — lista fechada por tenant, no lugar de texto livre.
-- ============================================================================
-- O SINTOMA: `deals.lost_reason` e texto livre, entao "sem interesse" e
-- "Sem interesse" viram DUAS barras no card de motivos do Dashboard
-- (Dashboard.tsx:251-263 agrupa pela string). Nao e erro de digitacao de um
-- usuario: e o modelo de dados permitindo que a mesma coisa tenha dois nomes.
--
-- ----------------------------------------------------------------------------
-- POR QUE TABELA PROPRIA E NAO `tag_definitions`
-- ----------------------------------------------------------------------------
-- `tag_definitions` tem key/label/category, mas e do modelo antigo de dono: a
-- policy e `auth.uid() = user_id` (20251209152939:135) e o unique e
-- `(user_id, key)` (20251209155004:6) — ou seja, a unicidade que ela garante NAO
-- e por tenant. Reusa-la seria misturar dois dominios (tag de contato e motivo de
-- perda) numa tabela cuja restricao central esta no eixo errado, e herdar um
-- `user_id` que nenhuma policy vigente usa.
--
-- ----------------------------------------------------------------------------
-- `system_key` E SEPARADO DE `label`, E E ISSO QUE PERMITE RENOMEAR
-- ----------------------------------------------------------------------------
-- Os dois motivos de fabrica existem porque o follow-up automatico os escreve
-- sozinho. Se a identidade deles fosse o TITULO — como ja acontece com os
-- estagios Ganho/Perdido, que sao achados por comparacao de string e por isso
-- quebram no rename (registrado em docs/ como fora do escopo) — renomear
-- "Sem resposta" para "Nao retornou" quebraria o fechamento automatico no mesmo
-- instante. Com a chave separada, o rename e so um UPDATE de `label`: quem
-- procura o motivo procura por `system_key`, que ninguem ve e ninguem edita.
--
-- APAGAR e recusado por trigger BEFORE DELETE (e nao por policy) porque a regra e
-- do dado, nao de quem esta logado: nem o service_role deve conseguir. RENOMEAR
-- segue livre, que e exatamente a divisao que voce pediu.
--
-- ----------------------------------------------------------------------------
-- A FK E COMPOSTA DE PROPOSITO
-- ----------------------------------------------------------------------------
-- `(lost_reason_id, tenant_id) -> deal_lost_reasons(id, tenant_id)`. Uma FK so
-- por `id` garantiria que o motivo EXISTE, nao que ele e DESTE cliente — e o
-- backend so precisa garantir isso, porque a obrigatoriedade de escolher motivo
-- ficou no front por decisao sua. Com a FK composta, gravar motivo de outro
-- tenant e recusado pelo BANCO, em qualquer caminho, inclusive service_role.
-- `ON DELETE RESTRICT` fecha o outro lado: motivo em uso nao some por baixo de
-- um deal fechado.
--
-- >>> BRECHA CONHECIDA, NAO CONSERTADA AQUI: `deals.tenant_id` e NULLABLE. FK
-- >>> composta com coluna nula nao e verificada (MATCH SIMPLE), entao um deal sem
-- tenant aceitaria motivo de qualquer cliente. Nao ha nenhum hoje. O conserto e
-- tornar `deals.tenant_id` NOT NULL, e esta escrito na lista "fora do escopo" de
-- docs/NEXO-2.0-PASSO-A-PASSO.md — nao so dito aqui.
--
-- ----------------------------------------------------------------------------
-- AS DUAS COLUNAS CONVIVEM, E `lost_reason` VIRA CACHE DERIVADO
-- ----------------------------------------------------------------------------
-- O Dashboard ainda le `lost_reason` TEXTO e vai para o Lovable depois. Entre
-- este commit e o dele, o texto nao pode parar de existir. A saida NAO e dois
-- escritores da mesma verdade — a armadilha declarada deste projeto — e sim UM
-- escritor e um derivado: a fonte e `lost_reason_id`, e o texto passa a ser
-- preenchido por trigger a partir do `label`. Ninguem mais escreve
-- `lost_reason` a mao; quem tentar, tem o valor sobrescrito pelo derivado.
--
-- E o rename PROPAGA (trigger em `deal_lost_reasons`): sem isso, renomear
-- deixaria os deals antigos com o texto velho e o Dashboard voltaria a mostrar
-- duas barras para o mesmo motivo — exatamente o bug que este arquivo existe
-- para matar, reaparecendo pela porta dos fundos.

-- ----------------------------------------------------------------------------
-- 1. A TABELA
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.deal_lost_reasons (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  label      text        NOT NULL,
  -- NULL = motivo criado pelo cliente. Nao-NULL = de fabrica, protegido contra
  -- DELETE e procuravel por quem escreve sozinho (o follow-up).
  system_key text,
  is_active  boolean     NOT NULL DEFAULT true,
  position   integer     NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Label vazio ou so espaco passaria por NOT NULL e viraria uma barra fantasma no
-- Dashboard.
ALTER TABLE public.deal_lost_reasons
  DROP CONSTRAINT IF EXISTS deal_lost_reasons_label_check;
ALTER TABLE public.deal_lost_reasons
  ADD CONSTRAINT deal_lost_reasons_label_check CHECK (length(btrim(label)) > 0);

-- Dominio fechado por CHECK, como em `handoff_origin` (20260826180000:54): uma
-- migration futura acrescenta chave sem `ALTER TYPE`.
ALTER TABLE public.deal_lost_reasons
  DROP CONSTRAINT IF EXISTS deal_lost_reasons_system_key_check;
ALTER TABLE public.deal_lost_reasons
  ADD CONSTRAINT deal_lost_reasons_system_key_check
  CHECK (system_key IS NULL OR system_key IN ('sem_resposta', 'sem_interesse'));

-- ALVO DA FK COMPOSTA. `id` ja e PK; este unique redundante existe porque o
-- Postgres exige que as colunas referenciadas tenham unicidade DECLARADA na
-- mesma ordem do REFERENCES.
ALTER TABLE public.deal_lost_reasons
  DROP CONSTRAINT IF EXISTS deal_lost_reasons_id_tenant_uniq;
ALTER TABLE public.deal_lost_reasons
  ADD CONSTRAINT deal_lost_reasons_id_tenant_uniq UNIQUE (id, tenant_id);

-- Um motivo de fabrica por chave por tenant. NULLs sao distintos em btree, entao
-- isto nao limita em nada os motivos criados pelo cliente.
ALTER TABLE public.deal_lost_reasons
  DROP CONSTRAINT IF EXISTS deal_lost_reasons_tenant_system_key_uniq;
ALTER TABLE public.deal_lost_reasons
  ADD CONSTRAINT deal_lost_reasons_tenant_system_key_uniq UNIQUE (tenant_id, system_key);

-- >>> ESTA E A LINHA QUE MATA O BUG DO PRINT. <<< Sem ela, a lista fechada
-- aceitaria "Sem interesse" e "sem interesse" como dois itens e o Dashboard
-- voltaria a ter duas barras — so que agora com a lista dando respaldo.
CREATE UNIQUE INDEX IF NOT EXISTS deal_lost_reasons_tenant_label_uniq
  ON public.deal_lost_reasons (tenant_id, lower(btrim(label)));

CREATE INDEX IF NOT EXISTS idx_deal_lost_reasons_tenant_ativo
  ON public.deal_lost_reasons (tenant_id, position)
  WHERE is_active = true;

COMMENT ON TABLE public.deal_lost_reasons IS
  'Lista fechada de motivos de perda, por tenant, gerenciada em Configuracoes. Substitui o texto livre de deals.lost_reason, que produzia "sem interesse" e "Sem interesse" como motivos diferentes no Dashboard.';
COMMENT ON COLUMN public.deal_lost_reasons.system_key IS
  'Identidade ESTAVEL dos motivos de fabrica, separada do label justamente para que renomear nao quebre quem os procura. ''sem_resposta'' e ''sem_interesse'' sao escritos sozinhos pelo followup-sweeper ao fechar um card por esgotamento de tentativas. NULL = motivo criado pelo cliente. Linha com system_key nao nulo NAO pode ser apagada (trigger deal_lost_reasons_protege_fabrica); pode ser renomeada a vontade.';

-- Convencao da casa (20260304184800:90-96).
DROP TRIGGER IF EXISTS set_updated_at ON public.deal_lost_reasons;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.deal_lost_reasons
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ----------------------------------------------------------------------------
-- 2. PRIVILEGIOS
-- ----------------------------------------------------------------------------
-- 20260819170000:73-74 tem `ALTER DEFAULT PRIVILEGES ... GRANT ALL ON TABLES TO
-- authenticated`: esta tabela NASCE com ALL, incluindo TRUNCATE, sem ninguem ter
-- escrito isso. Troca-se o herdado por uma lista declarada.
REVOKE ALL ON public.deal_lost_reasons FROM authenticated;
REVOKE ALL ON public.deal_lost_reasons FROM anon;
REVOKE ALL ON public.deal_lost_reasons FROM PUBLIC;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.deal_lost_reasons TO authenticated;

ALTER TABLE public.deal_lost_reasons ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 3. POLICIES — leitura e escrita separadas, nunca `FOR ALL`
-- ----------------------------------------------------------------------------
-- Mesmo desenho de `pipeline_stages` (20260911150000), e pela mesma razao: TODO
-- membro precisa LER a lista para escolher um motivo ao marcar perdido, mas so
-- owner/admin GERENCIA a lista em Configuracoes. `FOR ALL` conflacionaria as
-- duas e faria vendedor deixar de enxergar os motivos como efeito colateral de
-- nao poder edita-los.
DROP POLICY IF EXISTS "Members read tenant deal_lost_reasons" ON public.deal_lost_reasons;
CREATE POLICY "Members read tenant deal_lost_reasons"
  ON public.deal_lost_reasons FOR SELECT
  USING (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS "Owners admins insert tenant deal_lost_reasons" ON public.deal_lost_reasons;
CREATE POLICY "Owners admins insert tenant deal_lost_reasons"
  ON public.deal_lost_reasons FOR INSERT
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

DROP POLICY IF EXISTS "Owners admins update tenant deal_lost_reasons" ON public.deal_lost_reasons;
CREATE POLICY "Owners admins update tenant deal_lost_reasons"
  ON public.deal_lost_reasons FOR UPDATE
  USING (public.has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

DROP POLICY IF EXISTS "Owners admins delete tenant deal_lost_reasons" ON public.deal_lost_reasons;
CREATE POLICY "Owners admins delete tenant deal_lost_reasons"
  ON public.deal_lost_reasons FOR DELETE
  USING (public.has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

-- ----------------------------------------------------------------------------
-- 4. OS DE FABRICA NAO SE APAGAM
-- ----------------------------------------------------------------------------
-- Trigger e nao policy: policy protegeria contra o usuario logado e deixaria o
-- service_role passar — e e justamente um caminho de service_role (o
-- followup-sweeper) que depende destas duas linhas existirem.
CREATE OR REPLACE FUNCTION public.deal_lost_reasons_protege_fabrica()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.system_key IS NOT NULL THEN
    RAISE EXCEPTION 'O motivo de perda "%" e de fabrica e nao pode ser apagado (system_key=%). Renomear e permitido.',
      OLD.label, OLD.system_key
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS deal_lost_reasons_protege_fabrica ON public.deal_lost_reasons;
CREATE TRIGGER deal_lost_reasons_protege_fabrica
  BEFORE DELETE ON public.deal_lost_reasons
  FOR EACH ROW EXECUTE FUNCTION public.deal_lost_reasons_protege_fabrica();

-- ----------------------------------------------------------------------------
-- 5. A REFERENCIA NO DEAL
-- ----------------------------------------------------------------------------
ALTER TABLE public.deals
  ADD COLUMN IF NOT EXISTS lost_reason_id uuid;

ALTER TABLE public.deals
  DROP CONSTRAINT IF EXISTS deals_lost_reason_id_tenant_fkey;
ALTER TABLE public.deals
  ADD CONSTRAINT deals_lost_reason_id_tenant_fkey
  FOREIGN KEY (lost_reason_id, tenant_id)
  REFERENCES public.deal_lost_reasons (id, tenant_id)
  ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_deals_lost_reason_id
  ON public.deals (lost_reason_id)
  WHERE lost_reason_id IS NOT NULL;

COMMENT ON COLUMN public.deals.lost_reason_id IS
  'Motivo da perda, por referencia a deal_lost_reasons. FONTE UNICA: deals.lost_reason e derivado deste campo por trigger, nao escrito a mao. A FK e COMPOSTA com tenant_id, entao o banco recusa motivo de outro cliente em qualquer caminho, service_role inclusive.';
COMMENT ON COLUMN public.deals.lost_reason IS
  'Rotulo do motivo da perda, DERIVADO de lost_reason_id pelo trigger deals_deriva_lost_reason — nao escreva nesta coluna, o valor e sobrescrito. Existe para o Dashboard, que ainda agrupa por texto; quando ele passar a ler o label por join, esta coluna pode sair. Linhas com texto e sem lost_reason_id sao anteriores a lista fechada.';

-- ----------------------------------------------------------------------------
-- 6. O TEXTO PASSA A SER DERIVADO
-- ----------------------------------------------------------------------------
-- A condicao de disparo e estreita de proposito: `deals` recebe UPDATE em muitos
-- caminhos (arrasto, dono, valor, tags) e nenhum deles deve pagar uma consulta a
-- mais. So ha leitura quando o motivo muda — ou quando alguem tenta escrever o
-- texto a mao, caso em que o derivado vence.
CREATE OR REPLACE FUNCTION public.deals_deriva_lost_reason()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_label text;
BEGIN
  IF NEW.lost_reason_id IS NOT NULL THEN
    SELECT r.label INTO v_label
    FROM public.deal_lost_reasons r
    WHERE r.id = NEW.lost_reason_id
      AND r.tenant_id = NEW.tenant_id;

    -- Sem linha aqui NAO e motivo para lancar: a FK composta ja recusa o vinculo
    -- invalido, e lancar tambem faria este trigger opinar sobre integridade que
    -- nao e dele. Se acontecer, o texto fica como esta e a FK reprova a seguir.
    IF v_label IS NOT NULL THEN
      NEW.lost_reason := v_label;
    END IF;

  -- Motivo REMOVIDO: o texto vai junto. Sem este ramo, limpar a referencia
  -- deixaria para tras um rotulo que nao corresponde mais a nada e o Dashboard
  -- continuaria contando a perda.
  ELSIF TG_OP = 'UPDATE' AND OLD.lost_reason_id IS NOT NULL THEN
    NEW.lost_reason := NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS deals_deriva_lost_reason ON public.deals;
CREATE TRIGGER deals_deriva_lost_reason
  BEFORE INSERT OR UPDATE OF lost_reason_id, lost_reason ON public.deals
  FOR EACH ROW EXECUTE FUNCTION public.deals_deriva_lost_reason();

-- ----------------------------------------------------------------------------
-- 7. RENOMEAR PROPAGA
-- ----------------------------------------------------------------------------
-- O `WHEN` e o que torna isto barato: so dispara quando o LABEL muda, nao quando
-- mexem em position ou is_active. `tenant_id` no WHERE por habito que vale a
-- pena: a funcao nao e SECURITY DEFINER, mas o UPDATE alcanca linhas de `deals`
-- e o escopo tem que estar escrito.
CREATE OR REPLACE FUNCTION public.deal_lost_reasons_propaga_rename()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.deals
  SET lost_reason = NEW.label
  WHERE lost_reason_id = NEW.id
    AND tenant_id = NEW.tenant_id
    AND lost_reason IS DISTINCT FROM NEW.label;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS deal_lost_reasons_propaga_rename ON public.deal_lost_reasons;
CREATE TRIGGER deal_lost_reasons_propaga_rename
  AFTER UPDATE ON public.deal_lost_reasons
  FOR EACH ROW
  WHEN (OLD.label IS DISTINCT FROM NEW.label)
  EXECUTE FUNCTION public.deal_lost_reasons_propaga_rename();

-- ----------------------------------------------------------------------------
-- 8. OS DOIS DE FABRICA, PARA TENANT NOVO
-- ----------------------------------------------------------------------------
-- Dentro de `seed_tenant_defaults`, que e o ponto unico que ja semeia settings e
-- pipeline — e nao uma trigger nova em `tenants`, que seria caminho paralelo ao
-- que ja existe. Corpo repetido inteiro porque `CREATE OR REPLACE FUNCTION` exige;
-- a UNICA diferenca em relacao a 20260821110000 e o bloco 2.3 no fim, marcado.
CREATE OR REPLACE FUNCTION public.seed_tenant_defaults(_tenant_id uuid, _user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF _tenant_id IS NULL THEN
    RETURN;
  END IF;

  IF _user_id IS NULL THEN
    RAISE NOTICE '[seed_tenant_defaults] tenant % PULADO: sem dono (created_by nulo e nenhum tenant_members). Confira docs/testes/verifica-seed.sql', _tenant_id;
    RETURN;
  END IF;

  -- 2.1 settings do tenant
  IF NOT EXISTS (SELECT 1 FROM public.nina_settings WHERE tenant_id = _tenant_id) THEN
    INSERT INTO public.nina_settings (tenant_id, user_id, is_active, whatsapp_verify_token)
    VALUES (_tenant_id, _user_id, true, encode(extensions.gen_random_bytes(24), 'hex'));
  END IF;

  -- 2.2 estagios do Kanban
  IF NOT EXISTS (
    SELECT 1 FROM public.pipeline_stages
     WHERE tenant_id = _tenant_id AND is_active = true
  ) THEN
    INSERT INTO public.pipeline_stages
      (tenant_id, user_id, title, color, position, is_system, is_active, is_ai_managed, ai_trigger_criteria)
    VALUES
      (_tenant_id, _user_id, 'Novos Leads',     'border-blue-500',   0,   false, true, false,
       'Estágio inicial - todo novo contato começa aqui automaticamente'),
      (_tenant_id, _user_id, 'Em Qualificação', 'border-yellow-500', 1,   false, true, true,
       'Mover quando: lead responde mensagens, demonstra interesse inicial, faz perguntas sobre produto/serviço, ou menciona necessidade/problema que podemos resolver'),
      (_tenant_id, _user_id, 'Oportunidade',    'border-purple-500', 2,   false, true, true,
       'Mover quando: lead demonstra intenção de compra, pede preços/propostas/orçamentos, agenda reunião ou demonstração, ou confirma interesse em fechar negócio'),
      (_tenant_id, _user_id, 'Fechamento',      'border-orange-500', 3,   false, true, false,
       'Negociação final - requer intervenção humana para fechar o deal'),
      (_tenant_id, _user_id, 'Ganho',           'border-green-500',  100, true,  true, false,
       'Deal fechado com sucesso - cliente confirmou compra'),
      (_tenant_id, _user_id, 'Perdido',         'border-red-500',    101, true,  true, false,
       'Deal perdido - cliente desistiu ou escolheu concorrente');
  END IF;

  -- >>> 2.3 MOTIVOS DE PERDA DE FABRICA — O UNICO BLOCO NOVO DESTA VERSAO. <<<
  -- A guarda e por `system_key` e nao por "tem alguma linha": um tenant que ja
  -- criou motivos proprios mas esta sem os de fabrica (porque a semeadura rodou
  -- antes deste arquivo existir) precisa receber os dois, e nao ser considerado
  -- configurado por causa dos motivos dele.
  INSERT INTO public.deal_lost_reasons (tenant_id, label, system_key, position)
  VALUES
    (_tenant_id, 'Sem resposta',  'sem_resposta',  0),
    (_tenant_id, 'Sem interesse', 'sem_interesse', 1)
  ON CONFLICT (tenant_id, system_key) DO NOTHING;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.seed_tenant_defaults(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 9. OS TENANTS QUE JA EXISTEM
-- ----------------------------------------------------------------------------
-- Sem isto a lista so valeria para tenant futuro e os 8 de hoje abririam a tela
-- de Configuracoes vazia — com o agravante de que, sem motivo cadastrado, o front
-- bloqueia marcar perdido. O `ON CONFLICT` torna o backfill repetivel.
--
-- Nao passa por `seed_tenant_defaults` porque aquela funcao exige `_user_id` e
-- retorna sem fazer nada quando o tenant nao tem dono — e motivo de perda nao
-- tem coluna de dono para justificar essa dependencia.
INSERT INTO public.deal_lost_reasons (tenant_id, label, system_key, position)
SELECT t.id, v.label, v.system_key, v.position
FROM public.tenants t
CROSS JOIN (VALUES
  ('Sem resposta',  'sem_resposta',  0),
  ('Sem interesse', 'sem_interesse', 1)
) AS v(label, system_key, position)
ON CONFLICT (tenant_id, system_key) DO NOTHING;

-- NADA DE MIGRAR O TEXTO ANTIGO. Ha exatamente 1 deal com `lost_reason`
-- preenchido no banco de construcao, o texto dele ("Parou de responder.") nao
-- corresponde a nenhum motivo de fabrica, e ele pertence a um tenant que este
-- passo nao toca. Ele fica com texto e sem referencia — que e o estado que o
-- COMMENT de `deals.lost_reason` descreve.
