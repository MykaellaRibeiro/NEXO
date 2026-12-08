import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';

// F153 · a rolagem do quadro do Pipeline. O quadro tem a altura da tela e rola para o lado;
// cada coluna rola a própria lista (`data-lista-da-coluna`). Aqui:
// - `inicio` e `fim`: as setas "Coluna anterior" e "Próxima coluna" ficam desligadas nas pontas;
// - `andar`: uma coluna para cada lado (no celular, a coluna tem a largura do quadro);
// - `aoArrastarSobre`: arrastando um card perto da borda do quadro (ou do topo e do pé de uma
//   lista), o quadro (ou a lista) rola, para chegar ao Ganho e ao Perdido fora da tela.
// Shift + roda e o touchpad rolam para o lado sozinhos (o navegador), sem código aqui.

/** Faixa da borda que rola no arrasto e o passo máximo por quadro de animação (px). */
const BORDA = 64;
const PASSO = 18;

const passoNaBorda = (pos: number, ini: number, fim: number) => {
  if (pos < ini + BORDA) return -Math.ceil(PASSO * (1 - Math.max(0, pos - ini) / BORDA));
  if (pos > fim - BORDA) return Math.ceil(PASSO * (1 - Math.max(0, fim - pos) / BORDA));
  return 0;
};

/** `montado`: o quadro está na tela (o funil carregou). */
export function useQuadroDoFunil(montado: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [pontas, setPontas] = useState({ inicio: true, fim: true });
  const arrasto = useRef<{ x: number; y: number; lista: HTMLElement | null } | null>(null);
  const quadroDaAnimacao = useRef(0);

  const medir = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const inicio = el.scrollLeft <= 1;
    const fim = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
    setPontas((a) => (a.inicio === inicio && a.fim === fim ? a : { inicio, fim }));
  }, []);

  // A largura muda com a janela e com as colunas (carga, troca de filtro).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    medir();
    const obs = new ResizeObserver(medir);
    obs.observe(el);
    if (el.firstElementChild) obs.observe(el.firstElementChild);
    const mut = new MutationObserver(medir);
    mut.observe(el, { childList: true });
    return () => {
      obs.disconnect();
      mut.disconnect();
    };
  }, [montado, medir]);

  const andar = (lado: -1 | 1) => {
    const el = ref.current;
    const coluna = el?.firstElementChild as HTMLElement | null;
    if (!el || !coluna) return;
    const vao = parseFloat(getComputedStyle(el).columnGap) || 0;
    const calmo = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollBy({ left: lado * (coluna.offsetWidth + vao), behavior: calmo ? 'auto' : 'smooth' });
  };

  const parar = useCallback(() => {
    arrasto.current = null;
    cancelAnimationFrame(quadroDaAnimacao.current);
    quadroDaAnimacao.current = 0;
  }, []);

  const rolar = useCallback(() => {
    const el = ref.current;
    const a = arrasto.current;
    if (!el || !a) return parar();
    const caixa = el.getBoundingClientRect();
    const dx = passoNaBorda(a.x, caixa.left, caixa.right);
    if (dx) el.scrollLeft += dx;
    if (a.lista) {
      const l = a.lista.getBoundingClientRect();
      const dy = passoNaBorda(a.y, l.top, l.bottom);
      if (dy) a.lista.scrollTop += dy;
    }
    quadroDaAnimacao.current = requestAnimationFrame(rolar);
  }, [parar]);

  // O fim do arrasto (soltou em qualquer lugar ou Esc) para a rolagem.
  useEffect(() => {
    document.addEventListener('dragend', parar);
    document.addEventListener('drop', parar);
    return () => {
      document.removeEventListener('dragend', parar);
      document.removeEventListener('drop', parar);
      parar();
    };
  }, [parar]);

  const aoArrastarSobre = (e: DragEvent<HTMLDivElement>) => {
    const lista = (e.target as HTMLElement).closest<HTMLElement>('[data-lista-da-coluna]');
    arrasto.current = { x: e.clientX, y: e.clientY, lista };
    if (!quadroDaAnimacao.current) quadroDaAnimacao.current = requestAnimationFrame(rolar);
  };
  const aoSairDoArrasto = (e: DragEvent<HTMLDivElement>) => {
    // Só quando o ponteiro sai do quadro (não ao passar de uma coluna para outra).
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) parar();
  };

  return {
    ref,
    inicio: pontas.inicio,
    fim: pontas.fim,
    andar,
    aoRolar: medir,
    aoArrastarSobre,
    aoSairDoArrasto,
  };
}
