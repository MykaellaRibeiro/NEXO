import { memo, useState, type UIEvent } from 'react';
import { MoreVertical, Search, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { iniciais, PASTAS, rotuloDoStatus, type Pasta, type TomDoStatus } from '@/lib/atendimento';
import { cn, formatPhone } from '@/lib/utils';
import { horaOuDataDaLista } from '@/lib/datasDaConversa';
import type { EtiquetaDoNegocio } from '@/lib/estadoDoNegocio';
import { prefixoDaUltima } from '@/lib/prefixoDaUltima';
import type { UIConversation } from '@/types';

const TOM: Record<TomDoStatus, string> = {
  ia: 'bg-primary-soft text-primary-text',
  humano: 'bg-field text-text-muted',
  pausada: 'bg-warning-soft text-warning',
};
// #47 (e75): tom da etiqueta do negócio (Ganho/Perdido), junto da de status na mesma linha.
const TOM_NEGOCIO: Record<EtiquetaDoNegocio['tom'], string> = {
  ganho: 'bg-success-soft text-success',
  perdido: 'bg-danger-soft text-danger',
};

/** Etiqueta de 20 px (docs/04-DESIGN.md §8 Atendimento). F127: `memo` (props primitivas): a lista
 *  não a refaz a cada mudança de estado da tela. */
export const EtiquetaDoStatus = memo(function EtiquetaDoStatus({ texto, tom }: { texto: string; tom: TomDoStatus }) {
  return (
    <span className={cn('inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-full px-[7px] text-[11px] font-bold', TOM[tom])}>
      {tom === 'ia' && <Sparkles className="size-3" aria-hidden="true" />}
      {texto}
    </span>
  );
});

/** #47 (e75): "Ganho" ou "Perdido: <motivo>" do negócio mais recente do contato — mesma etiqueta
 *  de 20 px, junto da de status (`EtiquetaDoStatus`) na mesma linha. */
export const EtiquetaDoNegocioChip = memo(function EtiquetaDoNegocioChip({ texto, tom }: EtiquetaDoNegocio) {
  return <span className={cn('inline-flex h-5 max-w-full items-center truncate whitespace-nowrap rounded-full px-[7px] text-[11px] font-bold', TOM_NEGOCIO[tom])}>{texto}</span>;
});

/** "Contato apagado" (D23.2, contrato item 5): mesma etiqueta de 20 px, em `--danger`. */
export function EtiquetaDeApagado() {
  return <span className="inline-flex h-5 items-center whitespace-nowrap rounded-full bg-danger-soft px-[7px] text-[11px] font-bold text-danger">Contato apagado</span>;
}

/** Avatar 36 px com o ponto do canal (WhatsApp) em `--success`. F127: `memo` (props primitivas). */
export const AvatarDoContato = memo(function AvatarDoContato({ nome, tamanho = 36 }: { nome: string; tamanho?: number }) {
  return (
    <span
      className="relative flex shrink-0 items-center justify-center rounded-full bg-primary-soft text-[12px] font-extrabold text-primary-text"
      style={{ width: tamanho, height: tamanho }}
      aria-hidden="true"
    >
      {iniciais(nome)}
      <span className="absolute -bottom-0.5 -right-0.5 size-3.5 rounded-full bg-success ring-2 ring-[var(--bg)]" />
    </span>
  );
});

export const nomeDaConversa = (c: Pick<UIConversation, 'contactName' | 'contactPhone'>) =>
  c.contactName.trim() || (c.contactPhone ? formatPhone(c.contactPhone) : 'Sem nome');

/** #30 (e70) · igual ao menu da InboxView.tsx da main: uma ação, alternar "não lida". */
function MenuDaConversa({ naoLida, aoAlternar }: { naoLida: boolean; aoAlternar: () => void }) {
  const [aberto, setAberto] = useState(false);
  return (
    <Popover open={aberto} onOpenChange={setAberto}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Mais ações da conversa"
          onClick={(e) => e.stopPropagation()}
          className="flex size-7 shrink-0 items-center justify-center rounded-sm text-text-faint hover:bg-surface-hover hover:text-text-muted"
        >
          <MoreVertical className="size-4" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-auto p-1">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setAberto(false);
            aoAlternar();
          }}
          className="w-full whitespace-nowrap rounded-sm px-3 py-2 text-left text-small hover:bg-surface-hover"
        >
          {naoLida ? 'Marcar como lida' : 'Marcar como não lida'}
        </button>
      </PopoverContent>
    </Popover>
  );
}

// docs/03-FLUXO.md §6 (D23.1): busca no navegador sobre as 50 conversas carregadas,
// pastas Todas · Sem responsável · Minhas · IA atendendo e os itens. D23.2: a contagem de
// "Sem responsável" vem do banco (sem ela, a pasta fica sem número) e `aviso` diz quando a
// pasta mostra só as 50 mais recentes.
export function ListaDeConversas({
  carga,
  tentarDeNovo,
  todas,
  aviso,
  visiveis,
  contagens,
  pasta,
  aoPasta,
  busca,
  aoBuscar,
  abertaId,
  aoAbrir,
  meuId,
  nomeDoMembro,
  meuUserId,
  nomeDoUsuario,
  negocioDoContato,
  fuso,
  podeAgir,
  aoMarcarNaoLida,
  temMais,
  carregandoMais,
  aoCarregarMais,
}: {
  carga: 'carregando' | 'erro' | 'pronto';
  tentarDeNovo: () => void;
  todas: number;
  aviso: string | null;
  visiveis: UIConversation[];
  contagens: Record<Pasta, number | null>;
  pasta: Pasta;
  aoPasta: (p: Pasta) => void;
  busca: string;
  aoBuscar: (b: string) => void;
  abertaId: string | null;
  aoAbrir: (id: string) => void;
  meuId: string | null;
  nomeDoMembro: (id: string) => string | null;
  /** #20 (e71): auth.uid() de quem está logado, e o nome pelo mesmo id (não o `team_members.id`
   *  de `meuId`) — é o que `metadata.enviado_por` grava. */
  meuUserId: string | null;
  nomeDoUsuario: (userId: string) => string | null;
  /** #47 (e75): etiqueta do negócio mais recente do contato; `null` = sem negócio, aberto, ou
   *  ainda não lido (sem etiqueta). */
  negocioDoContato: (contactId: string) => EtiquetaDoNegocio | null;
  /** F104/F56: a hora (hoje) ou a data da última mensagem no fuso da empresa; sem fuso, nada. */
  fuso: string | null;
  /** #30 (e70): esconder é só tela (RLS/RPC recusa quem não pode). */
  podeAgir: boolean;
  aoMarcarNaoLida: (id: string) => void;
  /** #10 (PORT-A2, e48): "Carregar mais conversas" — só na lista paginada (sem busca; a
   *  busca já devolve até 200 numa chamada). */
  temMais: boolean;
  carregandoMais: boolean;
  aoCarregarMais: () => void;
}) {
  const agora = new Date();
  // #10 (PORT-A2, e48): rolagem até perto do fim também carrega mais, como o botão.
  const aoRolar = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (temMais && !carregandoMais && !busca.trim() && el.scrollHeight - el.scrollTop - el.clientHeight < 200) aoCarregarMais();
  };
  return (
    <section aria-label="Conversas" className="vidro flex min-h-0 flex-col overflow-hidden rounded-panel">
      <div className="flex flex-col gap-2.5 p-3.5 pb-3">
        <label className="flex h-10 items-center gap-2 rounded-control border border-divisor bg-field px-3">
          <Search className="size-4 shrink-0 text-text-faint" aria-hidden="true" />
          <span className="sr-only">Buscar conversa</span>
          <input
            type="search"
            value={busca}
            onChange={(e) => aoBuscar(e.target.value)}
            placeholder="Buscar nome, telefone ou mensagem"
            className="h-full min-w-0 flex-1 bg-transparent text-body text-text placeholder:text-text-faint focus-visible:outline-none"
          />
        </label>
        <div role="group" aria-label="Pastas" className="flex flex-wrap gap-1.5">
          {PASTAS.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={pasta === p.id}
              onClick={() => aoPasta(p.id)}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-small font-semibold transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch',
                pasta === p.id ? 'border-transparent bg-primary-soft font-bold text-primary-text' : 'border-divisor text-text-muted hover:bg-surface-hover',
              )}
            >
              {p.id === 'ia' && <Sparkles className="size-3" aria-hidden="true" />}
              {p.rotulo}
              {carga === 'pronto' && contagens[p.id] !== null && <b className="font-extrabold tabular-nums">{contagens[p.id]}</b>}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto" onScroll={aoRolar}>
        {carga === 'carregando' && (
          <ul aria-busy="true" aria-label="Carregando conversas">
            {Array.from({ length: 8 }, (_, i) => (
              <li key={i} className="flex gap-2.5 border-t border-divisor px-3.5 py-3">
                <span className="size-9 shrink-0 animate-pulse rounded-full bg-surface-hover" />
                <span className="flex flex-1 flex-col gap-1.5">
                  <span className="h-3.5 w-2/5 animate-pulse rounded-sm bg-surface-hover" />
                  <span className="h-3 w-4/5 animate-pulse rounded-sm bg-surface-hover" />
                </span>
              </li>
            ))}
          </ul>
        )}

        {carga === 'erro' && (
          <div role="alert" className="flex flex-col items-start gap-3 border-t border-divisor p-4">
            <p className="text-body text-text-muted">Não carregou a lista.</p>
            <Button variant="secondary" size="sm" onClick={tentarDeNovo}>
              Tentar de novo
            </Button>
          </div>
        )}

        {carga === 'pronto' && visiveis.length === 0 && (
          <p className="border-t border-divisor p-4 text-body text-text-muted">
            {todas === 0
              ? 'Nenhuma conversa ainda. Elas aparecem aqui quando alguém manda mensagem no WhatsApp.'
              : busca.trim()
                ? `Nada encontrado para "${busca.trim()}".`
                : 'Nenhuma conversa nesta pasta.'}
          </p>
        )}

        {carga === 'pronto' && visiveis.length > 0 && aviso && <p className="border-t border-divisor px-3.5 py-2 text-small text-text-muted">{aviso}</p>}

        {carga === 'pronto' && visiveis.length > 0 && (
          <ul>
            {visiveis.map((c) => {
              const nome = nomeDaConversa(c);
              const status = rotuloDoStatus(c, meuId, nomeDoMembro);
              const negocio = negocioDoContato(c.contactId);
              const aberta = c.id === abertaId;
              return (
                <li key={c.id} className="relative">
                  <button
                    type="button"
                    onClick={() => aoAbrir(c.id)}
                    aria-current={aberta ? 'true' : undefined}
                    className={cn(
                      'relative flex w-full gap-2.5 border-t border-divisor px-3.5 py-3 text-left transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-text',
                      podeAgir && 'pr-11',
                      aberta ? 'bg-primary-soft before:absolute before:inset-y-2.5 before:left-0 before:w-[3px] before:rounded-r-sm before:bg-primary' : 'hover:bg-nav-hover',
                    )}
                  >
                    <AvatarDoContato nome={c.contactName} />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex items-baseline gap-2">
                        <span className="min-w-0 flex-1 truncate text-body-strong font-bold text-text">{nome}</span>
                        <span className="shrink-0 text-[11px] tabular-nums text-text-faint">{fuso && c.lastMessageAt ? horaOuDataDaLista(c.lastMessageAt, fuso, agora) : ''}</span>
                      </span>
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-small text-text-muted">
                          {c.lastMessage ? `${prefixoDaUltima(c.ultimaDe, meuUserId, nomeDoUsuario)}${c.lastMessage}` : ' '}
                        </span>
                        {/* #30 (e70): marcada manualmente conta como não lida mesmo sem unreadCount. */}
                        {c.unreadCount > 0 ? (
                          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-extrabold text-primary-foreground tabular-nums">
                            <span className="sr-only">Não lidas: </span>
                            {c.unreadCount}
                          </span>
                        ) : (
                          c.naoLidaManual && (
                            <span className="inline-flex size-2.5 shrink-0 rounded-full bg-primary">
                              <span className="sr-only">Marcada como não lida</span>
                            </span>
                          )
                        )}
                      </span>
                      <span className="mt-1 flex flex-wrap gap-1.5">
                        <EtiquetaDoStatus {...status} />
                        {negocio && <EtiquetaDoNegocioChip {...negocio} />}
                      </span>
                    </span>
                  </button>
                  {podeAgir && (
                    <div className="absolute right-2 top-2">
                      <MenuDaConversa naoLida={c.naoLidaManual || c.unreadCount > 0} aoAlternar={() => aoMarcarNaoLida(c.id)} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {carga === 'pronto' && visiveis.length > 0 && temMais && !busca.trim() && (
          <div className="border-t border-divisor p-3">
            <Button variant="secondary" size="sm" className="w-full" onClick={aoCarregarMais} disabled={carregandoMais}>
              {carregandoMais ? 'Carregando…' : 'Carregar mais conversas'}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
