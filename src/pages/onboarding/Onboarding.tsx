import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { CarregandoRota } from '@/components/layout/CarregandoRota';
import { passo2Completo } from '@/lib/casarPlaybook';
import { api } from '@/services/api';

// docs/03-FLUXO.md §4: o passo atual vem do dado. Empresa, nome da IA, o que vende ou
// diferenciais vazios → passo 1 (Sua IA); senão → passo 2 (Atendimento). F5 reabre no mesmo
// passo. Falha ao ler o perfil: passo 1 (que mostra o erro). F156: o WhatsApp saiu do
// onboarding (a main conclui sem ele); /onboarding/whatsapp também cai aqui.
export default function Onboarding() {
  const [destino, setDestino] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    api.fetchAgentStep().then((r) => {
      if (vivo) setDestino(!('error' in r) && passo2Completo(r.form) ? '/onboarding/atendimento' : '/onboarding/ia');
    });
    return () => {
      vivo = false;
    };
  }, []);

  if (!destino) return <CarregandoRota />;
  return <Navigate to={destino} replace />;
}
