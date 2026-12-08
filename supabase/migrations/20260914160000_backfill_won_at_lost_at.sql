-- ============================================================================
-- BACKFILL de `won_at` / `lost_at` nos deals que ja estao em Ganho / Perdido
-- ============================================================================
-- POR QUE EXISTE
--
-- `api.moveDealStage` gravava so `stage_id` ao arrastar o card. Deal arrastado
-- para Ganho ficava com `won_at` NULO, e o Dashboard conta por essa data — a
-- venda estava na coluna certa na tela e ausente do KPI. O botao "marcar como
-- ganho" (`markDealWon`) sempre gravou a data, entao o MESMO deal contava ou nao
-- dependendo de por onde a pessoa passou.
--
-- O arrasto foi corrigido no mesmo passo (api.ts: destino terminal delega para
-- markDealWon/markDealLost). Esta migration cuida do que ja estava parado: em
-- 14/09/2026, 3 deals em Ganho com `won_at` nulo e nenhum em Perdido.
--
-- ----------------------------------------------------------------------------
-- DE ONDE SAI A DATA, E POR QUE NAO E `updated_at` NEM `now()`
-- ----------------------------------------------------------------------------
-- A data vem de `deal_stage_history`: o `entered_at` da entrada no estagio em que
-- o deal esta HOJE. E a unica fonte que responde "quando virou Ganho".
--
--   `updated_at` NAO serve — e a ultima escrita de QUALQUER coluna do deal
--   (20260910180000:9-10). Trocar o titulo do card mexe nela.
--
--   `now()` NAO serve — jogaria uma venda de setembro no KPI de hoje. O numero
--   ficaria "preenchido" e errado, que e pior que nulo: nulo alguem investiga.
--
-- Quando ha mais de uma entrada no mesmo estagio (o deal saiu e voltou), vale a
-- MAIS RECENTE: e a estadia em curso, a que o `stage_id` de hoje representa.
--
-- ----------------------------------------------------------------------------
-- UMA DAS TRES DATAS E INFERIDA, E ISSO PRECISA FICAR ESCRITO
-- ----------------------------------------------------------------------------
-- O deal `00000000-0000-4000-8000-000000000007` ("Pessoa B", tenant
-- `id-41`) e anterior ao historico, que so existe desde 10/09. A unica linha
-- que ele tem em `deal_stage_history` e a SEMENTE daquela migration
-- (`source = 'backfill_inferido'`), cujo `entered_at` e o `created_at` do deal
-- (04/09) — a criacao do deal, NAO a entrada em Ganho. A propria migration que a
-- criou diz que aquilo e inferencia e nao medicao (20260910180000:244-246).
--
-- Carimbamos assim mesmo, e a decisao foi tomada com o dado na mesa: uma data
-- aproximada NO PASSADO mantem a venda no mes em que ela de fato aconteceu, e o
-- erro possivel e de dias dentro do mesmo mes. `now()` erraria de semanas e
-- moveria a venda de mes. Quem for construir relatorio fino de tempo-ate-ganho
-- pode reconhecer o caso: e o deal cuja linha de historico tem
-- `source = 'backfill_inferido'`.
--
-- Os outros dois deals (tenant id-13) tem linha real, `source = 'usuario'`,
-- gravada pela trigger no arrasto de 14/09 — para eles a data e medicao.
--
-- ----------------------------------------------------------------------------
-- O QUE ESTA MIGRATION NAO FAZ
-- ----------------------------------------------------------------------------
-- NAO toca `deals.stage` (a coluna textual). Ela tem quatro vocabularios vivos no
-- banco e NENHUM leitor no `src/` — escrever nela aqui seria inventar um quinto
-- sem ninguem para ler. O que o Dashboard le e `won_at`/`lost_at`.
--
-- NAO inventa `lost_reason`. Deal perdido sem motivo continua sem motivo.
--
-- NAO alcanca deal com `tenant_id` nulo: ele nao tem semente de historico
-- (20260910180000:248-252) e tambem nao aparece em tela nenhuma, que e filtrada
-- por tenant. Fica como esta, visivelmente nulo.
--
-- ----------------------------------------------------------------------------
-- IDEMPOTENTE
-- ----------------------------------------------------------------------------
-- `WHERE won_at IS NULL` — rodar duas vezes nao reescreve data ja gravada, e nao
-- sobrescreve o que o `markDealWon` gravou depois. Producao vai ser montada a
-- partir destas migrations e ali a tabela nasce vazia: os dois UPDATEs nao casam
-- linha nenhuma e a migration passa em silencio, como deve.
--
-- O escopo de tenant esta em `h.tenant_id = d.tenant_id` alem do `deal_id`: o id
-- ja seria suficiente, mas repetir o tenant e a disciplina do projeto e o que
-- garante que uma linha de historico de outro cliente nunca vire a data deste.

-- Subquery correlacionada no SET, e nao `FROM LATERAL`: num UPDATE a tabela alvo
-- NAO esta em escopo para itens do FROM, entao o LATERAL nao pode enxergar `d`
-- (42P10). O ultimo EXISTS nao e redundante — sem ele, deal sem linha de
-- historico receberia `won_at = NULL` sobre NULL: escrita a toa, e a contagem de
-- linhas afetadas deixaria de dizer quantas datas foram de fato gravadas.

-- GANHO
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
WHERE d.won_at IS NULL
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

-- PERDIDO — mesma regra. Hoje nao casa nenhuma linha (nenhum deal em Perdido),
-- e esta aqui porque o proximo deal perdido antes do deploy do arrasto cairia
-- exatamente neste buraco.
UPDATE public.deals d
SET lost_at = (
  SELECT h.entered_at
  FROM public.deal_stage_history h
  WHERE h.deal_id = d.id
    AND h.tenant_id = d.tenant_id
    AND h.to_stage_id = d.stage_id
  ORDER BY h.entered_at DESC
  LIMIT 1
)
WHERE d.lost_at IS NULL
  AND d.tenant_id IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM public.pipeline_stages ps
    WHERE ps.id = d.stage_id
      AND ps.tenant_id = d.tenant_id
      AND ps.is_system = true
      AND lower(ps.title) = 'perdido'
  )
  AND EXISTS (
    SELECT 1
    FROM public.deal_stage_history h
    WHERE h.deal_id = d.id
      AND h.tenant_id = d.tenant_id
      AND h.to_stage_id = d.stage_id
  );
