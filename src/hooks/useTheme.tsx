import { useCallback, useEffect, useState } from 'react';

// docs/04-DESIGN.md §2 e docs/03-FLUXO.md §1. A primeira aplicação acontece no
// script inline do index.html, antes do CSS; aqui só o que muda depois disso.
export type Tema = 'system' | 'light' | 'dark';

const CHAVE = 'nexo-theme';
// docs/03-FLUXO.md §1: Claro → Escuro → Sistema. Sem preferência salva vale o claro (DESIGN §2).
const CICLO: Record<Tema, Tema> = { light: 'dark', dark: 'system', system: 'light' };
export const ROTULO_TEMA: Record<Tema, string> = { system: 'Sistema', light: 'Claro', dark: 'Escuro' };

function lerTema(): Tema {
  try {
    const v = localStorage.getItem(CHAVE);
    return v === 'dark' || v === 'system' ? v : 'light';
  } catch {
    return 'light';
  }
}

export function useTheme() {
  const [tema, setTema] = useState<Tema>(lerTema);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const aplicar = () =>
      document.documentElement.classList.toggle('dark', tema === 'dark' || (tema === 'system' && mq.matches));
    aplicar();
    if (tema !== 'system') return;
    mq.addEventListener('change', aplicar);
    return () => mq.removeEventListener('change', aplicar);
  }, [tema]);

  const alternar = useCallback(() => {
    setTema((atual) => {
      const proximo = CICLO[atual];
      try {
        localStorage.setItem(CHAVE, proximo);
      } catch {
        /* sem storage o tema vale só nesta aba */
      }
      return proximo;
    });
  }, []);

  return { tema, alternar };
}
