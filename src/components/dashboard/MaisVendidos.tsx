import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Package } from 'lucide-react';
import type { MaisVendido } from '@/services/api';
import { useCelular } from '@/hooks/useCelular';
import { numero, reais, TOPO_DOS_MAIS_VENDIDOS, visiveisDosMaisVendidos } from '@/lib/dashboard';
import { cn } from '@/lib/utils';
import { Bloco, ErroDoBloco, Esqueleto } from './Bloco';

// docs/03-FLUXO.md §5 · Mais vendidos do período (D26.2; dashboard/MaisVendidosCard.tsx da
// origin/main, no desenho v15 `.tb`). `report_mais_vendidos`: produtos de negócio ganho no
// período, no fuso da empresa; ordem do dado (quantidade, depois faturamento), daí "pela
// quantidade". Todo papel vê a empresa toda (como o funil). Os 5 primeiros e "Ver mais" até
// 20. "Do total" e o subtítulo do produto do desenho esperam contrato (PLANO-FRONT F123/F124).

export type EstadoDosMaisVendidos =
  | { st: 'carregando' }
  | { st: 'erro'; tentarDeNovo: () => void }
  | { st: 'sem-fuso' }
  | { st: 'pronto'; lista: MaisVendido[] };

const CORPO = 'min-h-[300px]';

/** A foto do produto; sem foto ou quebrada, a caixa com o ícone (como a main). */
function Foto({ url }: { url: string | null }) {
  const [quebrou, setQuebrou] = useState(false);
  useEffect(() => setQuebrou(false), [url]);
  if (!url || quebrou) {
    return (
      <span data-sem-foto="" className="flex size-10 shrink-0 items-center justify-center rounded-tile bg-field text-text-faint">
        <Package className="size-5" aria-hidden="true" />
      </span>
    );
  }
  return <img src={url} alt="" loading="lazy" onError={() => setQuebrou(true)} className="size-10 shrink-0 rounded-tile border border-border object-cover" />;
}

const vendas = (n: number) => `${numero(n)} ${n === 1 ? 'venda' : 'vendas'}`;
const Posicao = ({ i }: { i: number }) => (
  <span className="inline-flex size-6 items-center justify-center rounded-full bg-primary-soft text-small font-bold tabular-nums text-primary-text">{i + 1}</span>
);

function Produto({ p }: { p: MaisVendido }) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <Foto url={p.imageUrl} />
      <span className="min-w-0">
        <span className="block truncate text-body-strong text-text">{p.nome}</span>
        <span className="block text-small text-text-faint">{vendas(p.vendas)}</span>
      </span>
    </span>
  );
}

function Lista({ lista }: { lista: MaisVendido[] }) {
  const celular = useCelular();
  const [verMais, setVerMais] = useState(false);
  const visiveis = visiveisDosMaisVendidos(lista, verMais);
  return (
    <div className="flex flex-col gap-2">
      {celular ? (
        <ol aria-label="Produtos mais vendidos" className="flex flex-col">
          {visiveis.map((p, i) => (
            <li key={p.productId} className="flex items-center gap-3 border-b border-divisor py-2.5 last:border-b-0">
              <Posicao i={i} />
              <span className="min-w-0 flex-1">
                <Produto p={p} />
              </span>
              <span className="shrink-0 text-right">
                <span className="block text-body-strong tabular-nums text-text">{numero(p.quantidade)} un.</span>
                <span className="block text-small tabular-nums text-text-muted">{reais(p.receita)}</span>
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <table className="w-full table-fixed border-collapse text-left">
          <caption className="sr-only">Produtos mais vendidos</caption>
          <thead>
            <tr className="border-b border-divisor text-small text-text-faint">
              <th scope="col" className="w-11 py-2 font-normal">#</th>
              <th scope="col" className="py-2 font-normal">Produto</th>
              <th scope="col" className="w-32 py-2 text-right font-normal">Quantidade</th>
              <th scope="col" className="w-36 py-2 text-right font-normal">Faturamento</th>
            </tr>
          </thead>
          <tbody>
            {visiveis.map((p, i) => (
              <tr key={p.productId} className="border-b border-divisor last:border-b-0">
                <td className="py-2.5">
                  <Posicao i={i} />
                </td>
                <td className="py-2.5 pr-3">
                  <Produto p={p} />
                </td>
                <td className="py-2.5 text-right text-body-strong tabular-nums text-text">{numero(p.quantidade)} un.</td>
                <td className="py-2.5 text-right text-body-strong tabular-nums text-text">{reais(p.receita)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {lista.length > TOPO_DOS_MAIS_VENDIDOS && (
        <button
          type="button"
          onClick={() => setVerMais((v) => !v)}
          aria-expanded={verMais}
          className="self-start rounded-control px-2 py-1 text-body font-bold text-primary-text hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch"
        >
          {verMais ? 'Ver menos' : `Ver mais (${lista.length - TOPO_DOS_MAIS_VENDIDOS})`}
        </button>
      )}
    </div>
  );
}

/** `chave` (empresa + período): trocou, a lista volta aos 5 primeiros. `veCatalogo`: o link só
 *  para quem acessa o /catalogo (owner e admin, D31a); esconder não é a permissão, a rota
 *  tranca. */
export function MaisVendidos({ estado, chave, empresaToda, veCatalogo }: { estado: EstadoDosMaisVendidos; chave: string; empresaToda: boolean; veCatalogo: boolean }) {
  return (
    <Bloco
      rotulo="Mais vendidos do período"
      titulo="Mais vendidos do período"
      sub={
        <span className="inline-flex flex-wrap items-center gap-2">
          pela quantidade
          {empresaToda && <span className="inline-flex h-5 items-center rounded-full bg-primary-soft px-2 text-small font-bold text-primary-text">Empresa toda</span>}
        </span>
      }
      extra={
        veCatalogo && (
          <Link to="/catalogo" className="rounded-sm text-body font-bold text-primary-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:py-2.5">
            Ver catálogo →
          </Link>
        )
      }
    >
      {estado.st === 'pronto' && estado.lista.length > 0 ? (
        <Lista key={chave} lista={estado.lista} />
      ) : estado.st === 'pronto' ? (
        <p className={cn('flex items-center justify-center text-center text-body text-text-muted', CORPO)}>Nenhuma venda com produto no período</p>
      ) : estado.st === 'erro' ? (
        <ErroDoBloco tentarDeNovo={estado.tentarDeNovo} texto="Não foi possível carregar os mais vendidos." className={CORPO} />
      ) : (
        <div aria-hidden="true" className={cn('flex flex-col gap-3', CORPO)}>
          {Array.from({ length: TOPO_DOS_MAIS_VENDIDOS }, (_, i) => (
            <Esqueleto key={i} className={cn('h-12 w-full', estado.st === 'sem-fuso' && 'animate-none')} />
          ))}
        </div>
      )}
    </Bloco>
  );
}
