// #47 (e75): regras puras do estado do negócio MAIS RECENTE do contato na lista do Atendimento
// (a RPC estado_dos_negocios_dos_contatos devolve; o hook useEstadosDosNegocios guarda).
// Etiqueta só para Ganho e "Perdido: <motivo>"; sem negócio ou negócio aberto não tem etiqueta.
// Igual a src/lib/estadoDoNegocio.ts da origin/main, sem `pastaDoNegocio`/`PastaDoNegocio`: o
// PORT-A1 (plano, item 47) é só a etiqueta — este front não tem pastas de Ganhos/Perdidos.

export type EstadoDoNegocio = { estado: 'aberto' | 'ganho' | 'perdido' | null; motivo: string | null };
export type EtiquetaDoNegocio = { tom: 'ganho' | 'perdido'; texto: string };

/** Limite da RPC por chamada (22023 acima disso). */
export const CONTATOS_POR_CHAMADA = 500;

export function etiquetaDoNegocio(e: EstadoDoNegocio | null | undefined): EtiquetaDoNegocio | null {
  if (e?.estado === 'ganho') return { tom: 'ganho', texto: 'Ganho' };
  if (e?.estado === 'perdido') {
    const motivo = e.motivo?.trim();
    return { tom: 'perdido', texto: motivo ? `Perdido: ${motivo}` : 'Perdido' };
  }
  return null;
}

const ESTADOS = new Set(['aberto', 'ganho', 'perdido']);

/** Linhas da RPC → mapa por contato. Linha malformada é ignorada; estado desconhecido vira null. */
export function paraEstados(linhas: unknown): Record<string, EstadoDoNegocio> {
  const estados: Record<string, EstadoDoNegocio> = {};
  for (const l of Array.isArray(linhas) ? linhas : []) {
    if (!l || typeof l !== 'object') continue;
    const { contact_id, estado, motivo } = l as Record<string, unknown>;
    if (typeof contact_id !== 'string' || !contact_id) continue;
    estados[contact_id] = {
      estado: typeof estado === 'string' && ESTADOS.has(estado) ? (estado as EstadoDoNegocio['estado']) : null,
      motivo: estado === 'perdido' && typeof motivo === 'string' && motivo.trim() ? motivo.trim() : null,
    };
  }
  return estados;
}
