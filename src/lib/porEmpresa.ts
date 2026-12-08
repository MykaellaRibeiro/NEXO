// CX1112-D26 P0: estado de tela marcado com a empresa de quem leu. Arquivo puro (só
// imports relativos): o teste em tests/unit importa direto. Mesma ideia do
// `leituraAindaVale` da D23.1c (src/lib/atendimento.ts): resposta de outra empresa não
// entra, e o que está guardado de outra empresa não aparece nem por um render.

export interface DaEmpresa<T> {
  empresa: string;
  valor: T;
}

/** O valor guardado, só se for da empresa ativa; senão, o vazio. */
export const lerDaEmpresa = <T>(guardado: DaEmpresa<T> | null, empresaAtiva: string, vazio: T): T =>
  guardado && guardado.empresa === empresaAtiva ? guardado.valor : vazio;

/** Guarda a resposta só se ela for da empresa ativa agora; a de outra empresa (chegou
 *  depois da troca) é descartada e o guardado fica como estava. */
export const guardarDaEmpresa = <T>(guardado: DaEmpresa<T> | null, resposta: DaEmpresa<T>, empresaAtiva: string): DaEmpresa<T> | null =>
  resposta.empresa === empresaAtiva ? resposta : guardado;
