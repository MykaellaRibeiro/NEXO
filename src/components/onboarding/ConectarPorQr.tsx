import { useCallback, useEffect, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, Smartphone } from 'lucide-react';
import { CodigoDePareamento, type ResultadoDoCodigo } from '@/components/onboarding/CodigoDePareamento';
import { QrDoWhatsapp } from '@/components/onboarding/QrDoWhatsapp';
import { Button } from '@/components/ui/button';
import { formatPhone } from '@/lib/utils';
import { api, type OnboardingErro } from '@/services/api';

// D18.3a: o MESMO bloco de conexão no Passo 1 do onboarding e em Configurações → WhatsApp
// (como o WhatsAppConexao.tsx da origin/main, QR-2): QR que troca sozinho, código pelo
// número, "Conectado" e a queda. Saiu do PassoWhatsapp sem mudar nada do que ele fazia.
// Credencial nenhuma passa por aqui.
// docs/03-FLUXO.md §4, Passo 1. Textos literais.
const INSTRUCOES = [
  'Abra o WhatsApp no celular da empresa.',
  'Toque em Aparelhos conectados → Conectar um aparelho.',
  'Aponte a câmera para este código.',
];
const ERRO_FIXO = {
  number_in_use: 'Este WhatsApp já está conectado em outra conta do Nexo. Fale com a Wolf.',
  evolution_unavailable: 'O servidor de WhatsApp não respondeu. Tente de novo em 1 min; se continuar, avise a Wolf.',
} as const;
type ErroFixo = keyof typeof ERRO_FIXO;

const INTERVALO_MS = 3000;
const FALHAS_ATE_PARAR = 3;

type Tela =
  // qr null = gerando (skeleton).
  | { tipo: 'qr'; qr: string | null }
  | { tipo: 'conectado'; phone: string | null }
  | { tipo: 'falhou' }
  | { tipo: 'erro'; erro: ErroFixo };

const ehErroFixo = (e: OnboardingErro): e is ErroFixo => e === 'number_in_use' || e === 'evolution_unavailable';

export function useAbaVisivel() {
  const [visivel, setVisivel] = useState(() => !document.hidden);
  useEffect(() => {
    const aoMudar = () => setVisivel(!document.hidden);
    document.addEventListener('visibilitychange', aoMudar);
    return () => document.removeEventListener('visibilitychange', aoMudar);
  }, []);
  return visivel;
}

/** O fluxo de conexão por QR (e por código). `aoConectar` recebe o telefone quando a
 *  Edge manda; `aoCair`, quando a conexão cai depois de conectar (o QR volta). */
export function ConectarPorQr({
  aoConectar,
  aoCair,
}: {
  aoConectar: (phone: string | null) => void;
  aoCair?: () => void;
}) {
  const visivel = useAbaVisivel();
  const [tela, setTela] = useState<Tela>({ tipo: 'qr', qr: null });
  const [caiu, setCaiu] = useState(false);
  const [comCodigo, setComCodigo] = useState(false);
  const falhas = useRef(0);
  const montado = useRef(true);
  // Os avisos para quem usa o componente ficam em ref: função nova a cada render do pai
  // não pode recriar o fluxo (reiniciaria o QR depois de conectar).
  const aoConectarRef = useRef(aoConectar);
  aoConectarRef.current = aoConectar;
  const aoCairRef = useRef(aoCair);
  aoCairRef.current = aoCair;
  const conectou = useCallback(
    (phone: string | null) => {
      falhas.current = 0;
      setCaiu(false);
      setTela((t) => ({ tipo: 'conectado', phone: phone ?? (t.tipo === 'conectado' ? t.phone : null) }));
      aoConectarRef.current(phone);
    },
    [],
  );

  // Falha que não é "número em uso" nem "servidor fora": conta; na terceira seguida, para.
  const falhou = useCallback((erro: OnboardingErro) => {
    if (ehErroFixo(erro)) {
      setTela({ tipo: 'erro', erro });
      return;
    }
    falhas.current += 1;
    if (falhas.current >= FALHAS_ATE_PARAR) setTela({ tipo: 'falhou' });
  }, []);

  const iniciar = useCallback(async () => {
    setTela({ tipo: 'qr', qr: null });
    const r = await api.whatsappStart();
    if (!montado.current) return;
    if ('error' in r) return falhou(r.error);
    if (r.status === 'connected') return conectou(r.phone);
    falhas.current = 0;
    setTela({ tipo: 'qr', qr: r.qr });
  }, [conectou, falhou]);

  useEffect(() => {
    montado.current = true;
    void iniciar();
    return () => {
      montado.current = false;
    };
  }, [iniciar]);

  // Poll de 3 s, uma chamada por vez. Com o QR na tela pede QR novo (troca sem aviso);
  // na aba do código ou depois de conectar, só o status (nunca recria a instância).
  // Para ao sair da tela, com a aba oculta (volta quando ela reaparece) e em erro.
  const fase = tela.tipo;
  useEffect(() => {
    if (!visivel || (fase !== 'qr' && fase !== 'conectado')) return;
    let vivo = true;
    let espera = 0;
    const comQr = fase === 'qr' && !comCodigo;
    const consultar = async () => {
      const r = await api.whatsappStatus(comQr ? { comQr: true } : {});
      if (!vivo) return;
      if ('error' in r) falhou(r.error);
      else if (r.status === 'connected') {
        if (fase !== 'conectado' || r.phone) conectou(r.phone ?? null);
      } else if (fase === 'conectado') {
        // Caiu depois de conectar: o QR volta.
        aoCairRef.current?.();
        setCaiu(true);
        void iniciar();
        return;
      } else {
        falhas.current = 0;
        if (r.qr) setTela({ tipo: 'qr', qr: r.qr });
      }
      espera = window.setTimeout(consultar, INTERVALO_MS);
    };
    espera = window.setTimeout(consultar, INTERVALO_MS);
    return () => {
      vivo = false;
      window.clearTimeout(espera);
    };
  }, [fase, comCodigo, visivel, conectou, falhou, iniciar]);

  const gerarCodigo = async (numero: string): Promise<ResultadoDoCodigo> => {
    const r = await api.whatsappPairingCode(numero);
    if ('error' in r) {
      if (ehErroFixo(r.error)) {
        setTela({ tipo: 'erro', erro: r.error });
        return null;
      }
      return { falhou: r.error === 'invalid_input' ? 'numero' : 'outro' };
    }
    if (r.status === 'connected') {
      conectou(r.phone);
      return null;
    }
    return { code: r.code };
  };

  const tentarDeNovo = () => {
    falhas.current = 0;
    void iniciar();
  };

  const conectado = tela.tipo === 'conectado';

  return (
    <>
        <div aria-live="polite" className="flex flex-col gap-3 empty:hidden">
          {caiu && !conectado && <Aviso>A conexão caiu. Leia o código de novo.</Aviso>}
          {tela.tipo === 'erro' && <Aviso>{ERRO_FIXO[tela.erro]}</Aviso>}
          {tela.tipo === 'falhou' && (
            <div className="flex flex-wrap items-center gap-3">
              <Aviso>Não conseguimos gerar o código agora.</Aviso>
              <Button variant="secondary" size="sm" onClick={tentarDeNovo}>
                Tentar de novo
              </Button>
            </div>
          )}
          {tela.tipo === 'erro' && tela.erro === 'evolution_unavailable' && (
            <Button variant="secondary" size="sm" className="self-start" onClick={tentarDeNovo}>
              Tentar de novo
            </Button>
          )}
          {conectado && (
            <p className="flex items-center gap-2 text-h2 text-text">
              <CircleCheck className="size-5 text-success" aria-hidden="true" />
              Conectado{tela.phone ? `: ${formatPhone(tela.phone)}` : ''}
            </p>
          )}
        </div>

        {tela.tipo === 'qr' && (
          <div className="flex flex-wrap items-center gap-10">
            <QrDoWhatsapp qr={tela.qr} />
            <ol className="flex min-w-[260px] flex-1 flex-col gap-[18px]">
              {INSTRUCOES.map((texto, i) => (
                <li key={texto} className="flex items-start gap-3.5">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary-soft text-body-strong font-bold text-primary-text">
                    {i + 1}
                  </span>
                  <span className="pt-0.5 text-h2 font-normal text-text">{texto}</span>
                </li>
              ))}
              <li>
                <button
                  type="button"
                  onClick={() => setComCodigo((v) => !v)}
                  aria-expanded={comCodigo}
                  className="flex items-center gap-1.5 rounded-sm text-body font-bold text-primary-text underline underline-offset-4 hover:decoration-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch"
                >
                  <Smartphone className="size-4" aria-hidden="true" />
                  Está configurando pelo celular? Conectar com código
                </button>
              </li>
            </ol>
          </div>
        )}

        {tela.tipo === 'qr' && comCodigo && <CodigoDePareamento gerar={gerarCodigo} />}
    </>
  );
}

function Aviso({ children }: { children: string }) {
  return (
    <p className="flex items-center gap-2 text-body text-danger">
      <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
      {children}
    </p>
  );
}
