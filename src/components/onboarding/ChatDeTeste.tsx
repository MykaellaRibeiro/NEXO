import { useEffect, useRef, type FormEvent, type RefObject } from 'react';
import { SendHorizontal, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export interface MensagemDoChat {
  role: 'contact' | 'ai';
  content: string;
}

// docs/03-FLUXO.md §4, Passo 4: atalhos acima do campo (clicar envia).
const ATALHOS = ['Quanto custa?', 'Quero comprar', 'Quero falar com uma pessoa'];

// Balões do DESIGN §8: cliente à esquerda; a IA à direita com o nome dela acima.
const BALAO = 'max-w-[78%] rounded-[16px] px-3.5 py-2.5 text-body leading-[21px] whitespace-pre-wrap';
const BALAO_CLIENTE = 'self-start rounded-bl-[4px] border border-border bg-surface text-text dark:bg-field';
const BALAO_IA =
  'self-end rounded-br-[4px] border border-[color-mix(in_srgb,var(--primary-text)_25%,transparent)] bg-primary-soft text-text';

export function ChatDeTeste({
  mensagens,
  nomeDaIa,
  digitando,
  texto,
  aoMudarTexto,
  aoEnviar,
  bloqueado,
  erro,
  campo,
}: {
  mensagens: MensagemDoChat[];
  nomeDaIa: string;
  digitando: boolean;
  texto: string;
  aoMudarTexto: (texto: string) => void;
  aoEnviar: (texto: string) => void;
  bloqueado: boolean;
  erro: string | null;
  campo: RefObject<HTMLInputElement>;
}) {
  const fim = useRef<HTMLDivElement>(null);
  useEffect(() => {
    fim.current?.scrollIntoView({ block: 'nearest' });
  }, [mensagens.length, digitando]);

  const enviar = (e: FormEvent) => {
    e.preventDefault();
    if (texto.trim() && !digitando && !bloqueado) aoEnviar(texto.trim());
  };

  return (
    <section aria-label="Chat de teste" className="vidro flex min-w-0 flex-[1_1_520px] flex-col overflow-hidden">
      <div className="flex max-h-[60dvh] min-h-[440px] flex-1 flex-col gap-3 overflow-y-auto p-[22px]" aria-live="polite">
        {mensagens.map((m, i) =>
          m.role === 'contact' ? (
            <p key={i} className={cn(BALAO, BALAO_CLIENTE)}>
              {m.content}
            </p>
          ) : (
            <div key={i} className={cn(BALAO, BALAO_IA)}>
              <p className="mb-1 flex items-center gap-1 text-[11px] font-bold leading-4 text-primary-text">
                <Sparkles className="size-3" aria-hidden="true" />
                {nomeDaIa}
              </p>
              <p>{m.content}</p>
            </div>
          ),
        )}
        {digitando && (
          <div className={cn(BALAO, BALAO_IA, 'px-4 py-3')} role="status" aria-label={`${nomeDaIa} está digitando`}>
            <span className="inline-flex gap-1" aria-hidden="true">
              <i className="size-1.5 rounded-full bg-primary-text opacity-90 motion-safe:animate-pulse" />
              <i className="size-1.5 rounded-full bg-primary-text opacity-60 motion-safe:animate-pulse" />
              <i className="size-1.5 rounded-full bg-primary-text opacity-30 motion-safe:animate-pulse" />
            </span>
          </div>
        )}
        <div ref={fim} />
      </div>
      <div className="flex flex-col gap-2.5 border-t border-divisor px-4 py-3.5">
        {erro && (
          <p role="alert" className="text-small text-danger">
            {erro}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {ATALHOS.map((a) => (
            <button
              key={a}
              type="button"
              disabled={digitando || bloqueado}
              onClick={() => aoEnviar(a)}
              className="rounded-full border border-border-strong px-3 py-1 text-small font-bold text-text-muted transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text disabled:pointer-events-none disabled:opacity-50 [@media(pointer:coarse)]:min-h-touch"
            >
              {a}
            </button>
          ))}
        </div>
        <form noValidate onSubmit={enviar} className="flex gap-2">
          <Input
            ref={campo}
            value={texto}
            maxLength={1000}
            onChange={(e) => aoMudarTexto(e.target.value)}
            placeholder="Escreva como cliente…"
            aria-label="Escreva como cliente…"
            className="h-11 flex-1 bg-field"
          />
          <Button type="submit" variant="secondary" className="h-11" disabled={!texto.trim() || digitando || bloqueado}>
            <SendHorizontal aria-hidden="true" />
            Enviar
          </Button>
        </form>
      </div>
    </section>
  );
}
