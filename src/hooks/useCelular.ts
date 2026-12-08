import { useEffect, useState } from 'react';

/** Tela de celular (abaixo de 640 px, ou da largura `ate`). Os gráficos em SVG do
 *  Dashboard trocam de desenho aqui (só escalar o de desktop deixaria o texto com 3 px);
 *  a lista de Contatos troca a tabela por cartões abaixo de 768 px. */
export function useCelular(ate = 639): boolean {
  const consulta = `(max-width: ${ate}px)`;
  const [celular, setCelular] = useState(() => typeof window !== 'undefined' && window.matchMedia(consulta).matches);
  useEffect(() => {
    const m = window.matchMedia(consulta);
    const mudou = () => setCelular(m.matches);
    mudou();
    m.addEventListener('change', mudou);
    return () => m.removeEventListener('change', mudou);
  }, [consulta]);
  return celular;
}
