// F155 · A regra de mudar um negócio de fase, comum ao Pipeline (F129, `mudarDeFase`) e ao painel
// da conversa no Atendimento: Ganho SEMPRE abre o modal do valor (com os produtos, se a empresa
// tiver catálogo), Perdido SEMPRE abre o motivo (os dois só fecham pela `close_deal`, nada
// otimista), e as outras etapas vão pela `move_deal_stage`. Negócio em Ganho ou Perdido não muda
// por aqui: só sai por "Reabrir". Só a decisão; quem abre o modal e quem move é a tela.
import { kindDaEtapa } from './kindDaEtapa.ts';
import { ehTerminal, podeMover, type EtapaDoFunil } from './pipeline.ts';

/** Para onde o negócio vai: Ganho, Perdido ou outra etapa. */
export type Destino = { fase: 'ganho' } | { fase: 'perdido' } | { fase: 'etapa'; stageId: string };

/** O que a tela faz: abrir o modal do Ganho ou o do motivo, mover para a etapa, ou nada. */
export type PassoDaFase = { abrir: 'ganho' } | { abrir: 'perdido' } | { mover: EtapaDoFunil } | null;

/** A etapa escolhida (coluna onde o card caiu, item do seletor), como destino: Ganho e Perdido
 *  pelo `kind` (F59), nunca pelo título. */
export function destinoDaEtapa(etapa: EtapaDoFunil): Destino {
  const kind = kindDaEtapa(etapa.kind);
  return kind === 'won' ? { fase: 'ganho' } : kind === 'lost' ? { fase: 'perdido' } : { fase: 'etapa', stageId: etapa.id };
}

/** A decisão: de onde o negócio está (`origem`) para o `destino`. */
export function passoDaFase(origem: EtapaDoFunil | undefined, destino: Destino, etapaPorId: ReadonlyMap<string, EtapaDoFunil>): PassoDaFase {
  if (!origem || ehTerminal(origem)) return null;
  if (destino.fase === 'ganho') return { abrir: 'ganho' };
  if (destino.fase === 'perdido') return { abrir: 'perdido' };
  const etapa = etapaPorId.get(destino.stageId);
  return etapa && podeMover(origem, etapa) ? { mover: etapa } : null;
}
