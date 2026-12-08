import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type AnuncioDoNegocio } from '@/services/api';

// #5 (PORT-A2, e60): anúncio de onde veio cada negócio dado (cards visíveis do Pipeline,
// negócio aberto na gaveta). Em lotes de até 100 (limite da `anuncios_dos_negocios`), nunca 1
// por card; cada negócio é pedido uma vez. No mapa: o anúncio; `null` = respondido sem anúncio
// (ou a leitura falhou); ausente = ainda não respondido.
const POR_CHAMADA = 100;

/** Linha da gaveta: "Anúncio: <nome>" e a campanha embaixo; sem nome, "Anúncio da Meta
 *  (nome indisponível)". */
export const SEM_NOME_DO_ANUNCIO = 'Anúncio da Meta (nome indisponível)';
export function textoDoAnuncio(a: Pick<AnuncioDoNegocio, 'nome' | 'campanha'>): { linha: string; campanha: string | null } {
  return { linha: a.nome ? `Anúncio: ${a.nome}` : SEM_NOME_DO_ANUNCIO, campanha: a.campanha };
}

export function useAnunciosDosNegocios(dealIds: readonly (string | null | undefined)[]): ReadonlyMap<string, AnuncioDoNegocio | null> {
  const [anuncios, setAnuncios] = useState<Map<string, AnuncioDoNegocio | null>>(() => new Map());
  const pedidos = useRef<Set<string>>(new Set());
  // A lista muda de identidade a cada render; a busca só reage a ids novos.
  const chave = useMemo(() => [...new Set(dealIds.filter((id): id is string => !!id))].sort().join(','), [dealIds]);

  useEffect(() => {
    const ids = chave ? chave.split(',') : [];
    const faltam = ids.filter((id) => !pedidos.current.has(id));
    if (faltam.length === 0) return;
    for (const id of faltam) pedidos.current.add(id);
    for (let i = 0; i < faltam.length; i += POR_CHAMADA) {
      const lote = faltam.slice(i, i + POR_CHAMADA);
      void api.fetchAnunciosDosNegocios(lote).then((r) => {
        setAnuncios((ant) => {
          const prox = new Map(ant);
          for (const id of lote) prox.set(id, r.ok ? r.anuncios[id] ?? null : null);
          return prox;
        });
      });
    }
  }, [chave]);

  return anuncios;
}
