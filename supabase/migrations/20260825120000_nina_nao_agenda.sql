-- ============================================================================
-- Passo B7b — a Nina nao agenda: o default da flag inverte e o estado antigo cai
-- ============================================================================
-- Decisao de produto de 25/08: a IA vai ate a qualificacao e passa para o humano.
-- Agendar nao e mais capacidade dela.
--
-- POR QUE ISTO E MIGRATION E NAO SO CODIGO
-- `ai_scheduling_enabled` nasceu `DEFAULT true` (20251208223921:5) e o
-- orquestrador decidia por `!== false` — ou seja, tenant novo ganhava as tres
-- tools de agendamento sem ninguem pedir, e `NULL` contava como ligado. No B7 o
-- texto que explicava essas tools saiu do prompt default, o que deixou o pior
-- estado possivel de pe: ferramenta na mao do modelo, instrucao nenhuma sobre
-- ela. O corte da oferta das tools vai no codigo (mesmo passo); aqui fecha o
-- ESTADO, para que nao exista mais linha no banco dizendo "pode agendar".
--
-- TRES INSTRUCOES, E CADA UMA FECHA UMA PORTA DIFERENTE:
--   1. `SET DEFAULT false` — tenant que nascer amanha nasce sem a capacidade. Sem
--      isto, o seed (`20260820140000:171`, que nao passa a coluna) continuaria
--      herdando `true`.
--   2. `UPDATE` de todas as linhas — o default nao reescreve o passado. Sem isto,
--      todo tenant que ja existe continua com `true`/`NULL` gravado.
--   3. `COMMENT` — a flag FICA na tabela, e sem uma frase dizendo por que ela
--      existe e por que esta desligada, o proximo a passar por aqui le "flag
--      booleana desligada" e liga para ver o que acontece.
--
-- A COLUNA NAO VIRA `NOT NULL`: depois do corte no codigo ninguem mais le esta
-- flag no caminho da IA, entao `NULL` deixou de significar "ligado" — significa
-- nada. Endurecer a coluna e mudanca de contrato com o front, que hoje resolve
-- `NULL` como `true` na tela (`AgentSettings.tsx:119`), e isso e outra decisao.
-- ============================================================================

ALTER TABLE public.nina_settings
  ALTER COLUMN ai_scheduling_enabled SET DEFAULT false;

-- `IS DISTINCT FROM false` e nao `= true`: pega tambem as linhas com `NULL`, que
-- eram lidas como ligado pelo `!== false` do orquestrador.
UPDATE public.nina_settings
   SET ai_scheduling_enabled = false
 WHERE ai_scheduling_enabled IS DISTINCT FROM false;

COMMENT ON COLUMN public.nina_settings.ai_scheduling_enabled IS
  'Decisão de produto 25/08: Nina não agenda; flag mantida como salvaguarda, nada no código deve reativá-la sem decisão nova.';