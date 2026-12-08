-- ============================================================================
-- Historico de estagio dos deals — UMA LINHA POR ENTRADA, GRAVADA POR TRIGGER
-- ============================================================================
-- POR QUE EXISTE
--
-- O Dashboard nao tem leads perdidos, tempo medio de fechamento nem funil com
-- tempo por etapa, e os Relatorios dependem do mesmo dado: nao existe registro
-- de QUANDO o deal entrou em cada estagio. `deals.stage_id` guarda so o estagio
-- corrente, e `updated_at` e a ultima escrita de QUALQUER coluna — trocar o
-- titulo mexe nela. Nenhum dos dois responde "quanto tempo ficou em Proposta".
--
-- ----------------------------------------------------------------------------
-- POR QUE TRIGGER, E NAO CADA ESCRITOR GRAVANDO
-- ----------------------------------------------------------------------------
-- `stage_id` tem SEIS escritores, e um deles decide a questao:
--
--   analyze-conversation/index.ts:629   IA, roda com service_role
--   nina-orchestrator/index.ts:1301     IA, roda com service_role
--   api.ts:1576  moveDealStage          arrasto no Kanban
--   api.ts:1599  markDealWon            + won_at
--   api.ts:1613  markDealLost           + lost_at + lost_reason
--   api.ts:1421  UPDATE EM CONJUNTO     move TODOS os deals de um estagio
--                                       quando a coluna e apagada
--   api.ts:1483  createDeal             INSERT: a entrada no primeiro estagio
--
-- O de :1421 e o argumento fechado: e UMA statement para N linhas
-- (`.eq('stage_id', id)`, sem `.eq('id', ...)`), e escritor-a-escritor teria de
-- lembrar de expandir aquilo em N registros a mao. `FOR EACH ROW` resolve sem
-- ninguem lembrar de nada, e e o que garante que ESCRITOR NOVO NAO ESQUECE.
--
-- Vale tambem para os dois caminhos de IA, que rodam com **service_role e
-- portanto BYPASSAM RLS**: a trigger e no banco, abaixo do ponto onde o bypass
-- acontece, entao ela registra igual. Escritor-a-escritor deixaria buraco
-- exatamente ali, que e onde o dado mais se move sozinho.
--
-- E foi a trigger que permitiu NAO TOCAR `analyze-conversation`, o orquestrador
-- e o `api.ts` neste passo. Zero linha de aplicacao mudou.
--
-- ----------------------------------------------------------------------------
-- TABELA, E NAO COLUNA `deals.stage_entered_at`
-- ----------------------------------------------------------------------------
-- A coluna responderia so "ha quanto tempo esta no estagio ATUAL" — o funil com
-- tempo por etapa exige a serie inteira. E, com esta tabela existindo, a coluna
-- passaria a ser um SEGUNDO ESCRITOR da mesma verdade, que e a armadilha
-- declarada deste projeto. Ela nao foi criada de proposito.
--
-- `nina_stage_decision_log` TAMBEM NAO SERVE, e vale dizer por que para nao ser
-- reaproveitada por engano: 42 linhas, 13 com `moved = true`, escrita so por
-- `analyze-conversation:684-687`. E log de DECISAO DA IA, nao de entrada em
-- estagio — todo arrasto manual nao deixa linha nela. Metrica construida ali
-- teria buraco exatamente onde a pessoa mexeu.
--
-- ----------------------------------------------------------------------------
-- `tenant_id NOT NULL` AQUI, E FALHA ALTA QUANDO O DEAL NAO TEM DONO
-- ----------------------------------------------------------------------------
-- `deals.tenant_id` e NULLABLE por heranca do modelo antigo (os 40 deals de
-- hoje estao todos preenchidos). Copiar um nulo para ca criaria linha de
-- historico SEM DONO, contra a regra mais importante do projeto — entao a
-- trigger levanta excecao em vez de gravar orfa.
--
-- CONSEQUENCIA DECLARADA, aprovada antes de escrever: um INSERT em `deals` sem
-- `tenant_id` passa a FALHAR onde hoje passa calado. Quem preenche a coluna no
-- caminho normal e o `trg_set_tenant_id` (BEFORE INSERT,
-- `set_tenant_id_from_user` -> `current_tenant_id(auth.uid())`); ele deixa nulo
-- quando nao ha `auth.uid()`, ou seja em escrita por service_role sem usuario.
-- E justamente esse caso que passa a doer, e doer e o objetivo: hoje ele grava
-- deal que nenhuma tela mostra, porque toda leitura filtra por tenant.
--
-- ----------------------------------------------------------------------------
-- SEM FK NOS DOIS `stage_id`, E ISSO E ESCOLHA
-- ----------------------------------------------------------------------------
-- `api.ts:1400-1425` APAGA estagio: move os deals para outro e deleta a linha
-- de `pipeline_stages`. Esse move gera historico cujo `from_stage_id` aponta
-- para um estagio que deixa de existir segundos depois — nao e caso hipotetico,
-- e o caminho normal da tela de configuracao do pipeline.
--
--   FK com RESTRICT  faria o DELETE do estagio FALHAR por causa do historico.
--   FK com SET NULL  apagaria justamente o dado que da significado a linha.
--   sem FK           ESCOLHIDA: a linha sobrevive, com o id preservado.
--
-- O preco: o id pode nao ter mais nome para onde apontar, e um relatorio que
-- junte com `pipeline_stages` vai ver estagio ausente. Guardar o NOME do
-- estagio no momento da transicao e o que resolveria de vez; fica registrado
-- como divida, nao feito aqui.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.deal_stage_history (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id       uuid NOT NULL REFERENCES public.deals(id) ON DELETE CASCADE,
  -- NOT NULL: ver o bloco acima. A trigger falha antes de chegar aqui, mas a
  -- coluna tambem recusa — duas trancas, porque a de dentro e a que vale se
  -- alguem inserir por SQL sem passar pela trigger.
  tenant_id     uuid NOT NULL,
  -- NULL no `from` significa "primeira entrada", nao "veio de estagio nenhum
  -- por erro": e o INSERT do deal, e o unico caso em que nao havia estagio
  -- anterior. O backfill tambem usa NULL, por nao saber de onde veio.
  from_stage_id uuid,
  to_stage_id   uuid NOT NULL,
  entered_at    timestamptz NOT NULL DEFAULT now(),
  -- Conjunto FECHADO de propósito: origem nova exige migration, e e assim que
  -- se evita `source` virar campo de texto livre com tres grafias do mesmo
  -- valor. O que cada um significa esta no COMMENT da coluna.
  source        text NOT NULL CHECK (source IN (
                  'criacao', 'automacao', 'usuario', 'desconhecido', 'backfill_inferido'
                ))
);

-- A ordem das colunas e a das perguntas: sempre por tenant, quase sempre de um
-- deal, e o `entered_at` no fim porque e por ele que se ordena a serie para
-- diferenciar linhas consecutivas. Nao e UNIQUE: dois deals podem entrar no
-- mesmo estagio no mesmo instante (o UPDATE em conjunto de api.ts:1421 faz
-- exatamente isso, com N linhas no mesmo `now()`), e o backfill grava uma linha
-- por deal com o `created_at` de cada um.
CREATE INDEX IF NOT EXISTS deal_stage_history_tenant_deal_entered_idx
  ON public.deal_stage_history (tenant_id, deal_id, entered_at);

ALTER TABLE public.deal_stage_history ENABLE ROW LEVEL SECURITY;

-- LEITURA para membro do tenant, na mesma forma da policy de `deals`
-- ("Members manage tenant deals" = `is_tenant_member(tenant_id)`).
--
-- E SO SELECT. Nao existe policy de INSERT, UPDATE ou DELETE para usuario
-- nenhum: quem escreve e a trigger, que e SECURITY DEFINER e por isso nao
-- depende de policy. Historico que o cliente pudesse editar nao seria
-- historico, e a ausencia da policy e o que impede — nao o front nao ter tela
-- para isso.
DROP POLICY IF EXISTS "Members read tenant deal_stage_history" ON public.deal_stage_history;
CREATE POLICY "Members read tenant deal_stage_history"
  ON public.deal_stage_history
  FOR SELECT
  USING (public.is_tenant_member(tenant_id));

COMMENT ON TABLE public.deal_stage_history IS
  'Uma linha por ENTRADA de um deal em um estagio, gravada pela trigger trg_deal_stage_history (AFTER INSERT OR UPDATE OF stage_id ON deals). DURACAO EM UM ESTAGIO = diferenca entre linhas consecutivas do MESMO deal, ordenadas por entered_at: a linha corrente (a mais recente) nao tem fim e a duracao dela e now() - entered_at. Ninguem escreve aqui pela aplicacao: nao ha policy de INSERT/UPDATE/DELETE. Os dois stage_id NAO tem FK de proposito, porque apagar um estagio no pipeline (api.ts:1400-1425) apagaria ou bloquearia historico; o id fica preservado e pode nao ter mais nome em pipeline_stages. GANHO E PERDIDO NAO SAO DAQUI: deals.won_at e deals.lost_at ja existiam antes desta tabela e continuam sendo a fonte deles — mas sao ESTADO CORRENTE, anulados quando o deal e reaberto (api.ts:1577-1580), enquanto esta tabela guarda a passagem por Ganho/Perdido para sempre.';

COMMENT ON COLUMN public.deal_stage_history.source IS
  'Quem causou a entrada, no maior detalhe que o banco alcanca sem que os escritores tenham de colaborar: criacao = INSERT do deal (primeira entrada); automacao = UPDATE por service_role, ou seja analyze-conversation OU nina-orchestrator — OS DOIS SAO INDISTINGUIVEIS AQUI, porque chegam com o mesmo papel e nada no request os separa; usuario = UPDATE por usuario autenticado (arrasto no Kanban, markDealWon, markDealLost); desconhecido = sem claim de papel legivel, o que inclui SQL direto e psql; backfill_inferido = semeado por esta migration e NAO MEDIDO — ver o COMMENT da tabela. Separar as duas functions exigiria cada uma declarar sua origem, o que e mudanca nelas.';

COMMENT ON COLUMN public.deal_stage_history.entered_at IS
  'Quando o deal ENTROU neste estagio. Nao ha coluna de saida: a saida e o entered_at da linha seguinte do mesmo deal, e a ultima linha e a estadia em curso. Uma coluna exited_at seria um segundo escritor do mesmo instante, com as duas podendo discordar.';

-- ============================================================================
-- A TRIGGER
-- ============================================================================
CREATE OR REPLACE FUNCTION public.registrar_entrada_em_estagio()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_claims text;
  v_role   text;
  v_source text;
BEGIN
  -- ORFA NAO ENTRA. Excecao, e nao um `RETURN NULL` silencioso: linha de deal
  -- sem tenant e o bug, e engolir aqui deixaria o bug vivo e o historico
  -- incompleto ao mesmo tempo.
  IF NEW.tenant_id IS NULL THEN
    RAISE EXCEPTION
      'deal % sem tenant_id: historico de estagio nao pode nascer sem dono', NEW.id
      USING ERRCODE = '23502',
            HINT = 'deals.tenant_id e NULLABLE por heranca do modelo antigo; preencha no INSERT ou garanta auth.uid() para o trg_set_tenant_id resolver';
  END IF;

  -- `UPDATE OF stage_id` dispara quando a coluna esta na STATEMENT, mesmo que o
  -- valor seja o mesmo — e `moveDealStage` sempre a inclui. Arrastar o card de
  -- volta para a coluna onde ele ja estava nao e transicao, e gravar aqui
  -- inflaria a contagem de passagens com movimento que nao houve.
  IF TG_OP = 'UPDATE' AND NEW.stage_id IS NOT DISTINCT FROM OLD.stage_id THEN
    RETURN NULL;
  END IF;

  -- PAPEL DO CHAMADOR — o mais fino que da sem tocar os escritores.
  --
  -- Le `request.jwt.claims`, o GUC que o PostgREST define por requisicao, e NAO
  -- `current_user`: dentro de uma funcao SECURITY DEFINER `current_user` e o
  -- DONO da funcao, nao quem chamou, e usar aquilo daria sempre a mesma
  -- resposta errada. `current_setting('role')` fica como segundo sinal para o
  -- caso de o claim nao vir legivel (chave de servico em formato nao-JWT, por
  -- exemplo). Sem nenhum dos dois, `desconhecido` — que e uma resposta honesta
  -- e nao um palpite.
  v_claims := nullif(current_setting('request.jwt.claims', true), '');
  IF v_claims IS NOT NULL THEN
    BEGIN
      v_role := v_claims::jsonb ->> 'role';
    EXCEPTION WHEN others THEN
      v_role := NULL;
    END;
  END IF;

  IF v_role IS NULL THEN
    v_role := nullif(current_setting('role', true), '');
    IF v_role = 'none' THEN
      v_role := NULL;
    END IF;
  END IF;

  v_source := CASE
    WHEN TG_OP = 'INSERT'          THEN 'criacao'
    WHEN v_role = 'service_role'   THEN 'automacao'
    WHEN v_role = 'authenticated'  THEN 'usuario'
    ELSE 'desconhecido'
  END;

  INSERT INTO public.deal_stage_history
    (deal_id, tenant_id, from_stage_id, to_stage_id, entered_at, source)
  VALUES
    (NEW.id,
     NEW.tenant_id,
     -- No INSERT nao havia estagio anterior; no UPDATE, o `OLD` e a verdade de
     -- onde saiu, e e por isso que a trigger e FOR EACH ROW e nao STATEMENT.
     CASE WHEN TG_OP = 'UPDATE' THEN OLD.stage_id ELSE NULL END,
     NEW.stage_id,
     now(),
     v_source);

  RETURN NULL;  -- AFTER trigger: o retorno e ignorado.
END;
$$;

COMMENT ON FUNCTION public.registrar_entrada_em_estagio() IS
  'Grava uma linha em deal_stage_history a cada entrada de deal em estagio. AFTER, e nao BEFORE: so registra o que de fato foi gravado em deals. FOR EACH ROW porque o UPDATE em conjunto de api.ts:1421 move N deals numa statement e cada um precisa da propria linha, com o proprio OLD.stage_id. Levanta 23502 quando o deal nao tem tenant_id, em vez de gravar linha orfa.';

-- AFTER, para nao registrar o que ainda pode falhar. `UPDATE OF stage_id`
-- limita o disparo a statements que mencionam a coluna — as outras escritas em
-- `deals` (titulo, valor, owner) nao pagam nada por isto existir.
DROP TRIGGER IF EXISTS trg_deal_stage_history ON public.deals;
CREATE TRIGGER trg_deal_stage_history
  AFTER INSERT OR UPDATE OF stage_id ON public.deals
  FOR EACH ROW
  EXECUTE FUNCTION public.registrar_entrada_em_estagio();

-- ============================================================================
-- BACKFILL — UMA LINHA POR DEAL, E ELA E INFERIDA
-- ============================================================================
-- O QUE DA PARA SABER dos deals que ja existem: para os que NUNCA mudaram de
-- estagio, `created_at` E a entrada no estagio atual, e isso e verdade. Para os
-- que mudaram — 34 dos 40 em 10/09 — nao ha de onde tirar a data: `updated_at`
-- e a ultima escrita de qualquer coluna, e `created_at` e a criacao do deal,
-- nao a entrada no estagio onde ele esta. `nina_stage_decision_log` tem
-- timestamp real de 13 movimentos, de 20 deals — nem todos, e so os da IA.
--
-- ENTAO: uma linha por deal, `entered_at = created_at`, marcada
-- `backfill_inferido`. Nenhum relatorio pode apresentar isso como medicao, e o
-- valor do `source` e o que impede — quem escrever a tela filtra por ele.
--
-- `WHERE tenant_id IS NOT NULL` porque a coluna admite nulo: em producao pode
-- haver linha sem dono, e ela nao pode virar historico orfao. Deal nesse estado
-- fica sem linha de backfill e ganha historico na primeira mudanca real — que
-- vai FALHAR pela trigger, o que e o comportamento desejado e nao um efeito
-- colateral.
--
-- `NOT EXISTS` em vez de `ON CONFLICT`: nao ha unique para conflitar (e nao
-- deve haver, ver o comentario do indice), e rodar esta migration duas vezes
-- nao pode duplicar a semente.
INSERT INTO public.deal_stage_history
  (deal_id, tenant_id, from_stage_id, to_stage_id, entered_at, source)
SELECT
  d.id,
  d.tenant_id,
  NULL,
  d.stage_id,
  d.created_at,
  'backfill_inferido'
FROM public.deals d
WHERE d.tenant_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public.deal_stage_history h
    WHERE h.deal_id = d.id
      AND h.source = 'backfill_inferido'
  );
