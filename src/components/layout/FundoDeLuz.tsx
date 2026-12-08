import { useEffect, useState } from 'react';

// docs/04-DESIGN.md §1.1: três manchas desfocadas atrás da página, nunca em componente.
// O movimento (só no escuro, só transform) fica no CSS; aqui ele pausa com a aba oculta.
export function FundoDeLuz() {
  const [oculta, setOculta] = useState(() => document.hidden);

  useEffect(() => {
    const aoMudar = () => setOculta(document.hidden);
    document.addEventListener('visibilitychange', aoMudar);
    return () => document.removeEventListener('visibilitychange', aoMudar);
  }, []);

  return (
    <div className="fundo-luz" aria-hidden="true" data-pausado={oculta ? '' : undefined}>
      <div className="mancha mancha-1" />
      <div className="mancha mancha-2" />
      <div className="mancha mancha-3" />
    </div>
  );
}
