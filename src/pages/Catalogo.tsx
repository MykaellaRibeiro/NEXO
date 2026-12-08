import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Search, X } from 'lucide-react';
import { ImportacoesDoCatalogo } from '@/components/catalogo/ImportacoesDoCatalogo';
import { PlanilhaDoCatalogo } from '@/components/catalogo/PlanilhaDoCatalogo';
import { AvisoSemFuso } from '@/components/layout/AvisoSemFuso';
import { CabecalhoTela } from '@/components/layout/CabecalhoTela';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { useTitulo } from '@/hooks/useTitulo';
import { cn } from '@/lib/utils';
import { api, PRODUCTS_PAGE_SIZE, type CatalogOverview, type CatalogProduct } from '@/services/api';
import { buscarProdutos, lerPaginaDeProdutos, lerResumoDoCatalogo } from '@/services/frente/catalogo';

// D31a · Catálogo (/catalogo), a parte de leitura de settings/CatalogSettings.tsx da
// origin/main (§8 132 parte A; a planilha, parte B, é a D31b em PlanilhaDoCatalogo): resumo com a última sincronização no fuso da empresa, a lista
// em páginas de 50 e a mesma busca que a IA faz. Owner e admin (a rota e a lateral escondem
// do atendente e do visualizador; quem tranca o dado é a RLS de `products` e as RPCs).
// Trocar de empresa zera tudo; resposta de outra empresa ou de pedido antigo é descartada.

const STATUS_DA_SYNC: Record<string, string> = {
  never: 'Nunca sincronizado por URL',
  running: 'Sincronizando',
  ok: 'Última sincronização ok',
  error: 'Última sincronização com erro',
};
const COR_DA_SYNC: Record<string, string> = { ok: 'bg-success', error: 'bg-danger', running: 'bg-primary-text' };
const precoBRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const preco = (p: CatalogProduct) => {
  const v = p.pricePromotional ?? p.price;
  return v == null ? '—' : precoBRL.format(v);
};
/** Data e hora no fuso da empresa; sem fuso, "—" (nunca o relógio do navegador, F54; CX1511). */
const quandoNoFuso = (iso: string, fuso: string | null) =>
  fuso ? new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '—';
const contar = (n: number, um: string, varios: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? um : varios}`;

type Resumo = { carga: 'carregando' } | { carga: 'erro' } | { carga: 'pronto'; resumo: CatalogOverview; fuso: string | null; fusoFalhou: boolean };
type Lista = { carga: 'carregando' } | { carga: 'erro' } | { carga: 'pronto'; pagina: number; produtos: CatalogProduct[]; total: number };
type Busca = { termo: string; carga: 'carregando' | 'erro' } | { termo: string; carga: 'pronto'; produtos: CatalogProduct[] };

export default function Catalogo() {
  useTitulo('Catálogo');
  const { tenant } = useAuth();
  const empresa = tenant?.tenantId ?? '';
  // Uma montagem por empresa: trocar de empresa zera tudo, sem mostrar nada da anterior.
  return <CatalogoDaEmpresa key={empresa} empresa={empresa} />;
}

function CatalogoDaEmpresa({ empresa }: { empresa: string }) {
  const [tentativa, setTentativa] = useState(0);
  const [resumo, setResumo] = useState<Resumo>({ carga: 'carregando' });
  const [pagina, setPagina] = useState(0);
  const [lista, setLista] = useState<Lista>({ carga: 'carregando' });
  const [termo, setTermo] = useState('');
  const [busca, setBusca] = useState<Busca | null>(null);
  const pedidoDaBusca = useRef(0);
  // Saiu da tela (ou trocou de empresa): a busca em voo é descartada.
  useEffect(() => () => void pedidoDaBusca.current++, []);

  useEffect(() => {
    if (!empresa) return;
    let vivo = true;
    setResumo({ carga: 'carregando' });
    // CX1511: sem fuso e leitura do fuso que falhou são coisas diferentes (o aviso diz qual).
    const fusoDaEmpresa = api.fetchTenantTimezone(empresa).then(
      (t) => ({ fuso: t || null, fusoFalhou: false }),
      () => ({ fuso: null, fusoFalhou: true }),
    );
    Promise.all([lerResumoDoCatalogo(empresa), fusoDaEmpresa]).then(([r, f]) => {
      if (vivo) setResumo(r.ok ? { carga: 'pronto', resumo: r.resumo, ...f } : { carga: 'erro' });
    });
    return () => {
      vivo = false;
    };
  }, [empresa, tentativa]);

  useEffect(() => {
    if (!empresa) return;
    let vivo = true;
    // Trocar de página mantém a anterior na tela até a nova chegar (sem salto de altura).
    setLista((l) => (l.carga === 'pronto' ? l : { carga: 'carregando' }));
    lerPaginaDeProdutos(empresa, pagina).then((r) => {
      if (vivo) setLista(r.ok ? { carga: 'pronto', pagina, produtos: r.produtos, total: r.total } : { carga: 'erro' });
    });
    return () => {
      vivo = false;
    };
  }, [empresa, pagina, tentativa]);

  const buscar = async (t: string) => {
    const pedido = ++pedidoDaBusca.current;
    setBusca({ termo: t, carga: 'carregando' });
    const r = await buscarProdutos(empresa, t);
    if (pedido !== pedidoDaBusca.current) return;
    setBusca(r.ok ? { termo: t, carga: 'pronto', produtos: r.produtos } : { termo: t, carga: 'erro' });
  };
  const aoBuscar = (e: FormEvent) => {
    e.preventDefault();
    const t = termo.trim();
    if (t) void buscar(t);
    else limparBusca();
  };
  const limparBusca = () => {
    pedidoDaBusca.current++;
    setTermo('');
    setBusca(null);
  };

  const paginas = lista.carga === 'pronto' ? Math.max(1, Math.ceil(lista.total / PRODUCTS_PAGE_SIZE)) : 1;
  const trocandoDePagina = lista.carga === 'pronto' && lista.pagina !== pagina;
  const linhas = busca ? (busca.carga === 'pronto' ? busca.produtos : null) : lista.carga === 'pronto' ? lista.produtos : null;

  return (
    <>
      <CabecalhoTela titulo="Catálogo" subtitulo="O que a IA consulta quando o lead pergunta de produto, preço ou estoque. Ela só usa os produtos ativos." />
      <div className="flex flex-col gap-4">
        <ResumoDoCatalogo estado={resumo} tentarDeNovo={() => setTentativa((n) => n + 1)} />
        {/* D31b: depois de "Sincronizar agora", resumo e lista são lidos de novo. */}
        <PlanilhaDoCatalogo empresa={empresa} fuso={resumo.carga === 'pronto' ? resumo.fuso : null} aoSincronizar={() => setTentativa((n) => n + 1)} />
        {/* D31c: as duas telas são baixadas só ao abrir; salvar do site relê resumo e lista. */}
        <ImportacoesDoCatalogo empresa={empresa} fuso={resumo.carga === 'pronto' ? resumo.fuso : null} aoSalvar={() => setTentativa((n) => n + 1)} />

        <section aria-labelledby="cat-produtos" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="cat-produtos" className="mr-auto px-1 text-h2 text-text">
              Produtos
            </h2>
            <form role="search" onSubmit={aoBuscar} className="flex min-w-0 flex-[1_1_320px] items-center gap-2 md:max-w-[440px]">
              <label className="vidro-controle flex h-[38px] min-w-0 flex-1 items-center gap-2 px-3 text-text-faint has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-primary-text">
                <Search className="size-4 shrink-0" aria-hidden="true" />
                <input
                  type="search"
                  value={termo}
                  onChange={(e) => setTermo(e.target.value)}
                  placeholder="Buscar como a IA busca"
                  aria-label="Buscar produto"
                  className="min-w-0 flex-1 bg-transparent text-body text-text outline-none placeholder:text-text-faint max-md:text-[16px]"
                />
                {busca && (
                  <button
                    type="button"
                    onClick={limparBusca}
                    aria-label="Limpar busca"
                    className="-mr-1.5 flex size-7 shrink-0 items-center justify-center rounded-control text-text-faint transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:size-touch"
                  >
                    <X className="size-4" aria-hidden="true" />
                  </button>
                )}
              </label>
              <Button type="submit" variant="secondary" disabled={!empresa}>
                Buscar
              </Button>
            </form>
          </div>

          <div aria-live="polite" aria-busy={(busca?.carga ?? lista.carga) === 'carregando' || trocandoDePagina} className="overflow-hidden rounded-panel border border-border bg-surface shadow-card">
            {busca && busca.carga !== 'erro' && (
              <p className="border-b border-divisor px-4 py-2.5 text-small text-text-muted">
                {!('produtos' in busca) ? 'Buscando…' : `${contar(busca.produtos.length, 'produto encontrado', 'produtos encontrados')} para “${busca.termo}”, como a IA encontraria.`}
              </p>
            )}
            {(busca ? busca.carga === 'erro' : lista.carga === 'erro') ? (
              <div role="alert" className="flex flex-wrap items-center gap-3 px-4 py-6">
                <p className="text-body text-text-muted">{busca ? 'Não foi possível buscar no catálogo.' : 'Não foi possível carregar o catálogo.'}</p>
                <Button variant="secondary" size="sm" onClick={() => (busca ? void buscar(busca.termo) : setTentativa((n) => n + 1))}>
                  Tentar de novo
                </Button>
              </div>
            ) : linhas === null ? (
              <EsqueletoDaLista />
            ) : linhas.length === 0 ? (
              <p className="px-4 py-10 text-center text-body text-text-muted">
                {busca ? 'Nenhum produto encontrado. É o que a IA também encontraria.' : 'Esta empresa ainda não tem produtos.'}
              </p>
            ) : (
              <TabelaDeProdutos produtos={linhas} esmaecida={!busca && trocandoDePagina} />
            )}
            {!busca && lista.carga === 'pronto' && lista.total > PRODUCTS_PAGE_SIZE && (
              <div className="flex flex-wrap items-center gap-2 border-t border-divisor px-4 py-3">
                <span className="mr-auto text-small tabular-nums text-text-muted">
                  Página {pagina + 1} de {paginas} · {contar(lista.total, 'produto', 'produtos')}
                </span>
                <Button variant="secondary" size="sm" disabled={pagina === 0 || trocandoDePagina} onClick={() => setPagina((n) => n - 1)}>
                  Anterior
                </Button>
                <Button variant="secondary" size="sm" disabled={pagina + 1 >= paginas || trocandoDePagina} onClick={() => setPagina((n) => n + 1)}>
                  Próxima
                </Button>
              </div>
            )}
          </div>
        </section>
      </div>
    </>
  );
}

function ResumoDoCatalogo({ estado, tentarDeNovo }: { estado: Resumo; tentarDeNovo: () => void }) {
  return (
    <section aria-labelledby="cat-resumo" aria-busy={estado.carga === 'carregando'} className="vidro flex min-h-[108px] flex-col justify-center gap-3 p-5 max-md:p-4">
      <h2 id="cat-resumo" className="sr-only">
        Resumo
      </h2>
      {estado.carga === 'carregando' && (
        <div className="flex flex-col gap-2.5" aria-hidden="true">
          <span className="h-8 w-56 animate-pulse rounded-sm bg-surface-hover" />
          <span className="h-4 w-80 max-w-full animate-pulse rounded-sm bg-surface-hover" />
        </div>
      )}
      {estado.carga === 'erro' && (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className="text-body text-text-muted">Não foi possível carregar o catálogo.</p>
          <Button variant="secondary" size="sm" onClick={tentarDeNovo}>
            Tentar de novo
          </Button>
        </div>
      )}
      {estado.carga === 'pronto' && <ResumoPronto resumo={estado.resumo} fuso={estado.fuso} fusoFalhou={estado.fusoFalhou} tentarDeNovo={tentarDeNovo} />}
    </section>
  );
}

function ResumoPronto({ resumo, fuso, fusoFalhou, tentarDeNovo }: { resumo: CatalogOverview; fuso: string | null; fusoFalhou: boolean; tentarDeNovo: () => void }) {
  const quando = resumo.lastSyncAt ? quandoNoFuso(resumo.lastSyncAt, fuso) : null;
  const categorias = resumo.categories.slice(0, 12).join(', ') + (resumo.categories.length > 12 ? '…' : '');
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1" data-testid="catalogo-resumo">
        <p className="text-body text-text-muted">
          <span className="text-title tabular-nums text-text">{resumo.totalActive.toLocaleString('pt-BR')}</span>{' '}
          {resumo.totalActive === 1 ? 'produto ativo' : 'produtos ativos'}
        </p>
        <p className="text-body text-text-muted">
          <span className="text-title tabular-nums text-text">{resumo.totalInactive.toLocaleString('pt-BR')}</span>{' '}
          {resumo.totalInactive === 1 ? 'inativo' : 'inativos'}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <p className="flex items-start gap-2 text-body text-text">
          <span className={cn('mt-[6.5px] h-[7px] w-[7px] shrink-0 rounded-full', COR_DA_SYNC[resumo.lastSyncStatus] ?? 'bg-text-faint')} aria-hidden="true" />
          <span>
            {STATUS_DA_SYNC[resumo.lastSyncStatus] ?? resumo.lastSyncStatus}
            {quando && <span className="tabular-nums text-text-muted"> · {quando}</span>}
            {resumo.lastSyncCount != null && <span className="text-text-muted"> · {contar(resumo.lastSyncCount, 'item', 'itens')}</span>}
          </span>
        </p>
        {resumo.lastSyncError && <p className="text-small text-danger">{resumo.lastSyncError}</p>}
        {categorias && <p className="text-small text-text-muted">Categorias: {categorias}</p>}
      </div>
      {/* Catálogo é só de owner e admin: quem vê pode configurar o fuso. */}
      {quando === '—' && <AvisoSemFuso falhou={fusoFalhou} oQue="ver a hora da sincronização" podeConfigurar tentarDeNovo={tentarDeNovo} />}
    </>
  );
}

function TabelaDeProdutos({ produtos, esmaecida }: { produtos: CatalogProduct[]; esmaecida: boolean }) {
  return (
    <table className={cn('w-full border-collapse transition-opacity duration-150 ease-out', esmaecida && 'opacity-60')} data-testid="catalogo-lista">
      <thead>
        <tr className="bg-field text-left text-[11px] font-bold uppercase tracking-[0.06em] text-text-faint">
          <th scope="col" className="px-4 py-2.5">Produto</th>
          <th scope="col" className="px-4 py-2.5 max-md:hidden">Categoria</th>
          <th scope="col" className="px-4 py-2.5 text-right">Preço</th>
          <th scope="col" className="w-[96px] px-4 py-2.5 max-md:w-[84px]">Situação</th>
        </tr>
      </thead>
      <tbody>
        {produtos.map((p) => (
          <tr key={p.id} className="border-t border-divisor">
            <td className="h-[48px] px-4 py-2 md:w-1/2 md:max-w-0">
              <span className="block break-words text-body font-semibold text-text md:truncate" title={p.name}>
                {p.name}
              </span>
              {p.category && <span className="block truncate text-small text-text-muted md:hidden">{p.category}</span>}
            </td>
            <td className="max-w-[220px] truncate px-4 text-body text-text-muted max-md:hidden">{p.category ?? '—'}</td>
            <td className="whitespace-nowrap px-4 text-right text-body tabular-nums text-text">{preco(p)}</td>
            <td className="px-4">
              <span className={cn('inline-flex items-center gap-1.5 text-small font-semibold', p.active ? 'text-text' : 'text-text-faint')}>
                <span className={cn('h-[7px] w-[7px] rounded-full', p.active ? 'bg-success' : 'bg-text-faint')} aria-hidden="true" />
                {p.active ? 'Ativo' : 'Inativo'}
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function EsqueletoDaLista() {
  return (
    <div aria-hidden="true">
      <div className="h-[37px] bg-field" />
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="flex h-[48px] items-center gap-4 border-t border-divisor px-4">
          <span className="h-4 flex-1 animate-pulse rounded-sm bg-surface-hover" />
          <span className="h-4 w-20 animate-pulse rounded-sm bg-surface-hover" />
        </div>
      ))}
    </div>
  );
}
