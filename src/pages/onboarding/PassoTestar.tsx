import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Check, CircleAlert, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { ChatDeTeste } from '@/components/onboarding/ChatDeTeste';
import { LayoutOnboarding } from '@/components/onboarding/LayoutOnboarding';
import { PainelDaIa, type UltimaResposta } from '@/components/onboarding/PainelDaIa';
import { ListaDaVerificacao } from '@/components/verificacao/ListaDaVerificacao';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { useOnboarding } from '@/hooks/useOnboarding';
import { api, type MensagemDoTeste, type PassoDaPendencia } from '@/services/api';
import { concluirOnboarding } from '@/services/frente/onboarding';

const ROTA_DO_PASSO: Record<Exclude<PassoDaPendencia, 'testar' | 'whatsapp'>, string> = {
  ia: '/onboarding/ia',
};

type Pendencia = { motivo: string; passo: Exclude<PassoDaPendencia, 'whatsapp'> };

// docs/03-FLUXO.md §16.
const NAO_DEU_CERTO = 'Não deu certo. Tente de novo; se continuar, avise a Wolf.';

// docs/03-FLUXO.md §4, Passo 3 · Testar (/onboarding/testar). F156: só testa e conclui o
// onboarding pela `complete_onboarding`, como a main (sem exigir o WhatsApp e sem ligar a IA);
// a IA liga em Configurações → WhatsApp, depois de conectar (`activate_agent`).
export default function PassoTestar() {
  const navigate = useNavigate();
  const { tenant } = useAuth();
  const empresa = tenant?.tenantId ?? '';
  const ativa = useRef(empresa);
  ativa.current = empresa;
  const { marcarConcluido } = useOnboarding();
  const campo = useRef<HTMLInputElement>(null);
  const [nomeDaIa, setNomeDaIa] = useState('IA');
  // O histórico do teste fica aqui: a conversa inteira vai em cada chamada, com a
  // qualificação de cada resposta da IA como ela veio.
  const [mensagens, setMensagens] = useState<MensagemDoTeste[]>([]);
  const [ultima, setUltima] = useState<UltimaResposta | null>(null);
  const [texto, setTexto] = useState('');
  const [digitando, setDigitando] = useState(false);
  const [erroDoChat, setErroDoChat] = useState<string | null>(null);
  const [bloqueado, setBloqueado] = useState(false);
  const [pendencias, setPendencias] = useState<Pendencia[] | null>(null);
  const [erroPendencias, setErroPendencias] = useState(false);
  const [concluindo, setConcluindo] = useState(false);
  const [erroAoConcluir, setErroAoConcluir] = useState<string | null>(null);

  const lerPendencias = useCallback(async () => {
    const r = await api.fetchActivationBlockers();
    if ('error' in r) {
      setPendencias(null);
      setErroPendencias(true);
      return;
    }
    setErroPendencias(false);
    // O WhatsApp não é passo do onboarding (F156): a pendência dele fica em Configurações.
    setPendencias(r.pendencias.filter((p): p is Pendencia => p.passo !== 'whatsapp'));
  }, []);

  useEffect(() => {
    api.fetchAgentStep().then((r) => {
      if (!('error' in r) && r.form.aiName.trim()) setNomeDaIa(r.form.aiName.trim());
    });
    void lerPendencias();
  }, [lerPendencias]);

  const enviar = async (conteudo: string) => {
    const antes = mensagens;
    const conversa: MensagemDoTeste[] = [...antes, { role: 'contact', content: conteudo }];
    setMensagens(conversa);
    setTexto('');
    setErroDoChat(null);
    setDigitando(true);
    const r = await api.previewChat(conversa);
    setDigitando(false);
    if ('error' in r) {
      // A mensagem volta para o campo: a conversa fica como estava.
      setMensagens(antes);
      setTexto(conteudo);
      if (r.error === 'rate_limited') {
        setErroDoChat(r.message ?? NAO_DEU_CERTO);
        setBloqueado(true);
      } else if (r.error === 'invalid_input' && r.message) setErroDoChat(r.message);
      else setErroDoChat(`A ${nomeDaIa} não respondeu no teste. Tente de novo.`);
      return;
    }
    setMensagens([...conversa, { role: 'ai', content: r.texto, qualificacao: r.qualificacao }]);
    setUltima({ handoff: r.handoff, motivo: r.motivo, produtos: r.produtos });
    void lerPendencias();
  };

  const recomecar = () => {
    setMensagens([]);
    setUltima(null);
    setErroDoChat(null);
    setTexto('');
  };

  const respondeu = mensagens.some((m) => m.role === 'ai');
  const podeConcluir = respondeu && pendencias !== null && pendencias.length === 0;

  // Conclui a empresa em que o clique aconteceu, e só segue se ela ainda for a da tela.
  const concluir = async () => {
    const deQuem = empresa;
    setConcluindo(true);
    setErroAoConcluir(null);
    const r = await concluirOnboarding(deQuem);
    if (ativa.current !== deQuem) return;
    if ('error' in r) {
      setConcluindo(false);
      setErroAoConcluir(r.error === 'forbidden' ? 'Você não tem permissão para isso.' : NAO_DEU_CERTO);
      return;
    }
    toast.success(`Onboarding concluído. Conecte o WhatsApp e ligue a ${nomeDaIa} em Configurações → WhatsApp.`);
    marcarConcluido(r.concluidoEm);
    navigate('/', { replace: true });
  };

  return (
    <LayoutOnboarding
      passo={3}
      semBloco
      titulo={`Converse com a ${nomeDaIa} antes de concluir`}
      subtitulo="Escreva como se fosse um cliente. Nada aqui vai para o WhatsApp."
      rodape={
        <div className="flex w-full flex-col gap-3">
          {(pendencias?.length || erroPendencias || erroAoConcluir) && (
            <ul aria-live="polite" className="flex flex-col gap-1.5 self-end text-right">
              {pendencias?.map((p) => (
                <li key={p.motivo} className="flex items-center justify-end gap-2 text-small text-text-muted">
                  <CircleAlert className="size-4 shrink-0 text-warning" aria-hidden="true" />
                  {p.passo === 'testar' ? (
                    <button type="button" onClick={() => campo.current?.focus()} className="rounded-sm font-bold text-primary-text underline underline-offset-4 hover:decoration-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text">
                      {p.motivo}
                    </button>
                  ) : (
                    <Link to={ROTA_DO_PASSO[p.passo]} className="rounded-sm font-bold text-primary-text underline underline-offset-4 hover:decoration-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text">
                      {p.motivo}
                    </Link>
                  )}
                </li>
              ))}
              {erroPendencias && <li className="text-small text-danger">{NAO_DEU_CERTO}</li>}
              {erroAoConcluir && <li role="alert" className="text-small text-danger">{erroAoConcluir}</li>}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button asChild variant="secondary">
              <Link to="/onboarding/atendimento">
                <ArrowLeft aria-hidden="true" />
                Voltar e ajustar
              </Link>
            </Button>
            <Button variant="ghost" onClick={recomecar} disabled={mensagens.length === 0 || digitando}>
              <RotateCcw aria-hidden="true" />
              Recomeçar teste
            </Button>
            <span className="flex-1" />
            <Button variant="primary" carregando={concluindo} disabled={!podeConcluir || concluindo} onClick={() => void concluir()}>
              {!concluindo && <Check aria-hidden="true" />}
              {concluindo ? 'Concluindo…' : 'Concluir'}
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-wrap items-stretch gap-[18px]">
        <ChatDeTeste
          mensagens={mensagens}
          nomeDaIa={nomeDaIa}
          digitando={digitando}
          texto={texto}
          aoMudarTexto={(t) => {
            setTexto(t);
            // Depois do limite, o Enviar volta quando a pessoa mexe no campo.
            setBloqueado(false);
          }}
          aoEnviar={(t) => void enviar(t)}
          bloqueado={bloqueado}
          erro={erroDoChat}
          campo={campo}
        />
        <PainelDaIa nomeDaIa={nomeDaIa} ultima={ultima} />
      </div>
      {/* F182: a Verificação da main (health-check); informa, não bloqueia o "Concluir". */}
      <section aria-labelledby="verificacao-titulo" className="vidro flex flex-col gap-3 px-6 py-5 max-md:px-4">
        <h2 id="verificacao-titulo" className="text-h2 text-text">
          Verificação
        </h2>
        <ListaDaVerificacao onde="onboarding" />
      </section>
    </LayoutOnboarding>
  );
}
