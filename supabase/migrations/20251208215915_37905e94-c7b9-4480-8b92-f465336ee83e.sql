-- Atualizar estágios existentes com critérios IA
UPDATE pipeline_stages SET 
  ai_trigger_criteria = 'Estágio inicial - todo novo contato começa aqui automaticamente',
  is_ai_managed = false,
  color = 'border-slate-500'
WHERE id = '00000000-0000-4000-8000-000000000003';

-- Atualizar estágio de Negociação para Fechamento
UPDATE pipeline_stages SET 
  title = 'Fechamento',
  ai_trigger_criteria = 'Negociação final - requer intervenção humana para fechar o deal',
  is_ai_managed = false,
  color = 'border-orange-500',
  position = 3
WHERE id = '00000000-0000-4000-8000-000000000004';

-- Atualizar estágios de sistema
UPDATE pipeline_stages SET 
  ai_trigger_criteria = 'Deal fechado com sucesso - cliente confirmou compra',
  is_ai_managed = false,
  color = 'border-green-500',
  position = 100
WHERE id = '00000000-0000-4000-8000-000000000005';

UPDATE pipeline_stages SET 
  ai_trigger_criteria = 'Deal perdido - cliente desistiu ou escolheu concorrente',
  is_ai_managed = false,
  color = 'border-red-500',
  position = 101
WHERE id = '00000000-0000-4000-8000-000000000006';

-- Inserir estágios que faltam
-- ----------------------------------------------------------------------------
-- EDIÇÃO DE MIGRATION HISTÓRICA — exceção autorizada no Passo 4 (NEXO 2.0).
-- A regra "migration aplicada não se edita" foi dispensada aqui porque nenhum
-- ambiente depende do conteúdo antigo: construção está sendo reconstruída a
-- partir desta cadeia e produção não existe. Volta a valer quando produção
-- existir.
--
-- O que mudou: este INSERT não tinha guarda e `pipeline_stages` já é semeada em
-- 20251129024326. Em replay do zero isso não dá erro — gera ESTÁGIO DUPLICADO
-- no pipeline, que é dado errado e silencioso. Guardado com `WHERE NOT EXISTS`
-- por título (e não removido) porque estes dois estágios trazem conteúdo
-- próprio: `is_ai_managed = true` e o `ai_trigger_criteria`, que os do seed
-- anterior não têm. O padrão de guarda é o mesmo já usado em 20251201004445.
-- ----------------------------------------------------------------------------
INSERT INTO pipeline_stages (title, color, position, is_active, is_ai_managed, is_system, ai_trigger_criteria)
SELECT v.title, v.color, v.position, v.is_active, v.is_ai_managed, v.is_system, v.ai_trigger_criteria
FROM (VALUES
  ('Em Qualificação', 'border-cyan-500', 1, true, true, false, 'Mover quando: lead responde mensagens, demonstra interesse inicial, faz perguntas sobre produto/serviço, ou menciona necessidade/problema que podemos resolver'),
  ('Oportunidade', 'border-violet-500', 2, true, true, false, 'Mover quando: lead demonstra intenção de compra, pede preços/propostas/orçamentos, agenda reunião ou demonstração, ou confirma interesse em fechar negócio')
) AS v(title, color, position, is_active, is_ai_managed, is_system, ai_trigger_criteria)
WHERE NOT EXISTS (
  SELECT 1 FROM pipeline_stages ps WHERE ps.title = v.title
);