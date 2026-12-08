import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from '@/services/api';

// docs/03-FLUXO.md §1 e §4: onde a empresa ativa está no onboarding. Só para owner e admin
// (quem monta o provider é a GuardaOnboarding). F156: o WhatsApp saiu do onboarding (conecta
// depois, em Configurações → WhatsApp); daqui só sai a data de conclusão. O api.ts entra aqui, numa rota
// logada, nunca no pacote inicial (docs/04-DESIGN.md §11).
interface Onboarding {
  carregando: boolean;
  erro: boolean;
  concluidoEm: string | null;
  tentarDeNovo: () => void;
  // Perguntas que o playbook do Passo 1 (Sua IA) trouxe, para o Passo 2 (só na memória da
  // sessão; null = o Passo 1 não leu playbook).
  perguntasDoPlaybook: string[] | null;
  guardarPerguntasDoPlaybook: (perguntas: string[] | null) => void;
  // O Passo 3 (Testar) avisa que concluiu: sem isso a guarda mandaria "/" de volta ao onboarding.
  marcarConcluido: (quando: string) => void;
}

const OnboardingContext = createContext<Onboarding | null>(null);

type Lido = { erro: false; concluidoEm: string | null } | { erro: true };

export function OnboardingProvider({ tenantId, children }: { tenantId: string; children: ReactNode }) {
  // O resultado guarda de qual empresa ele é: troca de empresa relê.
  const [lido, setLido] = useState<(Lido & { tenantId: string }) | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [perguntasDoPlaybook, guardarPerguntasDoPlaybook] = useState<string[] | null>(null);

  useEffect(() => {
    let vivo = true;
    api.fetchOnboardingState().then((r) => {
      if (!vivo) return;
      setLido(!('error' in r) ? { tenantId, erro: false, concluidoEm: r.onboardingCompletedAt } : { tenantId, erro: true });
    });
    return () => {
      vivo = false;
    };
  }, [tenantId, tentativa]);

  const tentarDeNovo = useCallback(() => {
    setLido(null);
    setTentativa((n) => n + 1);
  }, []);

  const marcarConcluido = useCallback((quando: string) => {
    setLido((l) => (l && 'concluidoEm' in l ? { ...l, concluidoEm: quando } : l));
  }, []);

  const atual = lido && lido.tenantId === tenantId ? lido : null;
  const valor: Onboarding = {
    carregando: atual === null,
    erro: atual?.erro === true,
    concluidoEm: atual && 'concluidoEm' in atual ? atual.concluidoEm : null,
    tentarDeNovo,
    perguntasDoPlaybook,
    guardarPerguntasDoPlaybook,
    marcarConcluido,
  };
  return <OnboardingContext.Provider value={valor}>{children}</OnboardingContext.Provider>;
}

export function useOnboarding(): Onboarding {
  const ctx = useContext(OnboardingContext);
  if (!ctx) throw new Error('useOnboarding fora do OnboardingProvider');
  return ctx;
}
