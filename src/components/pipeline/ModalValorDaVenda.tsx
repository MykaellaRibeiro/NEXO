import { useEffect, useRef, useState } from 'react';
import { Loader2, Minus, Package, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { lerValorEmReais, type RespostaDoGanho } from '@/lib/valorDoDeal';
import { lerItens, totalSugerido, valorParaCampo, type ItemNaTela } from '@/lib/vendaComProdutos';
import type { CatalogProduct } from '@/services/api';
import { buscarProdutosDaVenda } from '@/services/frente/negocio';

// F129 · O Ganho do Pipeline, igual ao src/components/WonValueModal.tsx da origin/main: com
// produto ativo no catálogo, o vendedor busca produtos (`search_products`, só ativos, a partir
// de 2 letras), escolhe 1+ com quantidade (inteiro, − e +) e preço (vem o do produto, editável;
// vazio = sem preço), e o total é a soma dos itens com preço até ele ser editado; sem produto,
// só o valor. O valor é obrigatório e > 0; os itens viram o `p_items` da `close_deal` (quem
// confere empresa, ativo e repetição é ela). Diferente da main só na abertura (pedido da
// usuária, 15/11): abre em TODO Ganho, por qualquer caminho, com o valor do negócio já no campo
// para confirmar. Cancelar ou fechar: o negócio não fecha e nada muda no quadro.

const BUSCA_MINIMA = 2;
const CAMPO =
  'h-10 rounded-control border border-border bg-field px-3 text-body text-text placeholder:text-text-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]';
const BOTAO_PEQUENO =
  'flex h-10 w-9 items-center justify-center border border-border text-text-muted transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:h-touch [@media(pointer:coarse)]:min-w-touch';

export function ModalValorDaVenda({
  empresa,
  titulo,
  valorDoNegocio,
  comCatalogo,
  aberto,
  aoCancelar,
  aoConfirmar,
}: {
  empresa: string;
  titulo: string;
  /** O valor que o negócio já tem (vem no campo para confirmar). */
  valorDoNegocio: number | null;
  /** A empresa aberta tem produto ativo no catálogo. */
  comCatalogo: boolean;
  aberto: boolean;
  aoCancelar: () => void;
  /** Devolve a frase do erro, ou null quando fechou. */
  aoConfirmar: (resposta: RespostaDoGanho) => Promise<string | null>;
}) {
  const [texto, setTexto] = useState('');
  const [totalEditado, setTotalEditado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [itens, setItens] = useState<ItemNaTela[]>([]);
  const [busca, setBusca] = useState('');
  const [achados, setAchados] = useState<CatalogProduct[]>([]);
  const [buscando, setBuscando] = useState(false);
  const [erroBusca, setErroBusca] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const buscaSeq = useRef(0);
  const valorInicial = valorDoNegocio && valorDoNegocio > 0 ? valorDoNegocio : null;

  // Cada abertura começa limpa, com o valor do negócio no campo. No próprio render (não num
  // efeito): o modal nunca aparece, nem por um quadro, com o valor do negócio anterior.
  const [abertoVisto, setAbertoVisto] = useState(false);
  if (aberto !== abertoVisto) {
    setAbertoVisto(aberto);
    if (aberto) {
      setTexto(valorParaCampo(valorInicial));
      setTotalEditado(false);
      setErro(null);
      setItens([]);
      setBusca('');
      setAchados([]);
      setErroBusca(null);
      setSalvando(false);
    }
  }

  // O total acompanha os itens enquanto a pessoa não o editou.
  useEffect(() => {
    if (!aberto || !comCatalogo || totalEditado) return;
    setTexto(totalSugerido(itens, valorInicial));
  }, [itens, aberto, comCatalogo, totalEditado, valorInicial]);

  // Busca no catálogo (só ativos), com espera curta; resposta velha é descartada.
  useEffect(() => {
    if (!aberto || !comCatalogo) return;
    const termo = busca.trim();
    const seq = ++buscaSeq.current;
    if (termo.length < BUSCA_MINIMA) {
      setAchados([]);
      setBuscando(false);
      setErroBusca(null);
      return;
    }
    setBuscando(true);
    const t = window.setTimeout(async () => {
      const r = await buscarProdutosDaVenda(empresa, termo);
      if (seq !== buscaSeq.current) return;
      setAchados(r.ok ? r.produtos : []);
      setErroBusca(r.ok ? null : 'Não foi possível buscar produtos.');
      setBuscando(false);
    }, 250);
    return () => window.clearTimeout(t);
  }, [busca, aberto, comCatalogo, empresa]);

  const adicionar = (p: CatalogProduct) => {
    if (itens.some((i) => i.productId === p.id)) return;
    setItens((atual) => [...atual, { productId: p.id, nome: p.name, quantidade: '1', preco: valorParaCampo(p.price) }]);
    setErro(null);
  };
  const mudar = (productId: string, campo: 'quantidade' | 'preco', valor: string) => {
    setItens((atual) => atual.map((i) => (i.productId === productId ? { ...i, [campo]: valor } : i)));
    setErro(null);
  };
  const passo = (productId: string, delta: number) => {
    setItens((atual) =>
      atual.map((i) => {
        if (i.productId !== productId) return i;
        const n = /^\d+$/.test(i.quantidade.trim()) ? Number(i.quantidade) : 0;
        return { ...i, quantidade: String(Math.max(1, n + delta)) };
      }),
    );
    setErro(null);
  };
  const remover = (productId: string) => setItens((atual) => atual.filter((i) => i.productId !== productId));

  const confirmar = async () => {
    if (salvando) return;
    const lidosItens = lerItens(itens);
    if ('erro' in lidosItens) return setErro(lidosItens.erro);
    const lido = lerValorEmReais(texto);
    if ('erro' in lido) return setErro(lido.erro);
    if (lido.valor === null || lido.valor <= 0) return setErro('Digite o valor da venda.');
    setSalvando(true);
    setErro(null);
    const r = await aoConfirmar({ valor: lido.valor, itens: lidosItens.itens });
    setSalvando(false);
    if (r) setErro(r);
  };

  const descricao = comCatalogo
    ? `"${titulo}": escolha os produtos vendidos (opcional) e confirme o valor.`
    : valorInicial === null
      ? `"${titulo}" está sem valor. Informe o valor para marcar como ganho.`
      : `"${titulo}": confirme o valor da venda para marcar como ganho.`;

  return (
    <Dialog open={aberto} onOpenChange={(a) => !a && !salvando && aoCancelar()}>
      <DialogContent className={cn('max-h-[calc(100dvh-32px)] w-[calc(100%-32px)] overflow-y-auto', comCatalogo ? 'sm:max-w-modal-md' : 'max-w-modal-sm')}>
        <DialogTitle>Valor da venda</DialogTitle>
        <DialogDescription>{descricao}</DialogDescription>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void confirmar();
          }}
          className="flex min-w-0 flex-col gap-3"
        >
          {comCatalogo && (
            <div className="flex min-w-0 flex-col gap-2" data-testid="ganho-produtos">
              <input
                aria-label="Buscar produto do catálogo"
                placeholder="Buscar produto pelo nome"
                autoComplete="off"
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault();
                }}
                className={cn(CAMPO, 'w-full')}
              />
              {buscando && (
                <p className="flex items-center gap-2 text-small text-text-muted">
                  <Loader2 className="size-3 animate-spin" aria-hidden="true" /> Buscando…
                </p>
              )}
              {erroBusca && <p className="text-small text-danger">{erroBusca}</p>}
              {!buscando && busca.trim().length >= BUSCA_MINIMA && achados.length === 0 && !erroBusca && (
                <p className="text-small text-text-muted">Nenhum produto ativo com esse nome.</p>
              )}
              {achados.length > 0 && (
                <ul className="max-h-40 overflow-y-auto rounded-control border border-border" aria-label="Produtos encontrados">
                  {achados.map((p) => {
                    const ja = itens.some((i) => i.productId === p.id);
                    return (
                      <li key={p.id}>
                        <button
                          type="button"
                          disabled={ja}
                          aria-label={`Adicionar ${p.name}`}
                          onClick={() => adicionar(p)}
                          className="flex min-h-10 w-full items-center gap-2 px-3 py-2 text-left text-body text-text transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none disabled:cursor-default disabled:opacity-60"
                        >
                          <Package className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
                          <span className="min-w-0 flex-1 truncate">{p.name}</span>
                          <span className="shrink-0 text-small tabular-nums text-text-muted">
                            {ja ? 'na venda' : p.price != null ? `R$ ${valorParaCampo(p.price)}` : 'sem preço'}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {itens.length > 0 && (
                <ul className="flex flex-col gap-2" aria-label="Produtos da venda">
                  {itens.map((i) => (
                    <li key={i.productId} className="flex min-w-0 flex-wrap items-center gap-2 rounded-control border border-border p-2">
                      <span className="min-w-0 flex-1 basis-full truncate text-body text-text sm:basis-auto">{i.nome}</span>
                      <div className="flex items-center">
                        <button type="button" aria-label={`Diminuir quantidade de ${i.nome}`} onClick={() => passo(i.productId, -1)} className={cn(BOTAO_PEQUENO, 'rounded-l-control')}>
                          <Minus className="size-3" aria-hidden="true" />
                        </button>
                        <input
                          aria-label={`Quantidade de ${i.nome}`}
                          inputMode="numeric"
                          value={i.quantidade}
                          onChange={(e) => mudar(i.productId, 'quantidade', e.target.value)}
                          className="h-10 w-12 border-y border-border bg-field text-center text-body tabular-nums text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px] [@media(pointer:coarse)]:h-touch"
                        />
                        <button type="button" aria-label={`Aumentar quantidade de ${i.nome}`} onClick={() => passo(i.productId, 1)} className={cn(BOTAO_PEQUENO, 'rounded-r-control')}>
                          <Plus className="size-3" aria-hidden="true" />
                        </button>
                      </div>
                      <div className="relative">
                        <span aria-hidden="true" className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] font-bold text-text-muted">
                          R$
                        </span>
                        <input
                          aria-label={`Preço de ${i.nome}`}
                          inputMode="decimal"
                          placeholder="sem preço"
                          value={i.preco}
                          onChange={(e) => mudar(i.productId, 'preco', e.target.value)}
                          className={cn(CAMPO, 'w-28 pl-8 text-right tabular-nums')}
                        />
                      </div>
                      <button
                        type="button"
                        aria-label={`Remover ${i.nome}`}
                        onClick={() => remover(i.productId)}
                        className="flex size-10 items-center justify-center rounded-control text-text-muted transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:h-touch [@media(pointer:coarse)]:min-w-touch"
                      >
                        <X className="size-4" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <label htmlFor="valor-da-venda-total" className="pt-1 text-label text-text-muted">
                Valor total{itens.length > 0 && !totalEditado ? ' (soma dos produtos com preço)' : ''}
              </label>
            </div>
          )}
          <div className="relative">
            <span aria-hidden="true" className="absolute left-3.5 top-1/2 -translate-y-1/2 text-small font-bold text-text-muted">
              R$
            </span>
            <input
              id="valor-da-venda-total"
              autoFocus={!comCatalogo}
              inputMode="decimal"
              aria-label="Valor da venda em reais"
              aria-invalid={!!erro}
              aria-describedby={erro ? 'valor-da-venda-erro' : undefined}
              placeholder="1.500,00"
              value={texto}
              onChange={(e) => {
                setTexto(e.target.value);
                setTotalEditado(true);
                setErro(null);
              }}
              className="h-11 w-full rounded-control border border-border bg-field pl-10 pr-3 text-right text-body-strong tabular-nums text-text placeholder:text-text-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]"
            />
          </div>
          <div aria-live="polite" className="empty:hidden">
            {erro && (
              <p id="valor-da-venda-erro" role="alert" className="text-small text-danger">
                {erro}
              </p>
            )}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" disabled={salvando} onClick={aoCancelar}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" carregando={salvando} disabled={salvando}>
              {salvando ? 'Salvando…' : 'Marcar como ganho'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
