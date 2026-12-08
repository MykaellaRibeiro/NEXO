-- ============================================================================
-- ITEM 2 — leads por campanha, na chamada de insights que já existe
-- ============================================================================
-- A chave é `lead`, e isso foi MEDIDO na conta Cliente F (31/08), não escolhido
-- por leitura de documentação. As duas campanhas que decidem:
--
--   [CP10] Form Nativo, spend 1807.47
--     lead = 36 e onsite_conversion.lead_grouped = 36 — batem exatamente.
--     cost_per_action_type[lead] = 50.2075, e 1807.47 / 36 = 50.2075.
--
--   [CP15], spend 167.75 — A ARMADILHA
--     lead = 1, onsite_web_lead = 1, offsite_conversion.fb_pixel_lead = 1.
--     Diz "Form Nativo" no nome e o lead veio do PIXEL do site. Somar tudo que
--     tem "lead" no nome contaria O MESMO lead três vezes.
--
-- `lead` é a única chave presente nos dois casos, bate com `lead_grouped` quando
-- há form nativo, e não duplica quando a origem é pixel.
--
-- POR QUE NÃO EXISTE COLUNA DE CPL AQUI
-- A medição fechou a pergunta: o `cost_per_action_type[lead]` da Meta É gasto ÷
-- leads, na mesma janela, até a quarta casa. Gravá-lo seria um terceiro número
-- ao lado dos dois que o produzem — e é exatamente o caso de "dois escritores
-- divergentes" que este projeto já pagou uma vez. O CPL é derivado na LEITURA,
-- em `src/services/api.ts`, no mesmo ponto onde ctr e cpc já são derivados.
--
-- POR QUE `leads_action_type` EXISTE
-- É a CP15 que justifica: o número depende inteiramente de qual chave foi lida,
-- e as chaves candidatas convivem na mesma resposta. Sem esta coluna, o dia em
-- que a chave mudar (ou em que alguém a trocar no código) a tabela continua
-- mostrando um `leads` plausível e ninguém tem como saber de onde ele veio. Ela
-- guarda a PROCEDÊNCIA do número, não uma configuração — nada lê esta coluna
-- para decidir comportamento.
-- ============================================================================

ALTER TABLE public.meta_campaigns
  ADD COLUMN IF NOT EXISTS leads bigint,
  ADD COLUMN IF NOT EXISTS leads_action_type text;

-- Nullable e SEM default, como spend/impressions/clicks. NULL aqui não é zero:
-- é "a Meta não devolveu insight para esta campanha na janela", o mesmo estado
-- que as outras métricas já representam (20260824200000:53-56). O zero fica
-- reservado para quando o insight VEIO e não havia nenhuma ação `lead` nele —
-- que é medição de verdade, não ausência de dado.
COMMENT ON COLUMN public.meta_campaigns.leads IS
  'Leads na janela de insights, lidos de actions[action_type = lead]. NULL = insight não veio (spend/impressions/clicks também NULL). 0 = insight veio e não houve nenhuma ação lead. Medição de 31/08 na conta Cliente F: `lead` bate com onsite_conversion.lead_grouped no form nativo e não duplica quando a origem é pixel — somar as variantes com "lead" no nome contaria o mesmo lead três vezes.';

COMMENT ON COLUMN public.meta_campaigns.leads_action_type IS
  'Qual action_type produziu a coluna `leads` desta linha — hoje sempre "lead". Existe para o número ser auditável: as chaves candidatas (lead, onsite_conversion.lead_grouped, onsite_web_lead, offsite_conversion.fb_pixel_lead) convivem na MESMA resposta da Meta com valores diferentes. NULL junto com leads NULL. Nada lê esta coluna para decidir comportamento.';

-- Sem CPL: `cost_per_action_type[lead]` da Meta é gasto ÷ leads (medido, 4 casas
-- decimais na CP10). Derivado na leitura, junto de ctr e cpc.

-- Privilégio e policy não mudam: coluna nova em tabela existente herda a policy
-- de SELECT de 20260824180000:91-98 e os GRANT/REVOKE de :106-108. A escrita
-- continua sendo só a meta-ads-sync com service_role.