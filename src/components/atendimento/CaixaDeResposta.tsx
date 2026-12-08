import { lazy, Suspense, useRef, useState, type KeyboardEvent } from 'react';
import { FileText, Mic, Paperclip, SendHorizontal, StickyNote } from 'lucide-react';
import { toast } from '@/lib/avisos';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { AVISO_FORA_DA_JANELA } from '@/lib/apiOficialNaTela';
import { ACCEPT_ANEXO, validarAnexo, type AnexoValido } from '@/lib/chatMedia';
import type { ModeloParaEnviar } from '@/services/api';

// O gravador (MediaRecorder e o diálogo dele) só baixa quando a pessoa clica para gravar (D23.1c).
const GravadorDeAudio = lazy(() => import('./GravadorDeAudio').then((m) => ({ default: m.GravadorDeAudio })));
// F103: o modal dos modelos só baixa quando a pessoa clica em "Enviar modelo".
const ModalDoModelo = lazy(() => import('./ModalDoModelo'));
// F110: o modal do anexo só baixa no primeiro arquivo escolhido.
const ModalDoAnexo = lazy(() => import('./ModalDoAnexo'));

const BOTAO_ICONE =
  'flex size-9 shrink-0 items-center justify-center rounded-control text-text-muted transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text disabled:pointer-events-none disabled:opacity-50 [@media(pointer:coarse)]:min-h-touch [@media(pointer:coarse)]:min-w-touch';

// docs/03-FLUXO.md §6: textarea + Enviar (Enter envia, Shift+Enter quebra); anexo e
// áudio como no antigo (ChatInterface.tsx:318-372). Com a IA atendendo, o campo fica
// travado com o aviso para assumir. F103: na API oficial, fora da janela de 24h, o texto
// livre, o anexo e o áudio travam e só sai modelo aprovado (como o InboxView.tsx:336-897
// da origin/main); a trava da IA vem antes. F155b: a aba "Nota interna" (InboxView.tsx:826-930):
// o mesmo campo grava uma nota só da equipe no contato (nunca vai ao WhatsApp), mesmo com a IA
// atendendo e fora da janela de 24h; sem anexo nem áudio; o texto fica se não gravar.
export function CaixaDeResposta({
  travadaPor,
  paraQuem,
  aoEnviar,
  aoAnexar,
  aoGravar,
  foraDaJanela = false,
  aoEnviarModelo,
  aoSalvarNota,
}: {
  /** Texto do campo travado (IA atendendo); null = livre. */
  travadaPor: string | null;
  paraQuem: string;
  aoEnviar: (texto: string) => void;
  aoAnexar: (file: File, valido: AnexoValido, legenda: string) => Promise<boolean>;
  aoGravar: (blob: Blob, mime: string) => Promise<void>;
  /** F103: API oficial e o contato sem falar pelo WhatsApp há mais de 24h. */
  foraDaJanela?: boolean;
  aoEnviarModelo?: (previa: string, modelo: ModeloParaEnviar) => Promise<void> | void;
  /** F155b: grava a nota interna; devolve a frase do erro, ou null quando gravou. Sem ela, sem a aba. */
  aoSalvarNota?: (texto: string) => Promise<string | null>;
}) {
  const [texto, setTexto] = useState('');
  const [anexo, setAnexo] = useState<{ file: File; valido: AnexoValido } | null>(null);
  // Montado depois do primeiro arquivo e mantido (o fechar continua animado).
  const [anexoUsado, setAnexoUsado] = useState(false);
  const [legenda, setLegenda] = useState('');
  const [subindo, setSubindo] = useState(false);
  const [gravando, setGravando] = useState(false);
  const arquivo = useRef<HTMLInputElement>(null);
  const [modelo, setModelo] = useState(false);
  const [modo, setModo] = useState<'responder' | 'nota'>('responder');
  const [salvandoNota, setSalvandoNota] = useState(false);
  const nota = modo === 'nota' && !!aoSalvarNota;
  const soModelo = !nota && travadaPor === null && foraDaJanela;
  const travada = !nota && (travadaPor !== null || soModelo);

  const enviar = async () => {
    if (travada || !texto.trim()) return;
    if (nota) {
      if (salvandoNota) return;
      setSalvandoNota(true);
      const erro = await aoSalvarNota!(texto);
      setSalvandoNota(false);
      if (erro) return void toast.error(erro); // o texto fica
      setTexto('');
      return void toast.success('Nota salva.');
    }
    aoEnviar(texto);
    setTexto('');
  };

  const aoTeclar = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void enviar();
    }
  };

  const escolher = (file: File | undefined) => {
    if (!file) return;
    const r = validarAnexo(file);
    if ('erro' in r) return void toast.error(r.erro);
    setLegenda('');
    setAnexoUsado(true);
    setAnexo({ file, valido: r });
  };

  const enviarAnexo = async () => {
    if (!anexo) return;
    setSubindo(true);
    const ok = await aoAnexar(anexo.file, anexo.valido, legenda);
    setSubindo(false);
    if (ok) setAnexo(null);
  };

  return (
    <div className="border-t border-divisor p-3.5">
      {aoSalvarNota && (
        <div role="group" aria-label="Tipo de envio" className="mb-2 flex gap-4">
          {(
            [
              ['responder', 'Responder'],
              ['nota', 'Nota interna'],
            ] as const
          ).map(([m, rotulo]) => (
            <button
              key={m}
              type="button"
              aria-pressed={modo === m}
              onClick={() => setModo(m)}
              className={cn(
                'border-b-2 pb-1 text-body transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch',
                modo === m ? (m === 'nota' ? 'border-warning font-bold text-text' : 'border-primary font-bold text-text') : 'border-transparent text-text-muted hover:text-text',
              )}
            >
              {rotulo}
            </button>
          ))}
        </div>
      )}
      {soModelo && (
        <div role="status" className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-tile bg-warning-soft px-3 py-2">
          <p className="min-w-0 flex-1 text-small font-bold text-warning">{AVISO_FORA_DA_JANELA}</p>
          <Button variant="secondary" size="sm" onClick={() => setModelo(true)}>
            <FileText aria-hidden="true" />
            Enviar modelo
          </Button>
        </div>
      )}
      <input
        ref={arquivo}
        type="file"
        accept={ACCEPT_ANEXO}
        aria-label="Arquivo para anexar"
        className="hidden"
        onChange={(e) => {
          escolher(e.target.files?.[0]);
          e.target.value = ''; // o mesmo arquivo pode ser escolhido de novo depois de barrado
        }}
      />
      <div className={cn('flex items-end gap-1.5 rounded-tile border p-1.5', nota ? 'border-warning/40 bg-warning-soft' : 'border-divisor bg-field')}>
        {!soModelo && !nota && (
          <>
            <button type="button" aria-label="Anexar arquivo" disabled={travada} onClick={() => arquivo.current?.click()} className={BOTAO_ICONE}>
              <Paperclip className="size-[18px]" aria-hidden="true" />
            </button>
            <button type="button" aria-label="Gravar áudio" disabled={travada} onClick={() => setGravando(true)} className={BOTAO_ICONE}>
              <Mic className="size-[18px]" aria-hidden="true" />
            </button>
          </>
        )}
        <label className="min-w-0 flex-1">
          <span className="sr-only">{nota ? 'Nota interna' : 'Mensagem'}</span>
          <textarea
            value={travada ? '' : texto}
            onChange={(e) => setTexto(e.target.value)}
            onKeyDown={aoTeclar}
            disabled={travada || salvandoNota}
            rows={1}
            placeholder={nota ? 'Nota visível só para a equipe…' : (travadaPor ?? (soModelo ? 'Fora da janela de 24h: use um modelo aprovado' : `Escreva para ${paraQuem}…`))}
            className="block max-h-40 min-h-9 w-full resize-none bg-transparent px-1.5 py-2 text-body text-text [field-sizing:content] placeholder:text-text-faint focus-visible:outline-none disabled:cursor-not-allowed"
          />
        </label>
        <Button
          variant="primary"
          size="icon"
          aria-label={nota ? 'Salvar nota interna' : 'Enviar'}
          disabled={travada || !texto.trim() || salvandoNota}
          onClick={() => void enviar()}
          className="size-9 rounded-control"
        >
          {nota ? <StickyNote aria-hidden="true" /> : <SendHorizontal aria-hidden="true" />}
        </Button>
      </div>

      {modelo && aoEnviarModelo && (
        <Suspense fallback={null}>
          <ModalDoModelo aberto aoFechar={() => setModelo(false)} aoEnviar={aoEnviarModelo} />
        </Suspense>
      )}
      {gravando && (
        <Suspense fallback={null}>
          <GravadorDeAudio open onClose={() => setGravando(false)} onEnviar={aoGravar} />
        </Suspense>
      )}
      {/* F110: o modal do anexo baixa no primeiro arquivo e fica montado depois (animação de fechar). */}
      {anexoUsado && (
        <Suspense fallback={null}>
          <ModalDoAnexo
            aberto={!!anexo}
            nome={anexo?.file.name ?? ''}
            legenda={legenda}
            aoMudarLegenda={setLegenda}
            subindo={subindo}
            aoCancelar={() => setAnexo(null)}
            aoEnviar={() => void enviarAnexo()}
          />
        </Suspense>
      )}
    </div>
  );
}
