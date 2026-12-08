import { useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Pencil } from 'lucide-react';
import { corDaEtapa } from '@/lib/corDaEtapa';
import { CARDS_POR_VEZ, ehTerminal, type EtapaDoFunil } from '@/lib/pipeline';
import { cn } from '@/lib/utils';
import { TIPO_DO_ARRASTO } from './CardDoNegocio';

// docs/04-DESIGN.md §8 "Coluna do Kanban": vidro, 264 px, raio 16 px, padding 10 px.
// Cabeçalho com a etiqueta da etapa e a contagem; o owner renomeia clicando no nome
// (etapa de sistema não muda de nome: o banco recusa).
// F153: a coluna vai até a altura do quadro e rola a própria lista por dentro, com o "Ver mais"
// no fim dela; no celular, tem a largura do quadro (uma por vez, com encaixe).
export function ColunaDoFunil({
  etapa,
  total,
  aceitaSoltar,
  recebeArrasto,
  podeRenomear,
  aoSoltar,
  aoRenomear,
  children,
  mostrados,
  carregandoMais = false,
  aoVerMais,
}: {
  etapa: EtapaDoFunil;
  total: number;
  // Há um card sendo arrastado que pode vir para esta coluna.
  aceitaSoltar: boolean;
  /** F202 · quem pode mexer no negócio (agent ou acima): só para ele a dica "Arraste um card…". */
  recebeArrasto: boolean;
  podeRenomear: boolean;
  aoSoltar: (dealId: string) => void;
  aoRenomear: (titulo: string) => void;
  children: ReactNode;
  /** Cards já carregados (o total vem da `pipeline_resumo`). */
  mostrados: number;
  carregandoMais?: boolean;
  aoVerMais: () => void;
}) {
  const [sobre, setSobre] = useState(false);
  const [editando, setEditando] = useState<string | null>(null);
  // Esc cancela; Enter só tira o foco: quem salva é o blur, uma vez só.
  const cancelou = useRef(false);
  const idTitulo = `coluna-${etapa.id}`;

  const permitir = (e: DragEvent) => {
    if (!aceitaSoltar) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setSobre(true);
  };
  const soltar = (e: DragEvent) => {
    setSobre(false);
    if (!aceitaSoltar) return;
    e.preventDefault();
    const id = e.dataTransfer.getData(TIPO_DO_ARRASTO);
    if (id) aoSoltar(id);
  };
  const salvarNome = () => {
    const t = editando?.trim();
    setEditando(null);
    if (cancelou.current) {
      cancelou.current = false;
      return;
    }
    if (t && t !== etapa.title) aoRenomear(t);
  };

  const etiqueta = (
    <>
      {/* Ponto na cor da etapa (docs/04-DESIGN.md §8, tokens `--stage-*`). */}
      <span className="h-[7px] w-[7px] shrink-0 rounded-full" style={{ background: `var(--stage-${corDaEtapa(etapa.color)})` }} aria-hidden="true" />
      <span className="truncate">{etapa.title}</span>
    </>
  );
  const CLASSE_ETIQUETA = 'flex h-6 min-w-0 items-center gap-1.5 rounded-[8px] bg-primary-soft px-2 text-body-strong font-bold text-primary-text';

  return (
    <section
      aria-labelledby={idTitulo}
      onDragOver={permitir}
      onDragEnter={permitir}
      onDragLeave={() => setSobre(false)}
      onDrop={soltar}
      className={cn(
        'vidro flex max-h-full w-[264px] shrink-0 snap-start flex-col gap-2 rounded-[16px] p-2.5 transition-shadow duration-150 ease-out max-md:w-full',
        sobre && 'ring-2 ring-primary-text',
      )}
    >
      <header className="flex shrink-0 items-center gap-2 px-1 pt-0.5">
        {editando !== null ? (
          <input
            autoFocus
            aria-label={`Novo nome da etapa ${etapa.title}`}
            value={editando}
            maxLength={60}
            onChange={(e) => setEditando(e.target.value)}
            onBlur={salvarNome}
            onKeyDown={(e) => {
              if (e.key === 'Escape') cancelou.current = true;
              if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
            }}
            className="h-7 min-w-0 flex-1 rounded-[8px] border border-primary-text bg-field px-2 text-body-strong text-text focus-visible:outline-none"
          />
        ) : podeRenomear ? (
          <h2 id={idTitulo} className="min-w-0">
            <button
              type="button"
              title="Renomear etapa"
              onClick={() => setEditando(etapa.title)}
              className={cn(CLASSE_ETIQUETA, 'group transition-colors duration-150 ease-out hover:bg-primary-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text')}
            >
              {etiqueta}
              <Pencil className="size-3 shrink-0 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true" />
              <span className="sr-only"> (renomear)</span>
            </button>
          </h2>
        ) : (
          <h2 id={idTitulo} className={CLASSE_ETIQUETA}>
            {etiqueta}
          </h2>
        )}
        <span className="text-small font-bold tabular-nums text-text-faint">{total.toLocaleString('pt-BR')}</span>
      </header>
      {total === 0 ? (
        <div className="flex flex-col items-center gap-0.5 rounded-tile border-[1.5px] border-dashed border-border-strong px-3 py-5 text-center text-small text-text-muted">
          <p>Nenhum negócio aqui.</p>
          {!ehTerminal(etapa) && recebeArrasto && <p>Arraste um card pra esta etapa.</p>}
        </div>
      ) : (
        <div data-lista-da-coluna className="-mx-1 flex min-h-0 flex-col gap-2 overflow-y-auto overscroll-y-contain px-1 pb-0.5">
          <ul className="flex flex-col gap-2">{children}</ul>
          {total > mostrados && (
            <button
              type="button"
              onClick={aoVerMais}
              disabled={carregandoMais}
              aria-busy={carregandoMais}
              className="flex h-8 items-center justify-center rounded-control text-body-strong text-text-muted transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-text disabled:pointer-events-none disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch"
            >
              Ver mais {Math.min(CARDS_POR_VEZ, total - mostrados)}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
