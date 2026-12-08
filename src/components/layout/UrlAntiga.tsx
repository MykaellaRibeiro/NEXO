import { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { CarregandoRota } from '@/components/layout/CarregandoRota';
import { contatoDoChatAntigo, destinoDaUrlAntiga } from '@/lib/urlsAntigas';
import { lerConversaDoContato } from '@/services/api';

/** `/chat?contact=<id>`: a conversa do contato na empresa ativa (a mesma leitura do botão
 *  "Abrir conversa" dos Contatos). Sem conversa ou com a leitura falhando, o Atendimento
 *  com o aviso. */
function ChatDoContato({ contato }: { contato: string }) {
  const [destino, setDestino] = useState<string | null>(null);
  useEffect(() => {
    let vivo = true;
    lerConversaDoContato(contato).then((r) => {
      if (!vivo) return;
      if (!r.ok) {
        toast.error('Não deu para abrir a conversa. Tentar de novo.');
        return setDestino('/atendimento');
      }
      if (!r.conversaId) {
        toast.info('Este contato ainda não tem conversa.');
        return setDestino('/atendimento');
      }
      setDestino(`/atendimento/${encodeURIComponent(r.conversaId)}`);
    });
    return () => {
      vivo = false;
    };
  }, [contato]);
  return destino ? <Navigate to={destino} replace /> : <CarregandoRota />;
}

// URL do front antigo (lib/urlsAntigas.ts): leva para a tela do front novo, já dentro da
// área logada (sessão e onboarding conferidos antes, como em qualquer rota).
export default function UrlAntiga() {
  const { pathname, search } = useLocation();
  const contato = pathname.replace(/\/+$/, '') === '/chat' ? contatoDoChatAntigo(search) : null;
  if (contato) return <ChatDoContato contato={contato} />;
  return <Navigate to={destinoDaUrlAntiga(pathname, search) ?? '/'} replace />;
}
