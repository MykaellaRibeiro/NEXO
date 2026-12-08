/* §8 47 / 112: Ganho e Perdido são reconhecidos pelo `pipeline_stages.kind`
   (D20), NUNCA pelo título. A plataforma pode renomear "Perdido" para
   "Desistiu" (o gatilho `pipeline_stages_protege_sistema` só recusa o rename
   para quem não é da plataforma) e a etapa continua sendo Perdido em todo lugar. */
export type KindDaEtapa = 'open' | 'won' | 'lost';

/** O `kind` da etapa; ausente ou desconhecido conta como etapa aberta. */
export const kindDaEtapa = (kind: string | null | undefined): KindDaEtapa =>
  kind === 'won' || kind === 'lost' ? kind : 'open';

/** Junta o `kind` às linhas que só trazem o id da etapa (ex.: `funnel_stage_counts`). */
export const comKindDaEtapa = <T extends { stage_id: string }>(
  linhas: T[],
  etapas: { id: string; kind?: string | null }[],
): (T & { kind: KindDaEtapa })[] => {
  const porId = new Map(etapas.map((e) => [e.id, e.kind]));
  return linhas.map((l) => ({ ...l, kind: kindDaEtapa(porId.get(l.stage_id)) }));
};
