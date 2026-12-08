-- ============================================================================
-- b3-fix (2/2) — reconciliacao de `deals.stage_entered_at` com o historico.
--
-- A migration anterior (`20260923020000`) pos o relogio no trigger e com isso
-- fechou o vazamento DALI EM DIANTE. Ela nao reconcilia o
-- passado, e o passado esta errado: enquanto so `move_deal_stage` escrevia a
-- coluna, todo movimento feito pelos outros quatro escritores deixou o relogio
-- parado na etapa ANTERIOR. `deal_stage_history` registrou a entrada certa em
-- todos os casos, porque o trigger sempre rodou para todos — entao o dado exato
-- existe, so nao estava copiado na coluna.
--
-- ----------------------------------------------------------------------------
-- O QUE FOI MEDIDO, ANTES DE ESCREVER ISTO (22/09, banco de construcao)
-- ----------------------------------------------------------------------------
-- 2 deals divergentes em 69, os dois do tenant id-13, os dois ATRASADOS:
--
--   0339226d  coluna 31/08 17:51  |  historico 22/09 15:07  |  21,89 dias
--   a37bd8aa  coluna 10/09 17:07  |  historico 22/09 17:07  |  12,00 dias
--
-- NENHUM ADIANTADO (coluna a frente do historico): isso foi conferido de
-- proposito, porque adiantado NAO seria o mesmo bug — seria a coluna tendo sido
-- escrita por alguem que nao gerou linha de historico, e `max(entered_at)` nao
-- poderia ser a resposta. Todos atrasados e o que autoriza tratar o historico
-- como a verdade e sobrescrever a coluna sem olhar caso a caso.
--
-- Os dois movimentos tem `source = 'usuario'`: e o `moveDealStage` do front,
-- que ainda faz UPDATE direto em `deals` em vez de chamar a RPC. Isso NAO esta
-- consertado aqui — `src/` e caminho vedado neste passo, e a divida esta em
-- docs/NEXO-2.0-PASSO-A-PASSO.md. Depois de `20260923020000` o relogio fica
-- certo mesmo por aquele caminho; o que continua faltando e a validacao de que
-- o estagio e do mesmo tenant do deal, que so a RPC faz.
--
-- ----------------------------------------------------------------------------
-- POR QUE NAO DISPARA O TRIGGER, E O QUE DISPARA
-- ----------------------------------------------------------------------------
-- `trg_deal_stage_history` e `AFTER INSERT OR UPDATE **OF stage_id**`, e este
-- UPDATE nao menciona `stage_id` — entao nao gera linha de historico nenhuma, o
-- que seria exatamente o errado numa reconciliacao (inventar entrada em etapa
-- que nunca houve). Mesma propriedade que evita a recursao em `20260923020000`.
--
-- O que dispara e `update_deals_updated_at` (BEFORE UPDATE, todas as colunas):
-- os deals reconciliados ficam com `updated_at` = agora. Consequencia declarada
-- — `updated_at` ja e "a ultima escrita de QUALQUER coluna" e nenhuma metrica
-- depende dele; foi por isso que `deal_stage_history` precisou existir.
--
-- ----------------------------------------------------------------------------
-- IDEMPOTENTE POR CONSTRUCAO
-- ----------------------------------------------------------------------------
-- O `where ... is distinct from` e o que torna este arquivo repetivel: rodar
-- duas vezes nao acha linha na segunda. E tambem o que impede a migration de
-- tocar deal certo — sem ele, os 67 corretos levariam `updated_at` novo a toa.
-- ============================================================================

update public.deals d
   set stage_entered_at = h.ultima_entrada,
       -- O DADO PASSA A SER EXATO. `estimated` existe para separar medicao de
       -- palpite (`20260922210000`), e `max(entered_at)` e medicao: a linha de
       -- historico foi gravada pelo trigger no instante da transicao. Deixar
       -- `true` aqui faria a tela avisar "inferido" sobre um numero que o banco
       -- sabe com precisao.
       stage_entered_at_estimated = false
  from (
    select deal_id, max(entered_at) as ultima_entrada
      from public.deal_stage_history
     group by deal_id
  ) h
 -- O join com o agregado e o que restringe a "so deals que TEM linha em
 -- deal_stage_history": quem nao tem nao aparece no subselect e fica como esta,
 -- com o `stage_entered_at` que o backfill de 20260922210000 deixou. Nao ha de
 -- onde tirar valor melhor para eles, e zerar seria perder o palpite sem ganhar
 -- medicao.
 where h.deal_id = d.id
   and d.stage_entered_at is distinct from h.ultima_entrada;
