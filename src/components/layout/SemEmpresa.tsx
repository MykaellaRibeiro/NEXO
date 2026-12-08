import { useState } from 'react';
import { BOTAO_LARGO, TelaPublica } from './TelaPublica';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';

// docs/03-FLUXO.md §2 · Conta sem empresa (W02): só a equipe Wolf cria empresa e o
// cliente entra por convite. Nada do app abre; só o aviso e o Sair (→ /login).
// Texto e regra iguais aos da main (ProtectedRoute.tsx:83-98); sem título, como lá.
export default function SemEmpresa() {
  const { sair } = useAuth();
  const [erroAoSair, setErroAoSair] = useState(false);
  return (
    <TelaPublica tituloDaAba={null}>
      <p role="alert" className="text-body text-text">
        Sua conta ainda não faz parte de nenhuma empresa. Peça o convite a quem cuida do seu Nexo.
      </p>
      {/* Saída que falhou (CX1111b): a sessão continua, então fica aqui com o aviso; esta
          tela fica fora do toast do layout logado, como o convite. */}
      <div aria-live="polite" className="empty:hidden">
        {erroAoSair && (
          <p role="alert" className="text-small text-danger">
            Não deu pra sair. Tente de novo.
          </p>
        )}
      </div>
      <Button
        variant="primary"
        className={BOTAO_LARGO}
        onClick={async () => {
          setErroAoSair(false);
          const r = await sair();
          if (!r.ok) setErroAoSair(true);
        }}
      >
        Sair
      </Button>
    </TelaPublica>
  );
}
