import { useState } from 'react';
import { ChevronLeft, ChevronRight, LoaderCircle, MessageCircle, MoreHorizontal, Pencil } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { IconeDaOrigem } from '@/components/pipeline/OrigemDoContato';
import { useCelular } from '@/hooks/useCelular';
import { iniciais } from '@/lib/iniciais';
import { cn, formatPhone } from '@/lib/utils';
import type { ContatoDaLista } from '@/services/api';
import { EtiquetaDaEtapa } from './EtiquetaDaEtapa';

// docs/03-FLUXO.md §8 (D25.1): a lista da referência v15 (Contato · Origem · Etapa ·
// Responsável · Última interação · Ações). No celular, cartões. Clicar no contato abre o
// painel (`/contatos/:id`). O menu "Ações" tem "Abrir conversa" e "Editar" (o editar do
// antigo, src/components/contacts/ContactsView.tsx:340); quem não edita não vê o item.

const ITEM_DO_MENU =
  'flex min-h-10 w-full items-center gap-2 rounded-control px-2.5 text-left text-body text-text transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-text-muted';
const BOTAO_ICONE =
  'flex size-[30px] shrink-0 items-center justify-center rounded-control text-text-faint transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text disabled:pointer-events-none disabled:opacity-40 [@media(pointer:coarse)]:size-touch';

export type Quando = (iso: string | null) => { curto: string; data: string } | null;

function Avatar({ nome, pequeno }: { nome: string; pequeno?: boolean }) {
  return (
    <span aria-hidden="true" className={cn('flex shrink-0 items-center justify-center rounded-full bg-primary-soft font-bold text-primary-text', pequeno ? 'size-[26px] text-[9.5px]' : 'size-[34px] text-[11.5px]')}>
      {iniciais(nome)}
    </span>
  );
}

function Responsavel({ nome }: { nome: string | null }) {
  if (!nome)
    return (
      <span title="Sem responsável" className="flex size-[26px] items-center justify-center rounded-full border-[1.5px] border-dashed border-border-strong text-[12px] text-text-faint">
        ?<span className="sr-only">Sem responsável</span>
      </span>
    );
  return (
    <span title={nome} className="flex size-[26px] items-center justify-center rounded-full bg-primary text-[9.5px] font-bold text-primary-foreground">
      {iniciais(nome)}
      <span className="sr-only">{nome}</span>
    </span>
  );
}

function MenuDeAcoes({ contato, aoAbrirConversa, aoEditar }: { contato: ContatoDaLista; aoAbrirConversa: (id: string) => void; aoEditar?: (id: string) => Promise<void> | void }) {
  const [aberto, setAberto] = useState(false);
  // O modal de editar baixa no primeiro uso: o item gira até ele chegar e o menu fecha.
  const [baixando, setBaixando] = useState(false);
  return (
    <Popover open={aberto} onOpenChange={setAberto}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`Ações de ${contato.nome}`} className={BOTAO_ICONE}>
          <MoreHorizontal className="size-4" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-52 p-1.5">
        <button
          type="button"
          className={ITEM_DO_MENU}
          onClick={() => {
            setAberto(false);
            aoAbrirConversa(contato.id);
          }}
        >
          <MessageCircle aria-hidden="true" />
          Abrir conversa
        </button>
        {aoEditar && (
          <button
            type="button"
            className={ITEM_DO_MENU}
            aria-busy={baixando || undefined}
            disabled={baixando}
            onClick={async () => {
              setBaixando(true);
              try {
                await aoEditar(contato.id);
              } finally {
                setBaixando(false);
                setAberto(false);
              }
            }}
          >
            {baixando ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Pencil aria-hidden="true" />}
            Editar
          </button>
        )}
      </PopoverContent>
    </Popover>
  );
}

export function ListaDeContatos({
  contatos,
  selecionado,
  quando,
  rotulo,
  pagina,
  paginas,
  aoPaginar,
  aoAbrir,
  aoAbrirConversa,
  aoEditar,
}: {
  contatos: ContatoDaLista[];
  selecionado: string | null;
  quando: Quando;
  rotulo: string;
  pagina: number;
  paginas: number;
  aoPaginar: (p: number) => void;
  aoAbrir: (id: string) => void;
  aoAbrirConversa: (id: string) => void;
  aoEditar?: (id: string) => Promise<void> | void;
}) {
  // Só um dos dois no DOM (a tabela e os cartões juntos dobravam o DOM da página).
  const celular = useCelular(767);
  return (
    <>
      {/* Desktop: tabela. */}
      {!celular && (
      <table className="w-full border-collapse">
        <thead>
          <tr className="bg-field text-left text-[11px] font-bold uppercase tracking-[0.06em] text-text-faint">
            <th scope="col" className="px-4 py-2.5">Contato</th>
            <th scope="col" className="w-[70px] px-4 py-2.5">Origem</th>
            <th scope="col" className="px-4 py-2.5">Etapa</th>
            <th scope="col" className="w-[110px] px-4 py-2.5">Responsável</th>
            <th scope="col" className="px-4 py-2.5">Última interação</th>
            <th scope="col" className="w-[52px] px-2 py-2.5">
              <span className="sr-only">Ações</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {contatos.map((c) => {
            const q = quando(c.ultimaInteracao);
            const on = c.id === selecionado;
            return (
              <tr key={c.id} aria-current={on ? 'true' : undefined} className={cn('border-t border-divisor', on && 'bg-primary-soft')}>
                <td className="h-[52px] px-4">
                  <button type="button" onClick={() => aoAbrir(c.id)} className="flex min-w-0 items-center gap-2.5 rounded-control text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text">
                    <Avatar nome={c.nome} />
                    <span className="min-w-0">
                      <span className="block truncate text-body font-bold text-text hover:underline">{c.nome}</span>
                      {c.telefone && <span className="block text-small tabular-nums text-text-muted">{formatPhone(c.telefone)}</span>}
                    </span>
                  </button>
                </td>
                <td className="px-4">{c.origem ? <IconeDaOrigem origem={c.origem} /> : <span className="text-text-faint">—</span>}</td>
                <td className="max-w-[180px] px-4">
                  <EtiquetaDaEtapa nome={c.etapaNome} tipo={c.etapaTipo} />
                </td>
                <td className="px-4">
                  <Responsavel nome={c.responsavel} />
                </td>
                <td className="px-4">
                  {q ? (
                    <>
                      <span className="block text-body font-semibold text-text">{q.curto}</span>
                      <span className="block text-small tabular-nums text-text-muted">{q.data}</span>
                    </>
                  ) : (
                    <span className="text-text-faint">—</span>
                  )}
                </td>
                <td className="px-2">
                  <MenuDeAcoes contato={c} aoAbrirConversa={aoAbrirConversa} aoEditar={aoEditar} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      )}

      {/* Celular: cartões. */}
      {celular && (
      <ul>
        {contatos.map((c) => {
          const q = quando(c.ultimaInteracao);
          return (
            <li key={c.id} className={cn('flex items-center gap-2 border-t border-divisor px-3 py-2.5 first:border-t-0', c.id === selecionado && 'bg-primary-soft')}>
              <button type="button" onClick={() => aoAbrir(c.id)} className="flex min-h-touch min-w-0 flex-1 items-center gap-2.5 rounded-control text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text">
                <Avatar nome={c.nome} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-bold text-text">{c.nome}</span>
                  <span className="flex items-center gap-1.5 text-small text-text-muted">
                    <span className="truncate tabular-nums">{c.telefone ? formatPhone(c.telefone) : 'Sem telefone'}</span>
                    {q && <span className="shrink-0">· {q.curto}</span>}
                  </span>
                  <span className="mt-1 flex">
                    <EtiquetaDaEtapa nome={c.etapaNome} tipo={c.etapaTipo} />
                  </span>
                </span>
              </button>
              <MenuDeAcoes contato={c} aoAbrirConversa={aoAbrirConversa} aoEditar={aoEditar} />
            </li>
          );
        })}
      </ul>
      )}

      <div className="flex items-center gap-2 border-t border-divisor px-4 py-3 text-text-muted">
        <span className="text-small tabular-nums">{rotulo}</span>
        <span className="flex-1" />
        <button type="button" aria-label="Página anterior" disabled={pagina <= 1} onClick={() => aoPaginar(pagina - 1)} className={BOTAO_ICONE}>
          <ChevronLeft className="size-4" aria-hidden="true" />
        </button>
        <button type="button" aria-label="Próxima página" disabled={pagina >= paginas} onClick={() => aoPaginar(pagina + 1)} className={BOTAO_ICONE}>
          <ChevronRight className="size-4" aria-hidden="true" />
        </button>
      </div>
    </>
  );
}
