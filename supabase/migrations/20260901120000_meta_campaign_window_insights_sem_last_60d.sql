-- ============================================================================
-- `last_60d` sai: cinco janelas. E a armadilha do dia corrente, por escrito.
-- ============================================================================
-- POR QUE SAI
--
-- MEDIDO na primeira rodada real (01/09, conta act_556822737143106): das seis
-- janelas, cinco gravaram e `last_60d` respondeu **HTTP 400, error_code 100,
-- OAuthException** — o código de PARÂMETRO INVÁLIDO, não de permissão nem de
-- limite. As outras cinco passaram na mesma rodada, com o mesmo token e a mesma
-- conta, inclusive as menos triviais (`maximum` e `last_14d`). O enum de
-- `date_preset` da Meta pula de `last_30d` para `last_90d`: existe `last_28d`,
-- não existe `last_60d`.
--
-- A ALTERNATIVA FOI RECUSADA, e o motivo é invariante do projeto: dava para
-- pedir 60 dias com `time_range={since,until}`, que o endpoint aceita — mas isso
-- obrigaria a sync a CALCULAR uma data, e fuso horário neste projeto vem da
-- config do workspace, nunca do servidor. A Edge Function roda em UTC, então
-- "60 dias atrás" calculado nela é exatamente o que o invariante proíbe. Não
-- vale quebrar isso por uma janela intermediária; se 60 dias fizer falta, ele
-- vem junto com a série diária, que já vai precisar tratar fuso de qualquer jeito.
--
-- O vão 30 -> 90 passa a ser o que a Meta oferece, e não uma escolha nossa.
--
-- POR QUE MIGRATION NOVA E NÃO EDITAR A 20260831160000: aquela JÁ RODOU no banco
-- de construção. Editar migration aplicada faz o arquivo e o banco contarem
-- histórias diferentes, e produção é montada desta cadeia — o que não estiver
-- aqui não existe lá.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Linhas de `last_60d`, se houver
-- ----------------------------------------------------------------------------
-- No banco de construção são ZERO (conferido antes de escrever): a janela falhou
-- na chamada, então nunca gravou. O DELETE não é para cá — é para PRODUÇÃO e
-- para qualquer banco que tenha rodado a versão de seis janelas com sucesso
-- parcial. `ADD CONSTRAINT` valida as linhas existentes: uma única linha de
-- `last_60d` faria esta migration abortar, e o deploy pararia num erro que não
-- se parece com o motivo.
--
-- Deletar aqui é legítimo e não contradiz o "a sync não deleta": aquela regra
-- protege dado que a Meta ainda reconhece. Uma linha de `last_60d` é de um
-- preset que a Graph RECUSA — ela não pode mais ser atualizada por rodada
-- nenhuma, e ficaria congelada para sempre sendo lida como janela válida.
DELETE FROM public.meta_campaign_window_insights
 WHERE date_preset = 'last_60d';

-- ----------------------------------------------------------------------------
-- 2. O CHECK passa a listar cinco
-- ----------------------------------------------------------------------------
-- DROP + ADD, e não um CHECK novo ao lado: dois CHECKs sobre a mesma coluna
-- valeriam em AND, e o antigo continuaria ACEITANDO `last_60d` sem que o novo
-- pudesse impedir nada de fato — o efeito seria nulo e pareceria feito.
ALTER TABLE public.meta_campaign_window_insights
  DROP CONSTRAINT IF EXISTS meta_campaign_window_insights_date_preset_check;

ALTER TABLE public.meta_campaign_window_insights
  ADD CONSTRAINT meta_campaign_window_insights_date_preset_check
  CHECK (date_preset IN ('last_7d', 'last_14d', 'last_30d', 'last_90d', 'maximum'));

-- ----------------------------------------------------------------------------
-- 3. O cabeçalho da tabela, reescrito
-- ----------------------------------------------------------------------------
-- Mesmo conteúdo de 20260831160000 com duas mudanças: cinco janelas em vez de
-- seis, e a ARMADILHA DO DIA CORRENTE, que a primeira rodada real revelou e que
-- não estava escrita em lugar nenhum.
COMMENT ON TABLE public.meta_campaign_window_insights IS
$c$Totais de insight por (campanha, janela) para as cinco janelas fixas — last_7d, last_14d, last_30d, last_90d, maximum — escritos só pela Edge Function meta-ads-sync (service_role). Upsert por (tenant_id, ad_account_id, campaign_id, date_preset); nada é deletado pela sync.

>>> ANTES DE LER ESTA TABELA NUMA TELA, LEIA ISTO. <<<

CORRENTE = as linhas cujo synced_at é o MÁXIMO daquela janela. Toda rodada bem-sucedida carimba o MESMO synced_at em tudo que escreveu, então "linha da rodada atual" é synced_at igual ao máximo da janela. Sem esse filtro a tela mostra período que já passou: campanha sem veiculação na janela NÃO VEM da Meta (medido: last_7d devolveu 3 de 15 campanhas), a sync não deleta, e a linha da rodada anterior persiste com o gasto de então.

TRÊS ESTADOS, e eles significam coisas diferentes:
  1. SEM LINHA CORRENTE (ausente, ou com carimbo mais velho que o máximo da janela) = a campanha não veiculou nesse período. Não é zero: é ausência de veiculação.
  2. leads = 0 = veiculou, e não houve nenhuma ação `lead`. Isto É medição.
  3. leads = NULL = o campo `actions` veio em forma que não sabemos ler. É ausência de LEITURA, não de lead.

>>> ARMADILHA DO DIA CORRENTE — medida na primeira rodada real, 01/09. <<<
Os presets FECHADOS (last_7d, last_14d, last_30d, last_90d) EXCLUEM o dia de hoje: naquela rodada todos terminaram em 2026-08-31. O `maximum` INCLUI: terminou em 2026-09-01. Consequências para quem monta conta na tela:
  * maximum − last_90d NÃO é "tudo antes dos últimos 90 dias" — sobra o dia de hoje dentro do resultado. Qualquer subtração que envolva `maximum` carrega esse dia extra.
  * duas janelas fechadas entre si são seguras, porque compartilham o date_stop.
  * date_start/date_stop de cada linha são a fonte da verdade sobre o período. Confira-os antes de subtrair, em vez de assumir o que o nome do preset sugere — `maximum` muda de significado a cada sync e por campanha (é limitado à vida dela).

FALHA PARCIAL É VISÍVEL AQUI, de propósito: são cinco chamadas à Graph e cada janela grava logo após o próprio fetch. Se uma falhar, as outras ficam corretas e a que falhou mantém a linha anterior com synced_at MAIS VELHO — a idade é por janela porque a linha é por janela. Uma tela que ignore o synced_at apresenta as duas como se tivessem a mesma idade. Foi assim que a `last_60d` apareceu: cinco gravaram, ela voltou 400, e o warning nomeou qual.

SUBTRAÇÃO 14d − 7d (variação vs. período anterior sem série diária): VALIDADA na primeira rodada, na CP10 — 14d cobre 18/08–31/08 e 7d cobre 25/08–31/08, então a diferença é 18/08–24/08, sete dias exatos, sem sobreposição e sem buraco. Vale para spend, impressions, clicks e leads, que são aditivas. CTR/CPC/CPM se recalculam dos componentes subtraídos — subtrair razão de razão dá número sem significado.$c$;