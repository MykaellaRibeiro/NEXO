import { useEffect, useRef, useState } from 'react';
import type { UIMessage } from '../types';
import { api } from '@/services/api';
import { emLotes, MINIATURAS_POR_CHAMADA, srcDaMiniatura, videosMarcadosParaMiniatura, type Original } from './miniaturasMarcadas';

// e57: miniatura de VIDEO marcado na previa (jpegThumbnail que o WhatsApp mandou no
// webhook). Pede so os ids de videos que aparecem como original de uma resposta, nunca
// a pagina inteira; cada id uma vez (achado, sem miniatura ou falha). Nada de baixar video.

/** id do video original -> `data:` da miniatura (so os que tem miniatura valida). */
export function useMiniaturasMarcadas(
  mensagens: UIMessage[],
  acharOriginal: (id: string) => Original | undefined,
): ReadonlyMap<string, string> {
  const [miniaturas, setMiniaturas] = useState<Map<string, string>>(() => new Map());
  const pedidos = useRef<Set<string>>(new Set());

  useEffect(() => {
    const faltam = videosMarcadosParaMiniatura(mensagens, acharOriginal, pedidos.current);
    if (faltam.length === 0) return;
    for (const id of faltam) pedidos.current.add(id);
    for (const lote of emLotes(faltam, MINIATURAS_POR_CHAMADA)) {
      void api.fetchMiniaturasMarcadas(lote).then((r) => {
        if (!r.ok) return; // a previa fica no texto "Vídeo"
        const novas = Object.entries(r.miniaturas)
          .map(([id, b64]) => [id, srcDaMiniatura(b64)] as const)
          .filter((p): p is readonly [string, string] => p[1] !== null);
        if (novas.length === 0) return;
        setMiniaturas((ant) => {
          const prox = new Map(ant);
          for (const [id, src] of novas) prox.set(id, src);
          return prox;
        });
      });
    }
  }, [mensagens, acharOriginal]);

  return miniaturas;
}
