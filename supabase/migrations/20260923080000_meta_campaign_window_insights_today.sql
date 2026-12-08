-- ============================================================================
-- `today` entra: seis janelas. E a primeira delas é ABERTA.
-- ============================================================================
-- POR QUE ENTRA
--
-- O filtro de período do resto do produto (`PeriodFilter.tsx:22-27`) tem "Hoje",
-- e nenhuma das cinco janelas vigentes cobre o dia corrente: os presets FECHADOS
-- (last_7d…last_90d) param no dia ANTERIOR — foi o que a primeira rodada real
-- mediu em 01/09 e está escrito como "armadilha do dia corrente" no COMMENT que
-- a 20260901120000 deixou. Sem `today` a tela de Marketing não tem de onde tirar
-- hoje, e era a única das opções do filtro sem fonte.
--
-- POR QUE ELA CABE ONDE `last_60d` NÃO COUBE, que é a pergunta óbvia: `today` é
-- um valor do ENUM de `date_preset` da Meta, então a Edge Function não calcula
-- data nenhuma para pedi-la. O que derrubou `last_60d` foi exatamente o
-- contrário — ele não existe no enum, e a alternativa (`time_range={since,until}`)
-- obrigaria a sync a CALCULAR uma data rodando em UTC, quando o fuso do projeto
-- vem da config do workspace. Pedir um preset não calcula nada.
--
-- ----------------------------------------------------------------------------
-- QUEM DECIDE ONDE O DIA COMEÇA: A META, NO FUSO DA CONTA DE ANÚNCIOS
-- ----------------------------------------------------------------------------
-- Não é o fuso do workspace e não é o UTC em que a function roda: `date_preset`
-- é resolvido pela Meta no fuso da conta de anúncios (`timezone_name` da conta).
-- Consequência prática, e ela é esperada, não defeito:
--
--   * conta em America/Sao_Paulo lida por um workspace em outro fuso — ou o
--     contrário — vê "hoje" começar em hora diferente da que a tela sugere;
--   * na virada do dia as duas visões divergem por algumas horas, e o número de
--     `today` pode "voltar a zero" antes ou depois da meia-noite de quem olha.
--
-- Isto NÃO é o invariante de fuso sendo quebrado: o invariante proíbe ESTE
-- código calcular hora de parede, e ele continua sem calcular. O que existe é
-- uma segunda autoridade sobre o dia, que é a conta de anúncios, e ela está
-- registrada em docs/NEXO-2.0-PASSO-A-PASSO.md para quem for exibir.
--
-- ----------------------------------------------------------------------------
-- `today` É ABERTA — UMA TERCEIRA CATEGORIA, E O COMMENT SÓ DESCREVIA DUAS
-- ----------------------------------------------------------------------------
-- O cabeçalho vigente separa fechadas (excluem hoje) de `maximum` (inclui hoje).
-- `today` não é nenhuma das duas: ela é SÓ o dia corrente e CRESCE ao longo do
-- dia. O mesmo preset lido de manhã e à noite devolve números diferentes, e
-- nenhum dos dois é o total do dia até o dia acabar.
--
-- Para quem lê numa tela, a consequência é uma só e é grande: `date_stop` de
-- `today` é a data de hoje, o que faz a linha PARECER fechada — ela não é. O que
-- ela afirma é "o acumulado do dia até `synced_at`", e `synced_at` é a hora do
-- último sync, não o fim da janela. Exibir o número sem o horário ao lado é
-- apresentar um parcial como fechado.
--
-- POR QUE MIGRATION NOVA E NÃO EDITAR AS ANTERIORES: 20260831160000 e
-- 20260901120000 JÁ RODARAM no banco de construção. Editar migration aplicada
-- faz o arquivo e o banco contarem histórias diferentes, e produção é montada
-- desta cadeia — o que não estiver aqui não existe lá.
--
-- ORDEM DE APLICAÇÃO — ESTA MIGRATION VAI ANTES DO DEPLOY DA SYNC. O CHECK
-- vigente lista cinco presets e RECUSA `today`. Se a function subir primeiro, a
-- sexta chamada à Graph dá certo e o upsert dela é rejeitado pelo banco: a
-- rodada sai com `upsert_falhou` na janela `today` e as outras cinco gravam
-- normalmente. Não corrompe nada — mas é uma falha evitável, e evitá-la é só a
-- ordem.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. O CHECK passa a listar seis
-- ----------------------------------------------------------------------------
-- DROP + ADD pelo mesmo motivo de 20260901120000:50-52: dois CHECKs sobre a
-- mesma coluna valeriam em AND, e o antigo continuaria RECUSANDO `today` sem que
-- o novo pudesse permitir nada de fato — o efeito seria nulo e pareceria feito.
--
-- Não há DELETE aqui, ao contrário daquela: esta migration ACRESCENTA um valor
-- aceito. Nenhuma linha existente pode violar um CHECK mais permissivo, então o
-- `ADD CONSTRAINT` não tem o que reprovar ao validar a tabela.
ALTER TABLE public.meta_campaign_window_insights
  DROP CONSTRAINT IF EXISTS meta_campaign_window_insights_date_preset_check;

ALTER TABLE public.meta_campaign_window_insights
  ADD CONSTRAINT meta_campaign_window_insights_date_preset_check
  CHECK (date_preset IN ('today', 'last_7d', 'last_14d', 'last_30d', 'last_90d', 'maximum'));

-- ----------------------------------------------------------------------------
-- 2. O cabeçalho da tabela, reescrito
-- ----------------------------------------------------------------------------
-- Mesmo conteúdo de 20260901120000 com três mudanças: seis janelas em vez de
-- cinco, `today` descrita como a terceira categoria na armadilha do dia
-- corrente, e o fuso da conta de anúncios dito por extenso.
COMMENT ON TABLE public.meta_campaign_window_insights IS
$c$Totais de insight por (campanha, janela) para as seis janelas fixas — today, last_7d, last_14d, last_30d, last_90d, maximum — escritos só pela Edge Function meta-ads-sync (service_role). Upsert por (tenant_id, ad_account_id, campaign_id, date_preset); nada é deletado pela sync.

>>> ANTES DE LER ESTA TABELA NUMA TELA, LEIA ISTO. <<<

CORRENTE = as linhas cujo synced_at é o MÁXIMO daquela janela. Toda rodada bem-sucedida carimba o MESMO synced_at em tudo que escreveu, então "linha da rodada atual" é synced_at igual ao máximo da janela. Sem esse filtro a tela mostra período que já passou: campanha sem veiculação na janela NÃO VEM da Meta (medido: last_7d devolveu 3 de 15 campanhas), a sync não deleta, e a linha da rodada anterior persiste com o gasto de então.

TRÊS ESTADOS, e eles significam coisas diferentes:
  1. SEM LINHA CORRENTE (ausente, ou com carimbo mais velho que o máximo da janela) = a campanha não veiculou nesse período. Não é zero: é ausência de veiculação.
  2. leads = 0 = veiculou, e não houve nenhuma ação `lead`. Isto É medição.
  3. leads = NULL = o campo `actions` veio em forma que não sabemos ler. É ausência de LEITURA, não de lead.

>>> ARMADILHA DO DIA CORRENTE — três categorias, não duas. <<<
Medida na primeira rodada real, 01/09, e estendida quando `today` entrou:
  * FECHADAS (last_7d, last_14d, last_30d, last_90d) EXCLUEM o dia de hoje: naquela rodada todas terminaram em 2026-08-31. Duas fechadas entre si são seguras de subtrair, porque compartilham o date_stop.
  * maximum INCLUI o dia de hoje (terminou em 2026-09-01) e cobre a vida da campanha. maximum − last_90d NÃO é "tudo antes dos últimos 90 dias" — sobra o dia de hoje dentro do resultado. Qualquer subtração que envolva maximum carrega esse dia extra.
  * today é ABERTA: só o dia corrente, e CRESCE ao longo do dia. O mesmo preset lido de manhã e à noite devolve números diferentes, e nenhum dos dois é o total do dia até o dia acabar. Não subtraia nada de today nem today de nada: as parcelas mudariam de tamanho entre duas leituras.
  * date_start/date_stop de cada linha são a fonte da verdade sobre o período. Confira-os antes de subtrair, em vez de assumir o que o nome do preset sugere — maximum muda de significado a cada sync e por campanha (é limitado à vida dela).

>>> today É UM PARCIAL, E synced_at É A ÚNICA COISA QUE O DATA. <<<
date_stop de today é a data de HOJE, o que faz a linha parecer fechada. Ela não é. O que a linha afirma é "o acumulado do dia ATÉ synced_at", e a sync roda em intervalos (guarda de 15 min; cron de horas). Uma tela que mostre o número de today sem o horário ao lado apresenta um parcial como se fosse o fechamento do dia.

>>> O DIA DE today É O DA CONTA DE ANÚNCIOS, não o do workspace. <<<
date_preset é resolvido pela Meta no fuso da conta (timezone_name), que não é o fuso da config do workspace nem o UTC em que a Edge Function roda. Na virada do dia as duas visões divergem por algumas horas, e isso é esperado: a function não calcula hora de parede em lugar nenhum — quem decide onde o dia começa é a Meta.

FALHA PARCIAL É VISÍVEL AQUI, de propósito: são seis chamadas à Graph e cada janela grava logo após o próprio fetch. Se uma falhar, as outras ficam corretas e a que falhou mantém a linha anterior com synced_at MAIS VELHO — a idade é por janela porque a linha é por janela. Uma tela que ignore o synced_at apresenta as duas como se tivessem a mesma idade. Foi assim que a last_60d apareceu: cinco gravaram, ela voltou 400, e o warning nomeou qual.

SUBTRAÇÃO 14d − 7d (variação vs. período anterior sem série diária): VALIDADA na primeira rodada, na CP10 — 14d cobre 18/08–31/08 e 7d cobre 25/08–31/08, então a diferença é 18/08–24/08, sete dias exatos, sem sobreposição e sem buraco. Vale para spend, impressions, clicks e leads, que são aditivas. CTR/CPC/CPM se recalculam dos componentes subtraídos — subtrair razão de razão dá número sem significado.$c$;

COMMENT ON COLUMN public.meta_campaign_window_insights.date_preset IS
  'Janela pedida à Graph (parâmetro date_preset), uma de today, last_7d, last_14d, last_30d, last_90d, maximum. Não se chama `window` porque WINDOW é palavra reservada no Postgres e exigiria aspas em toda query. `today` é a única ABERTA: cresce ao longo do dia e é resolvida no fuso da conta de anúncios — ver o comentário da tabela.';
