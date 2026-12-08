// Leitura das tool calls da analise plena. Fica fora do index.ts para o teste
// nao subir o serve().
//
// `update_memory_insights` e obrigatoria: sem ela a analise nao tem o que gravar
// e o turno para ANTES de mover deal ou gravar decisao. `determine_deal_stage`
// pode faltar (a IA concluiu que o estagio nao muda).

type ToolCall = { name: string; input: unknown };

export type LeituraAnalise =
  | { ok: true; insights: any; stageResult: any | null }
  | { ok: false; motivo: 'sem_tool' | 'sem_insights' };

export function lerToolCalls(toolCalls: ToolCall[]): LeituraAnalise {
  if (toolCalls.length === 0) return { ok: false, motivo: 'sem_tool' };
  // findLast: mesma semantica do laco que isto substitui (a ultima vence).
  const insights = toolCalls.findLast((t) => t.name === 'update_memory_insights')?.input ?? null;
  if (!insights) return { ok: false, motivo: 'sem_insights' };
  const stageResult = toolCalls.findLast((t) => t.name === 'determine_deal_stage')?.input ?? null;
  return { ok: true, insights, stageResult };
}
