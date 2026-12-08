import { useRef, useState, type DragEvent } from 'react';
import { ArrowDown, ArrowUp, GripVertical, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export const MAXIMO_DE_PERGUNTAS = 5;

const BOTAO_ICONE =
  'flex size-8 shrink-0 items-center justify-center rounded-sm text-text-faint transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text disabled:pointer-events-none disabled:opacity-40 [@media(pointer:coarse)]:min-h-touch [@media(pointer:coarse)]:min-w-touch';

// docs/03-FLUXO.md §4, Passo 3 · "Perguntas de qualificação": de 0 a 5, na ordem
// (arrastar ou "Mover para cima"/"Mover para baixo"), remover e "Adicionar pergunta".
export function PerguntasDeQualificacao({
  perguntas,
  aoMudar,
  doPlaybook,
}: {
  perguntas: string[];
  aoMudar: (perguntas: string[]) => void;
  doPlaybook: boolean;
}) {
  const arrastando = useRef<number | null>(null);
  const [alvo, setAlvo] = useState<number | null>(null);
  const campos = useRef<(HTMLInputElement | null)[]>([]);

  const mover = (de: number, para: number) => {
    if (para < 0 || para >= perguntas.length || de === para) return;
    const nova = [...perguntas];
    const [item] = nova.splice(de, 1);
    nova.splice(para, 0, item);
    aoMudar(nova);
  };

  const soltar = (e: DragEvent, i: number) => {
    e.preventDefault();
    if (arrastando.current !== null) mover(arrastando.current, i);
    arrastando.current = null;
    setAlvo(null);
  };

  const adicionar = () => {
    aoMudar([...perguntas, '']);
    // O campo novo recebe o foco depois de aparecer.
    requestAnimationFrame(() => campos.current[perguntas.length]?.focus());
  };

  return (
    <div className="flex flex-col gap-2">
      <ol className="flex flex-col gap-2">
        {perguntas.map((pergunta, i) => (
          <li
            key={i}
            draggable
            onDragStart={(e) => {
              arrastando.current = i;
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setAlvo(i);
            }}
            onDragLeave={() => setAlvo((a) => (a === i ? null : a))}
            onDrop={(e) => soltar(e, i)}
            onDragEnd={() => {
              arrastando.current = null;
              setAlvo(null);
            }}
            className={cn(
              'flex items-center gap-1.5 rounded-control border border-border-strong bg-field pl-2 pr-1',
              alvo === i && 'border-primary-text',
            )}
          >
            <GripVertical className="size-4 shrink-0 cursor-grab text-text-faint" aria-hidden="true" />
            <Input
              ref={(el) => (campos.current[i] = el)}
              value={pergunta}
              onChange={(e) => aoMudar(perguntas.map((p, j) => (j === i ? e.target.value : p)))}
              aria-label={`Pergunta ${i + 1}`}
              className="h-10 min-w-0 flex-1 border-0 bg-transparent px-1 focus-visible:ring-0 focus-visible:ring-offset-0"
            />
            <button type="button" className={BOTAO_ICONE} onClick={() => mover(i, i - 1)} disabled={i === 0} aria-label="Mover para cima">
              <ArrowUp className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              className={BOTAO_ICONE}
              onClick={() => mover(i, i + 1)}
              disabled={i === perguntas.length - 1}
              aria-label="Mover para baixo"
            >
              <ArrowDown className="size-4" aria-hidden="true" />
            </button>
            <button type="button" className={BOTAO_ICONE} onClick={() => aoMudar(perguntas.filter((_, j) => j !== i))} aria-label="Remover pergunta">
              <X className="size-4" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ol>
      {perguntas.length < MAXIMO_DE_PERGUNTAS && (
        <Button type="button" variant="secondary" size="sm" className="self-start" onClick={adicionar}>
          <Plus aria-hidden="true" />
          Adicionar pergunta
        </Button>
      )}
      {doPlaybook && <p className="text-small text-text-faint">Tiramos estas perguntas do playbook que você colou no passo 1.</p>}
    </div>
  );
}
