-- ============================================================================
-- BACKFILL de `won_at` para UM deal que entrou em Ganho DEPOIS da migration
-- anterior — e por que existe uma segunda migration em vez de reescrever aquela
-- ============================================================================
-- A 20260914160000 carimbou os deals que estavam em estagio terminal com data
-- nula. Ela rodou as 15:30:35 de 14/09/2026 e, naquele instante, estava certa.
--
-- As 15:47:00 o deal `00000000-0000-4000-8000-000000000008` ("Pessoa D",
-- tenant `id-23`) foi arrastado para Ganho pelo front AINDA COM O BUNDLE
-- ANTIGO — a correcao do `moveDealStage` estava escrita mas nao publicada.
-- Resultado: `stage_id` gravado, `won_at` nulo, 17 minutos depois de o backfill
-- ter passado por ali.
--
-- Editar a migration anterior nao e opcao: ela ja esta no ledger do banco de
-- construcao, e migration aplicada nao se reescreve — producao seria montada com
-- um arquivo que nunca rodou naquela forma. Entao esta aqui, com a sua propria
-- razao de existir escrita.
--
-- ----------------------------------------------------------------------------
-- POR QUE ESTE DEAL MERECIA MIGRATION E NAO ESPERAR O ARRASTO
-- ----------------------------------------------------------------------------
-- Os outros deals com data nula sao do tenant de teste e vao ser corrigidos no
-- proprio Kanban, pelo arrasto ja consertado. Este e de CLIENTE REAL, e o efeito
-- de deixar como esta nao e so sumir do KPI de Ganhos: no grafico de conversoes
-- (Dashboard.tsx:238-240) "em andamento" e definido por `!wonAt && !lostAt`,
-- entao um negocio FECHADO aparece para ela como negocio ABERTO. Omissao vira
-- afirmacao falsa, e ninguem vai arrastar o card dela para consertar.
--
-- ----------------------------------------------------------------------------
-- A DATA E MEDICAO, NAO INFERENCIA
-- ----------------------------------------------------------------------------
-- 15:47:00.617229 e o `entered_at` que a trigger de `deal_stage_history` gravou
-- no momento do arrasto — e o mesmo criterio da migration anterior, e aqui sem a
-- ressalva de inferencia que valeu para o deal `id-04`: esta linha tem
-- `source = 'usuario'` e registra o movimento real.
--
-- ----------------------------------------------------------------------------
-- ESCOPO
-- ----------------------------------------------------------------------------
-- Um deal, por id. `won_at IS NULL` mantem idempotente e impede sobrescrever o
-- que o arrasto corrigido venha a gravar antes desta migration rodar. Os demais
-- predicados (estagio terminal chamado 'ganho' do proprio tenant, e existir linha
-- de historico) repetem a regra da migration anterior: se o deal tiver sido
-- movido para outro lugar nesse meio tempo, nada e escrito.
--
-- Em producao, onde este id nao existe, o UPDATE casa zero linhas e a migration
-- passa em silencio.

UPDATE public.deals d
SET won_at = (
  SELECT h.entered_at
  FROM public.deal_stage_history h
  WHERE h.deal_id = d.id
    AND h.tenant_id = d.tenant_id
    AND h.to_stage_id = d.stage_id
  ORDER BY h.entered_at DESC
  LIMIT 1
)
WHERE d.id = '00000000-0000-4000-8000-000000000008'
  AND d.won_at IS NULL
  AND d.tenant_id IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM public.pipeline_stages ps
    WHERE ps.id = d.stage_id
      AND ps.tenant_id = d.tenant_id
      AND ps.is_system = true
      AND lower(ps.title) = 'ganho'
  )
  AND EXISTS (
    SELECT 1
    FROM public.deal_stage_history h
    WHERE h.deal_id = d.id
      AND h.tenant_id = d.tenant_id
      AND h.to_stage_id = d.stage_id
  );
