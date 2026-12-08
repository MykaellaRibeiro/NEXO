-- ============================================================================
-- Log de decisão de estágio da Nina — tornar auditável o que hoje só existe
-- no log da edge function, que expira
-- ============================================================================
-- POR QUE ESTA TABELA EXISTE
--
-- O `analyze-conversation` decide, a cada análise plena, para qual estágio o
-- deal deveria ir. A decisão sai em `stage_result` no corpo da resposta
-- (analyze-conversation:558) e em `console.log` — e mais nada. O chamador
-- (nina-orchestrator) dispara a function por `waitUntil` e descarta o corpo.
-- Resultado medido em 29/08: um card ficou em "Novos Leads" por duas mensagens
-- e NÃO havia como saber depois se o modelo:
--
--   (a) chamou `determine_deal_stage` com confiança 68 (abaixo do gate de 70,
--       analyze-conversation:530), ou
--   (b) simplesmente não chamou a tool — a chamada não manda `tool_choice`
--       (analyze-conversation:371), então a tool é opcional.
--
-- Os dois casos produzem o MESMO silêncio no banco. Esta tabela separa os dois
-- por construção: em (a) `confidence` vem preenchido; em (b) `confidence` e
-- `suggested_stage_id` são NULL e `outcome` = 'tool_nao_chamada'.
--
-- ISTO NÃO CONSERTA A DECISÃO. O gate de 70 sobre uma confiança auto-declarada
-- continua igual, e `tool_choice` continua fora (forçar `determine_deal_stage`
-- mataria `update_memory_insights` na mesma resposta). O que muda é só poder
-- responder "por que esse card não moveu?" depois que o log da function
-- expirou.
--
-- FORMA: é a convenção que o repo já tem para diagnóstico — `zapi_webhook_log`
-- e `meta_leadgen_webhook_log` (20260828190000:130-151): tabela própria,
-- `outcome` de vocabulário fechado, timestamp e índice. Não é caminho novo.
--
-- POR QUE NÃO É COLUNA EM `contacts.client_memory`, que seria o lugar óbvio:
--   - `update_client_memory` substitui o jsonb INTEIRO (analyze-conversation:108
--     e :505). Histórico de decisão ali é sobrescrevível por desenho.
--   - `client_memory` é por CONTATO. A pergunta do diagnóstico é por EVENTO no
--     tempo ("o que foi decidido na interação 3 daquela conversa").
--   - `client_memory` entra no prompt do modelo (processPromptTemplate). Dado
--     de auditoria ali vira contexto poluído, pago em token a cada turno.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.nina_stage_decision_log (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- `tenant_id` é NOT NULL, ao contrário do `meta_leadgen_webhook_log`. Lá a
  -- linha órfã existe justamente porque não houve tenant; aqui a function já
  -- aborta sem tenant resolvido (analyze-conversation:141-146), então uma linha
  -- deste log sem tenant seria linha que não deveria ter sido escrita.
  tenant_id          uuid NOT NULL,

  contact_id         uuid NOT NULL,
  conversation_id    uuid NOT NULL,

  -- NULL quando o contato não tem deal: a análise roda, decide, e não há card
  -- para mover. É um `outcome` distinto, não um erro.
  deal_id            uuid,

  -- Qual passada da cadência produziu esta linha. A cadência da análise plena é
  -- 1, 3, 5, 10, 15... (analyze-conversation:76-81), então a AUSÊNCIA de uma
  -- interação aqui é informação: a 2 e a 4 nunca geram linha porque nem chegam
  -- a avaliar estágio (retornam no update básico, :114).
  interaction_count  integer,

  -- Onde o card ESTAVA quando a decisão foi tomada. Sem isto, "sugeriu
  -- Qualificação" não diz se era avanço, recuo ou repetição.
  from_stage_id      uuid,

  -- NULL = a tool `determine_deal_stage` não foi chamada. É metade do achado
  -- que originou esta tabela; ver `outcome`.
  suggested_stage_id uuid,

  -- 0-100, auto-declarada pelo modelo (analyze-conversation:310). NULL quando
  -- não houve tool call. É a OUTRA metade: `confidence = 68` e
  -- `confidence IS NULL` são fatos diferentes que antes eram o mesmo silêncio.
  confidence         integer,

  reasoning          text,

  moved              boolean NOT NULL,

  -- VOCABULÁRIO FECHADO, e fechado no banco. Um `outcome` livre viraria três
  -- grafias do mesmo motivo em duas semanas, e aí o log responde "não sei" com
  -- mais passos. Se um motivo novo aparecer, ele entra por migration — o que é
  -- exatamente a revisão que se quer ter.
  --
  --   movido               UPDATE aplicado; confiança > 70 e estágio diferente.
  --   confianca_baixa      tool chamada, `confidence` <= 70. O 68 fica gravado.
  --   tool_nao_chamada     modelo não chamou `determine_deal_stage`.
  --   mesmo_estagio        sugeriu o estágio em que o card já estava.
  --   guarda_status_human  conversa já do vendedor; sugestão ignorada de
  --                        propósito (analyze-conversation:525).
  --   sem_estagio_elegivel tenant sem estágio is_ai_managed com
  --                        ai_trigger_criteria (analyze-conversation:156-177).
  --   sem_deal             contato sem deal para mover.
  outcome            text NOT NULL CHECK (outcome IN (
                       'movido',
                       'confianca_baixa',
                       'tool_nao_chamada',
                       'mesmo_estagio',
                       'guarda_status_human',
                       'sem_estagio_elegivel',
                       'sem_deal'
                     )),

  created_at         timestamptz NOT NULL DEFAULT now()
);

-- SEM FOREIGN KEY, de propósito — e a razão não é preguiça. Log de auditoria
-- que some quando o deal é apagado não audita nada, e FK com CASCADE faria
-- exatamente isso. FK sem CASCADE seria pior: passaria a IMPEDIR o apagamento
-- de um deal por causa de uma linha de diagnóstico. Os ids ficam como uuid solto
-- e a junção é por conta de quem consulta. Mesmo desenho do
-- `meta_leadgen_webhook_log`.

-- A pergunta é sempre "por que ESTE card não moveu", do mais recente para o mais
-- antigo. Por contato, porque é o que o depurador tem em mãos quando alguém
-- reclama de um lead específico.
CREATE INDEX IF NOT EXISTS idx_nina_stage_decision_contact_created
  ON public.nina_stage_decision_log (contact_id, created_at DESC);

-- A segunda pergunta é agregada e por cliente: "quantas vezes a tool não foi
-- chamada neste tenant". É ela que vai decidir, com número em vez de palpite, se
-- vale forçar `tool_choice`.
CREATE INDEX IF NOT EXISTS idx_nina_stage_decision_tenant_outcome
  ON public.nina_stage_decision_log (tenant_id, outcome, created_at DESC);

-- ----------------------------------------------------------------------------
-- PRIVILÉGIOS — o REVOKE aqui não é cerimônia
-- ----------------------------------------------------------------------------
-- 20260819170000:73-74 tem `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL
-- ON TABLES TO authenticated, service_role`. Ou seja: esta tabela NASCE legível
-- e gravável por `authenticated`, sem ninguém ter escrito isso. Criar a tabela
-- e parar aqui deixaria qualquer usuário logado lendo o `reasoning` do modelo
-- sobre leads de QUALQUER tenant — porque sem policy, RLS habilitada nega tudo,
-- mas o REVOKE é o que garante que não há caminho mesmo se uma policy
-- permissiva aparecer depois por engano.
REVOKE ALL ON public.nina_stage_decision_log FROM authenticated;
REVOKE ALL ON public.nina_stage_decision_log FROM anon;
REVOKE ALL ON public.nina_stage_decision_log FROM PUBLIC;

-- Quem escreve é a edge function, com `service_role`.
--
-- ATENÇÃO AO QUE ESTE GRANT **NÃO** FAZ: ele não restringe `service_role` a
-- SELECT+INSERT. O `ALTER DEFAULT PRIVILEGES` de 20260819170000:73-74 já dá ALL
-- a `service_role` no instante em que a tabela é criada, e GRANT é aditivo —
-- depois desta linha o papel continua com os sete privilégios, não com dois.
-- A linha fica por ser declaração de intenção legível (é isto que a function
-- usa), não por ser controle de acesso.
--
-- E não há REVOKE para apertar isso, de propósito: `service_role` bypassa RLS
-- por definição, então uma restrição de privilégio nele seria cadeado em porta
-- sem parede — pior que nenhum, porque quem lesse acreditaria nela.
GRANT SELECT, INSERT ON public.nina_stage_decision_log TO service_role;

-- RLS habilitada e SEM POLICY. Não é esquecimento: é o estado final desejado
-- por enquanto. `service_role` bypassa RLS e continua escrevendo; qualquer
-- outro papel casa zero policies e lê zero linhas. Leitura é depuração por SQL
-- até alguém pedir tela — e no dia em que pedir, a policy que entrar terá que
-- filtrar por `tenant_id`, como toda leitura deste banco.
ALTER TABLE public.nina_stage_decision_log ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.nina_stage_decision_log IS
  'Auditoria da decisão de estágio do analyze-conversation. Uma linha por análise plena. Escrita só por service_role; sem policy — leitura por SQL. `confidence IS NULL` + outcome=tool_nao_chamada distingue "modelo não chamou a tool" de "confiança baixa".';