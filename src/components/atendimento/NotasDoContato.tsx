import { useId, useState } from 'react';
import { StickyNote } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/avisos';
import { quandoDaNota } from '@/lib/negocioDaConversa';
import type { NotaDoContato } from '@/services/frente/atendimento';

// F155b · As notas do contato no painel, como o LeadNotes da main (lead/LeadNotes.tsx): o campo
// "Escreva uma nota..." com "Salvar nota" para quem pode anotar (owner, admin e o atendente nos
// contatos dele; quem recusa de verdade é a RLS de `notes`) e a lista "Notas", da mais nova para
// a mais antiga, com o texto e quando foi escrita no fuso da empresa (sem fuso, sem data; a main
// usava o fuso do navegador). Visualizador lê, não escreve.

export function NotasDoContato({
  carga,
  notas,
  fuso,
  podeAnotar,
  aoSalvar,
  tentarDeNovo,
}: {
  carga: 'carregando' | 'pronto' | 'erro';
  notas: NotaDoContato[];
  fuso: string | null;
  podeAnotar: boolean;
  /** Devolve a frase do erro, ou null quando gravou. */
  aoSalvar: (texto: string) => Promise<string | null>;
  tentarDeNovo: () => void;
}) {
  const [texto, setTexto] = useState('');
  const [salvando, setSalvando] = useState(false);
  const idDoCampo = useId();

  const salvar = async () => {
    if (!texto.trim() || salvando) return;
    setSalvando(true);
    const erro = await aoSalvar(texto);
    setSalvando(false);
    // Quem escreveu não perde o que escreveu.
    if (erro) return void toast.error(erro);
    setTexto('');
  };

  return (
    <section aria-label="Notas" className="flex flex-col gap-2 border-t border-divisor pt-4">
      <h3 className="flex items-center gap-1.5 text-label uppercase tracking-[.08em] text-text-muted">
        <StickyNote className="size-3.5" aria-hidden="true" />
        Notas
      </h3>
      {podeAnotar && (
        <div className="flex flex-col overflow-hidden rounded-tile border border-divisor bg-field focus-within:ring-2 focus-within:ring-primary-text">
          <label htmlFor={idDoCampo} className="sr-only">
            Nova nota
          </label>
          <textarea
            id={idDoCampo}
            rows={3}
            value={texto}
            placeholder="Escreva uma nota..."
            disabled={salvando}
            onChange={(e) => setTexto(e.target.value)}
            className="min-h-[72px] w-full resize-none bg-transparent px-3 py-2 text-body text-text placeholder:text-text-faint focus-visible:outline-none max-md:text-[16px]"
          />
          <div className="flex justify-end border-t border-divisor px-2 py-1.5">
            <Button variant="secondary" size="sm" carregando={salvando} disabled={!texto.trim() || salvando} onClick={() => void salvar()}>
              {salvando ? 'Salvando…' : 'Salvar nota'}
            </Button>
          </div>
        </div>
      )}
      {carga === 'carregando' && notas.length === 0 ? (
        <div className="h-14 animate-pulse rounded-tile bg-field" aria-hidden="true" />
      ) : carga === 'erro' ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-body text-text-muted">Não carregou as notas.</p>
          <Button variant="secondary" size="sm" onClick={tentarDeNovo}>
            Tentar de novo
          </Button>
        </div>
      ) : notas.length === 0 ? (
        <p className="text-body text-text-muted">Nenhuma nota ainda.</p>
      ) : (
        <ul aria-label="Notas do contato" className="flex flex-col gap-2">
          {notas.map((n) => {
            const quando = quandoDaNota(n.created_at, fuso);
            return (
              <li key={n.id} className="rounded-tile border border-divisor bg-field px-3 py-2">
                <p className="whitespace-pre-wrap break-words text-body text-text">{n.body}</p>
                {quando && <p className="mt-1 text-small tabular-nums text-text-faint">{quando}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
