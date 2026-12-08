import { useEffect, useRef, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { CabecalhoTela } from '@/components/layout/CabecalhoTela';
import { Button } from '@/components/ui/button';
import { useNaoSalvo } from '@/hooks/useNaoSalvo';
import { useTitulo } from '@/hooks/useTitulo';
import { cn } from '@/lib/utils';

// docs/03-FLUXO.md §14 e docs/design/v15/configuracoes-*: peças das páginas internas de
// Configurações (Sua IA, Atendimento, Vendas e conta).

const LINK_TRILHA =
  'rounded-sm text-text-muted underline underline-offset-4 transition-colors duration-150 ease-out hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text';

/** Trilha "Configurações › {tela}" acima do cabeçalho da tela. */
export function CabecalhoInterno({ tela, subtitulo, children }: { tela: string; subtitulo: string; children?: ReactNode }) {
  useTitulo(tela);
  // F143: a trilha também pergunta antes de sair com alteração não salva.
  const { antesDoLink } = useNaoSalvo();
  const navigate = useNavigate();
  return (
    <div className="flex flex-col gap-1">
      <nav aria-label="Trilha" className="px-1 pt-1.5">
        <ol className="flex items-center gap-1.5 text-small">
          <li>
            <Link to="/configuracoes" onClick={(e) => antesDoLink(e, () => navigate('/configuracoes'))} className={LINK_TRILHA}>
              Configurações
            </Link>
          </li>
          <li aria-hidden="true">
            <ChevronRight className="size-3.5 text-text-faint" />
          </li>
          <li aria-current="page" className="font-bold text-text">
            {tela}
          </li>
        </ol>
      </nav>
      <CabecalhoTela titulo={tela} subtitulo={subtitulo} />
      {children}
    </div>
  );
}

const ABA =
  'inline-flex h-[30px] shrink-0 items-center whitespace-nowrap rounded-[9px] px-3 text-body text-text-muted transition-colors duration-150 ease-out hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:h-touch';
const ABA_ABERTA = 'bg-primary-soft font-bold text-primary-text';

/** F143 · as abas de uma página de Configurações: cada uma com a URL dela (link direto e
 *  "voltar" funcionam). Com alteração não salva, trocar de aba pergunta antes (useNaoSalvo). */
export function AbasDaConfiguracao({ rotulo, abas, aberta }: { rotulo: string; abas: { id: string; rotulo: string; para: string }[]; aberta: string }) {
  const { antesDoLink } = useNaoSalvo();
  const navigate = useNavigate();
  // No celular a barra rola de lado: a aba aberta fica à vista (só a barra rola, não a página).
  const barra = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const nav = barra.current;
    const atual = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (nav && atual && (atual.offsetLeft < nav.scrollLeft || atual.offsetLeft + atual.offsetWidth > nav.scrollLeft + nav.clientWidth)) nav.scrollLeft = atual.offsetLeft - 8;
  }, [aberta]);
  return (
    <nav ref={barra} aria-label={rotulo} className="vidro-controle relative flex max-w-full items-center gap-0.5 self-start overflow-x-auto p-[3px]">
      {abas.map((a) => (
        <Link
          key={a.id}
          to={a.para}
          aria-current={a.id === aberta ? 'page' : undefined}
          onClick={(e) => antesDoLink(e, () => navigate(a.para))}
          className={cn(ABA, a.id === aberta && ABA_ABERTA)}
        >
          {a.rotulo}
        </Link>
      ))}
    </nav>
  );
}

/** Cartão de vidro com chip, título e frase (docs/04-DESIGN.md §8, Configurações). */
export function CartaoDaConfiguracao({
  Icone,
  titulo,
  frase,
  idTitulo,
  children,
}: {
  Icone: LucideIcon;
  titulo: string;
  frase?: string;
  idTitulo: string;
  children: ReactNode;
}) {
  return (
    // F143: `data-destaque` (a Conta, vindo do hub) acende o anel por ~1 s; sem animação com
    // movimento reduzido.
    <section
      aria-labelledby={idTitulo}
      className="vidro flex flex-col gap-4 p-5 transition-shadow duration-300 ease-out data-[destaque]:ring-2 data-[destaque]:ring-primary-text max-md:p-4 motion-reduce:transition-none"
    >
      <header className="flex items-start gap-3">
        <span className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-[13px] bg-primary-soft text-primary-text">
          <Icone className="size-[18px]" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 id={idTitulo} className="text-h2 text-text">
            {titulo}
          </h2>
          {frase && <p className="text-small text-text-muted">{frase}</p>}
        </div>
      </header>
      {children}
    </section>
  );
}

/** Linha do cartão: rótulo e ajuda à esquerda (240 px), o campo à direita. */
export function LinhaDoCartao({
  idRotulo,
  rotulo,
  ajuda,
  obrigatorio,
  children,
}: {
  idRotulo: string;
  rotulo: string;
  ajuda?: string;
  obrigatorio?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-x-7 gap-y-2 border-t border-divisor pt-4 md:grid-cols-[240px_minmax(0,1fr)]">
      <div>
        <h3 id={idRotulo} className="text-body-strong text-text">
          {rotulo}
          {obrigatorio && <span className="text-danger"> *</span>}
        </h3>
        {ajuda && <p className="text-small text-text-faint">{ajuda}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Barra de salvar única da página: aparece com alteração (ou enquanto salva / com erro). */
export function BarraDeSalvar({
  alteracoes,
  aviso,
  erro,
  salvando,
  podeSalvar,
  aoDescartar,
  aoSalvar,
}: {
  alteracoes: number;
  aviso?: string | null;
  erro: string | null;
  salvando: boolean;
  podeSalvar: boolean;
  aoDescartar: () => void;
  aoSalvar: () => void;
}) {
  if (alteracoes === 0 && !salvando && !erro) return null;
  return (
    <div className="sticky bottom-4 z-10 mt-2">
      <div role="region" aria-label="Alterações" className="vidro flex flex-wrap items-center gap-3 px-4 py-3">
        <div aria-live="polite" className="min-w-0 flex-1 text-small">
          {erro ? (
            <p className="text-danger">{erro}</p>
          ) : aviso ? (
            <p className="text-text-muted">{aviso}</p>
          ) : (
            <p className="flex items-center gap-2 font-bold text-text">
              <span className="h-[7px] w-[7px] shrink-0 rounded-full bg-warning" aria-hidden="true" />
              {alteracoes === 1 ? '1 alteração não salva' : `${alteracoes} alterações não salvas`}
            </p>
          )}
        </div>
        <Button variant="ghost" disabled={salvando} onClick={aoDescartar}>
          Descartar
        </Button>
        <Button variant="primary" carregando={salvando} disabled={!podeSalvar || salvando} onClick={aoSalvar}>
          {salvando ? 'Salvando…' : 'Salvar alterações'}
        </Button>
      </div>
    </div>
  );
}

/** Carregando e erro de carga das páginas internas. */
export function CargaDaPagina({ estado, textoDoErro, tentarDeNovo }: { estado: 'carregando' | 'erro'; textoDoErro: string; tentarDeNovo: () => void }) {
  if (estado === 'carregando')
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-40 animate-pulse rounded-panel bg-surface-hover" />
        ))}
      </div>
    );
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 px-1">
      <p className="text-body text-text-muted">{textoDoErro}</p>
      <Button variant="secondary" size="sm" onClick={tentarDeNovo}>
        Tentar de novo
      </Button>
    </div>
  );
}
