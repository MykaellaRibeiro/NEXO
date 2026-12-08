import { useEffect } from 'react';

// docs/03-FLUXO.md §1: "Nexo" no login; "{nome da tela} · Nexo" nas demais.
export function useTitulo(tela: string | null) {
  useEffect(() => {
    document.title = tela ? `${tela} · Nexo` : 'Nexo';
  }, [tela]);
}
