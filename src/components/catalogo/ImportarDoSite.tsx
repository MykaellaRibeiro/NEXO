import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Globe, Loader2, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { problemaDoLink } from '@/lib/importarComIaTela';
import type { Bloqueadas, ProdutoDoSite } from '@/lib/importarDoSite';
import {
  CONFERIR, SEM_BLOQUEIO, detalheDosBloqueios, emBlocos, filtrarPorNome, fraseDoBloqueio, fraseDoFimDaLeitura, fraseDoSite,
  recusadoPelaRpc, semRepetidos, somarBloqueadas, totalBloqueadas,
} from '@/lib/importarDoSiteTela';
import { cn } from '@/lib/utils';
import { descobrirSite, lerLoteDoSiteDaEmpresa, salvarBlocoDoSiteDaEmpresa } from '@/services/frente/catalogo';

// D31c · "Importar do site", igual a settings/ImportarDoSite.tsx da origin/main (contrato em
// docs/provas/CATALOGO-SITE.md):
// 1. Ler site: Edge `catalog-site-import` (descobrir + ler em lotes), com progresso e
//    Cancelar. Nada grava.
// 2. Revisão: marcar e desmarcar, busca pelo nome, 100 por vez com "Mostrar mais".
// 3. Salvar no catálogo: sem repetidos pelo código, `apply_catalog_import` em blocos de até
//    500 (não desativa nada; foto vazia não apaga a atual).
// Quem tranca é a Edge e a RPC (owner/admin). Carregado só ao abrir (Catalogo.tsx) e montado
// uma vez por empresa: trocar de empresa ou sair da tela encerra a leitura em andamento e a
// gravação dos blocos que faltam (CX1511).

type Leitura = { total: number; lidos: number; produtos: ProdutoDoSite[]; semProduto: number; bloqueadas: Bloqueadas; terminou: boolean; cancelada: boolean };
type Salvamento = { total: number; feitos: number; novos: number; atualizados: number; recusados: number; terminou: boolean };
type Corrida = { parar: boolean };

const LOTE_DO_SITEMAP = 10;
const POR_PAGINA = 100;
const precoBRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
const n = (v: number) => v.toLocaleString('pt-BR');

export default function ImportarDoSite({ empresa, aoSalvar }: { empresa: string; aoSalvar: () => void }) {
  const [link, setLink] = useState('');
  const [ocupado, setOcupado] = useState<'ler' | 'salvar' | null>(null);
  const [leitura, setLeitura] = useState<Leitura | null>(null);
  const [marcados, setMarcados] = useState<Set<string> | null>(null);
  const [salvamento, setSalvamento] = useState<Salvamento | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [busca, setBusca] = useState('');
  const [mostrar, setMostrar] = useState(POR_PAGINA);
  // A leitura ou gravação em andamento: sair da tela a encerra.
  const corrida = useRef<Corrida | null>(null);
  useEffect(
    () => () => {
      if (corrida.current) corrida.current.parar = true;
    },
    [],
  );

  const ler = async (e: FormEvent) => {
    e.preventDefault();
    if (ocupado) return;
    const bruto = link.trim();
    const alvo = /^[a-z][a-z0-9+.-]*:\/\//i.test(bruto) ? bruto : `https://${bruto}`;
    const problema = bruto ? problemaDoLink(alvo) : 'Cole o link do site.';
    setLeitura(null);
    setMarcados(null);
    setSalvamento(null);
    setBusca('');
    setMostrar(POR_PAGINA);
    if (problema) return setErro(problema);
    setErro(null);
    const c: Corrida = { parar: false };
    corrida.current = c;
    const vale = () => corrida.current === c;
    setOcupado('ler');
    let produtos: ProdutoDoSite[] = [];
    let lidos = 0;
    let semProduto = 0;
    let total = 0;
    let bloqueadas = SEM_BLOQUEIO;
    const mostrarLeitura = (terminou: boolean) => setLeitura({ total, lidos, produtos, semProduto, bloqueadas, terminou, cancelada: c.parar });
    // Um lote, com uma nova tentativa se o site não respondeu.
    const lote = async (l: { fq: string; de: number } | { urls: string[] }) => {
      let r = await lerLoteDoSiteDaEmpresa(empresa, alvo, l);
      if ('codigo' in r && (r.codigo === 'site_fora' || r.codigo === 'unexpected') && !c.parar && vale()) {
        await espera(2_000);
        r = await lerLoteDoSiteDaEmpresa(empresa, alvo, l);
      }
      return r;
    };
    const d = await descobrirSite(empresa, alvo);
    if (!vale()) return;
    if ('codigo' in d) {
      setErro(fraseDoSite(d.codigo));
      setOcupado(null);
      corrida.current = null;
      return;
    }
    total = d.total;
    mostrarLeitura(false);
    let falhou: string | null = null;
    // Um lote lido e somado; null = parar (falha ou saída da tela).
    const umLote = async (pedido: { fq: string; de: number } | { urls: string[] }) => {
      const r = await lote(pedido);
      if (!vale()) return null;
      if ('codigo' in r) {
        falhou = fraseDoSite(r.codigo);
        return null;
      }
      produtos = semRepetidos([...produtos, ...r.produtos]);
      if ('urls' in pedido) {
        lidos += pedido.urls.length;
        semProduto += r.semProduto;
      } else lidos += r.produtos.length;
      bloqueadas = somarBloqueadas(bloqueadas, r.bloqueadas);
      mostrarLeitura(false);
      return r;
    };
    if (d.origem === 'sitemap') {
      // 10 URLs por vez.
      for (const urls of emBlocos(d.urls, LOTE_DO_SITEMAP)) {
        if (c.parar || !(await umLote({ urls }))) break;
      }
    } else {
      // VTEX: cada fatia em lotes até `proximo` voltar null.
      fatias: for (const f of d.fatias) {
        let de: number | null = 0;
        while (de !== null) {
          if (c.parar || lidos >= total) break fatias;
          const r = await umLote({ fq: f.fq, de });
          if (!r) break fatias;
          de = r.proximo;
        }
      }
    }
    if (!vale()) return;
    setErro(fraseDoFimDaLeitura({ falhou, origem: d.origem, cancelada: c.parar, lidos, produtos: produtos.length, bloqueadas: totalBloqueadas(bloqueadas) }));
    mostrarLeitura(true);
    setMarcados(new Set(produtos.map((p) => p.codigo)));
    setOcupado(null);
    corrida.current = null;
  };

  const cancelar = () => {
    if (corrida.current) corrida.current.parar = true;
  };

  const salvar = async () => {
    if (!leitura || !marcados || ocupado) return;
    const itens = semRepetidos(leitura.produtos.filter((p) => marcados.has(p.codigo)));
    const validos = itens.filter((p) => !recusadoPelaRpc(p));
    const c: Corrida = { parar: false };
    corrida.current = c;
    const vale = () => corrida.current === c;
    const s: Salvamento = { total: itens.length, feitos: 0, novos: 0, atualizados: 0, recusados: itens.length - validos.length, terminou: false };
    setErro(null);
    setOcupado('salvar');
    setSalvamento({ ...s });
    // CX1511: sair da tela (o desmontar marca `parar`) interrompe os blocos que faltam; o bloco já
    // enviado termina no servidor, e nada mais é gravado nem mostrado.
    for (const bloco of emBlocos(validos)) {
      if (c.parar) return;
      const r = await salvarBlocoDoSiteDaEmpresa(empresa, bloco);
      if (!vale() || c.parar) return;
      if (!('codigo' in r)) {
        s.novos += r.inseridos;
        s.atualizados += r.atualizados;
      } else if (r.codigo === 'invalid_input') s.recusados += bloco.length;
      else {
        setErro(fraseDoSite(r.codigo));
        break;
      }
      s.feitos += bloco.length;
      setSalvamento({ ...s });
    }
    s.terminou = true;
    setSalvamento({ ...s });
    setOcupado(null);
    corrida.current = null;
    if (s.novos + s.atualizados > 0) aoSalvar();
  };

  const alternar = (codigos: string[], marcar: boolean) => {
    if (!marcados) return;
    const novo = new Set(marcados);
    for (const c of codigos) {
      if (marcar) novo.add(c);
      else novo.delete(c);
    }
    setMarcados(novo);
  };

  const filtrados = leitura?.terminou ? filtrarPorNome(leitura.produtos, busca) : [];
  const visiveis = filtrados.slice(0, mostrar);
  const nMarcados = marcados?.size ?? 0;
  const paraConferir = leitura?.produtos.filter((p) => p.conferir.length > 0).length ?? 0;
  const progresso = leitura?.total ? Math.min(1, leitura.lidos / leitura.total) : 0;

  return (
    <div className="flex flex-col gap-4" data-testid="catalogo-site">
      <p className="max-w-[72ch] text-body text-text-muted">
        Cole o endereço da loja. O Nexo lê os produtos do site, você revisa e salva no catálogo. Produtos que já estão no catálogo são atualizados; nada é apagado nem
        desativado.
      </p>
      <form onSubmit={(e) => void ler(e)} className="flex flex-wrap items-center gap-2">
        <Input
          inputMode="url"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          placeholder="https://www.sualoja.com.br"
          aria-label="Endereço do site da loja"
          autoComplete="off"
          spellCheck={false}
          disabled={!!ocupado}
          className="h-10 min-w-0 flex-[1_1_320px] bg-field max-md:text-[16px]"
        />
        <Button type="submit" variant="secondary" disabled={!link.trim() || !!ocupado}>
          {ocupado === 'ler' ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Globe aria-hidden="true" />}
          Ler site
        </Button>
      </form>

      {ocupado && (
        <p className="text-small text-text-muted" data-testid="catalogo-site-aviso">
          Deixe esta tela aberta até terminar.
        </p>
      )}
      {ocupado === 'ler' && (
        <div className="flex flex-col gap-2" data-testid="catalogo-site-progresso">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="text-body tabular-nums text-text">
              {leitura ? `Lidos ${n(leitura.lidos)} de ${n(leitura.total)}` : 'Procurando os produtos do site…'}
            </p>
            <Button variant="secondary" size="sm" onClick={cancelar}>
              <X aria-hidden="true" />
              Cancelar
            </Button>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-hover" aria-hidden="true">
            <div className="h-full origin-left rounded-full bg-primary transition-transform duration-300 ease-out motion-reduce:transition-none" style={{ transform: `scaleX(${progresso})` }} />
          </div>
        </div>
      )}
      {erro && (
        <p role="alert" className="text-body text-danger">
          {erro}
        </p>
      )}

      {leitura?.terminou && (
        <div className="flex flex-col gap-3" data-testid="catalogo-site-revisao">
          <p role="status" className="text-body text-text">
            {leitura.cancelada ? `Leitura cancelada: ${n(leitura.lidos)} de ${n(leitura.total)} lidos · ` : ''}
            {leitura.produtos.length} {leitura.produtos.length === 1 ? 'produto' : 'produtos'} · {paraConferir} para conferir
            {leitura.semProduto > 0 ? ` · ${leitura.semProduto} ${leitura.semProduto === 1 ? 'página' : 'páginas'} sem produto lido` : ''}
          </p>
          {totalBloqueadas(leitura.bloqueadas) > 0 && (
            <p role="status" className="text-body text-warning" data-testid="catalogo-site-bloqueio">
              {fraseDoBloqueio(totalBloqueadas(leitura.bloqueadas))} ({detalheDosBloqueios(leitura.bloqueadas)})
            </p>
          )}
          {leitura.produtos.length > 0 && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <label className="vidro-controle flex h-[38px] min-w-0 flex-[1_1_240px] items-center gap-2 px-3 text-text-faint has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-primary-text">
                  <Search className="size-4 shrink-0" aria-hidden="true" />
                  <input
                    type="search"
                    value={busca}
                    onChange={(e) => {
                      setBusca(e.target.value);
                      setMostrar(POR_PAGINA);
                    }}
                    placeholder="Buscar pelo nome"
                    aria-label="Buscar produto lido pelo nome"
                    className="min-w-0 flex-1 bg-transparent text-body text-text outline-none placeholder:text-text-faint max-md:text-[16px]"
                  />
                </label>
                <Button variant="secondary" size="sm" disabled={!!ocupado} onClick={() => alternar(filtrados.map((p) => p.codigo), true)}>
                  Marcar todos
                </Button>
                <Button variant="secondary" size="sm" disabled={!!ocupado} onClick={() => alternar(filtrados.map((p) => p.codigo), false)}>
                  Desmarcar todos
                </Button>
              </div>
              <div className="overflow-x-auto rounded-control border border-border">
                <table className="w-full border-collapse text-body" data-testid="catalogo-site-tabela">
                  <thead>
                    <tr className="bg-field text-left text-[11px] font-bold uppercase tracking-[0.06em] text-text-faint">
                      <th scope="col" className="w-10 px-3 py-2">
                        <span className="sr-only">Salvar</span>
                      </th>
                      <th scope="col" className="w-12 px-1 py-2">
                        <span className="sr-only">Foto</span>
                      </th>
                      <th scope="col" className="px-3 py-2">Código</th>
                      <th scope="col" className="px-3 py-2">Nome</th>
                      <th scope="col" className="px-3 py-2 text-right">Preço</th>
                      <th scope="col" className="px-3 py-2">Categoria</th>
                      <th scope="col" className="px-3 py-2">Ativo</th>
                      <th scope="col" className="px-3 py-2">Conferir</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiveis.map((p) => (
                      <tr key={p.codigo} data-conferir={p.conferir.length ? 'sim' : 'nao'} className={cn('border-t border-divisor', p.conferir.length > 0 && 'bg-warning-soft')}>
                        <td className="px-3 py-1.5">
                          <input
                            type="checkbox"
                            aria-label={`Salvar ${p.nome}`}
                            checked={marcados?.has(p.codigo) ?? false}
                            disabled={!!ocupado}
                            onChange={(e) => alternar([p.codigo], e.target.checked)}
                            className="size-4 cursor-pointer accent-[var(--primary)] disabled:cursor-not-allowed"
                          />
                        </td>
                        <td className="px-1 py-1.5">
                          {p.foto ? (
                            <img src={p.foto} alt="" loading="lazy" referrerPolicy="no-referrer" width={36} height={36} className="size-9 rounded-sm object-cover" />
                          ) : (
                            <div className="size-9 rounded-sm bg-surface-hover" />
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 font-mono text-small text-text-muted">{p.sku ?? '—'}</td>
                        <td className="min-w-[180px] px-3 py-1.5 text-text">{p.nome}</td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-text">{p.preco == null ? '—' : precoBRL.format(p.preco_promocional ?? p.preco)}</td>
                        <td className="px-3 py-1.5 text-text-muted">{p.categoria ?? '—'}</td>
                        <td className="px-3 py-1.5 text-text-muted">{p.em_estoque ? 'sim' : 'não'}</td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-small font-semibold text-warning">{p.conferir.map((c) => CONFERIR[c] ?? c).join(', ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {filtrados.length > visiveis.length && (
                <div>
                  <Button variant="secondary" size="sm" onClick={() => setMostrar((m) => m + POR_PAGINA)}>
                    Mostrar mais ({n(filtrados.length - visiveis.length)})
                  </Button>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="primary" disabled={nMarcados === 0 || !!ocupado} onClick={() => void salvar()}>
                  {ocupado === 'salvar' && <Loader2 className="animate-spin" aria-hidden="true" />}
                  Salvar no catálogo
                </Button>
                <span className="text-small tabular-nums text-text-muted">
                  {n(nMarcados)} {nMarcados === 1 ? 'marcado' : 'marcados'}
                </span>
              </div>
            </>
          )}
          {salvamento && (
            <p role="status" className="text-body tabular-nums text-text" data-testid="catalogo-site-resultado">
              {salvamento.terminou
                ? `${salvamento.novos} novos · ${salvamento.atualizados} atualizados · ${salvamento.recusados} recusados`
                : `Salvando ${salvamento.feitos} de ${salvamento.total}…`}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
