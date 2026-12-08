import type { ReactNode } from 'react';
import { Eye, Lightbulb, MousePointerClick, Play, Search, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cliqueMaisBarato, METRICAS_DA_TELA, type ChaveDeMetrica, fatiasDoDinheiro, nomeDaCampanha, ORDENS, rotuloDaCampanha, type CartaoDeCriativo, type Ordem, type Totais } from '@/lib/marketing';
import { cn } from '@/lib/utils';
import type { MetaCampaign } from '@/types';

// O painel do Marketing (src/components/marketing/MarketingView.tsx da origin/main, a versão
// aprovada, que é a referência v15 docs/design/v15/marketing-*.html), no visual do front novo:
// "Do investimento ao clique", "Onde o dinheiro foi", "Desempenho por campanha" e "Criativos no
// ar". Só apresentação: os números vêm prontos da página (a fatia da janela escolhida).

// Real com centavos (o formatBRL de lib/currency faz o mesmo; importá-lo aqui separava o
// pedaço dele e pesava no Atendimento, que fica perto do limite de 150 kB).
const REAL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const formatBRL = (v: number) => REAL.format(v);
const brl = (v: number | null) => (v === null ? '—' : formatBRL(v));
const num = (v: number | null) => (v === null ? '—' : v.toLocaleString('pt-BR'));
const dec = (v: number | null) => (v === null ? '—' : v.toFixed(2).replace('.', ','));
const pct = (v: number | null, d = 2) => (v === null ? '—' : `${v.toFixed(d).replace('.', ',')}%`);
const cpm = (c: MetaCampaign) => (c.spend !== null && c.impressions ? (c.spend / c.impressions) * 1000 : null);
const CORES_DA_ROSCA = ['stroke-primary', 'stroke-primary-text', 'stroke-info', 'stroke-success', 'stroke-warning'];
const PONTOS_DA_ROSCA = ['bg-primary', 'bg-primary-text', 'bg-info', 'bg-success', 'bg-warning'];
const CARTAO = 'rounded-panel border border-border bg-surface shadow-card';
const facebookVideo = (videoId: string) => `https://www.facebook.com/watch/?v=${encodeURIComponent(videoId)}`;

function Etapa({ Icone, rotulo, valor, sub, destaque }: { Icone: typeof Wallet; rotulo: string; valor: string; sub: string; destaque?: boolean }) {
  return (
    <div className={cn('flex min-w-0 flex-1 flex-col gap-2 rounded-tile border p-4', destaque ? 'border-primary bg-primary-soft' : 'border-border bg-surface')}>
      <span className="flex items-center gap-2 text-small font-bold text-text-muted">
        <Icone className="size-4" aria-hidden="true" />
        {rotulo}
      </span>
      <span className="text-[22px] font-extrabold leading-7 tabular-nums text-text">{valor}</span>
      <span className="text-small text-text-muted">{sub}</span>
    </div>
  );
}
function Elo({ nome, valor, dica }: { nome: string; valor: string; dica: string }) {
  return (
    <div className="flex shrink-0 flex-col items-center justify-center gap-0.5 px-2 text-center max-lg:flex-row max-lg:gap-2 max-lg:py-1">
      <span className="text-[10.5px] font-extrabold uppercase tracking-[0.06em] text-text-faint">{nome}</span>
      <span className="text-body-strong tabular-nums text-text">{valor}</span>
      <span className="max-w-[110px] text-[11px] leading-4 text-text-faint max-lg:max-w-none">{dica}</span>
    </div>
  );
}

function Rosca({ fatias, total }: { fatias: { rotulo: string; valor: number }[]; total: number | null }) {
  const soma = fatias.reduce((a, f) => a + f.valor, 0) || 1;
  const R = 52;
  const C = 2 * Math.PI * R;
  let andou = 0;
  return (
    <svg viewBox="0 0 140 140" className="mx-auto size-[150px]" role="img" aria-label={`Total investido: ${brl(total)}`}>
      <circle cx="70" cy="70" r={R} fill="none" strokeWidth="18" className="stroke-field" />
      {fatias.map((f, i) => {
        const tam = (f.valor / soma) * C;
        const el = (
          <circle
            key={f.rotulo}
            cx="70"
            cy="70"
            r={R}
            fill="none"
            strokeWidth="18"
            strokeDasharray={`${Math.max(0, tam - 1.5)} ${C}`}
            strokeDashoffset={-andou}
            transform="rotate(-90 70 70)"
            className={i < CORES_DA_ROSCA.length ? CORES_DA_ROSCA[i] : 'stroke-text-faint'}
          />
        );
        andou += tam;
        return el;
      })}
      <text x="70" y="70" textAnchor="middle" dominantBaseline="central" className="fill-text text-[15px] font-extrabold">
        {total === null ? '—' : total >= 1000 ? `R$ ${Math.round(total / 1000).toLocaleString('pt-BR')} mil` : formatBRL(total)}
      </text>
    </svg>
  );
}

export function PainelDoMarketing({
  campanhas,
  totais: t,
  periodo,
  sincronizadoEm,
  campanhasNoResumo,
  verTodas,
  aoVerTodas,
  ordem,
  aoMudarOrdem,
  busca,
  aoBuscar,
  todas,
  aoMudarTodas,
  escondidas,
  criativos,
  totalDeCriativos,
  verTodosCriativos,
  aoVerTodosCriativos,
  paginacaoDosCriativos,
  metricas,
}: {
  campanhas: MetaCampaign[];
  totais: Totais;
  periodo: string;
  sincronizadoEm: string | null;
  campanhasNoResumo: number;
  verTodas: boolean;
  aoVerTodas: () => void;
  ordem: Ordem;
  aoMudarOrdem: (o: Ordem) => void;
  busca: string;
  aoBuscar: (b: string) => void;
  todas: boolean;
  aoMudarTodas: () => void;
  escondidas: number;
  criativos: CartaoDeCriativo[];
  totalDeCriativos: number;
  verTodosCriativos: boolean;
  aoVerTodosCriativos: () => void;
  paginacaoDosCriativos: ReactNode;
  /** e92 (b): as métricas que a empresa escolheu mostrar. */
  metricas: ReadonlySet<ChaveDeMetrica>;
}) {
  const ve = (c: ChaveDeMetrica) => metricas.has(c);
  const barato = campanhas.length > 1 ? cliqueMaisBarato(campanhas) : null;
  const fatias = fatiasDoDinheiro(campanhas);
  const mostradas = verTodas ? campanhas : campanhas.slice(0, campanhasNoResumo);
  const cpcs = mostradas.map((c) => c.cpc).filter((v): v is number => v !== null);
  const melhorCpc = cpcs.length > 1 ? Math.min(...cpcs) : null;
  const piorCpc = cpcs.length > 1 ? Math.max(...cpcs) : null;
  const filtrando = busca.trim() !== '';

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-1">
        <h2 className="text-h2 text-text">Performance de anúncios</h2>
        <span className="text-small text-text-muted">
          {campanhas.length} {campanhas.length === 1 ? 'campanha' : 'campanhas'} · {periodo}
          {sincronizadoEm ? ` · sincronizado ${sincronizadoEm}` : ''}
        </span>
      </div>

      <div className={cn('grid gap-4', ve('investido') && 'lg:grid-cols-[minmax(0,1fr)_320px]')}>
        <section aria-labelledby="mk-fluxo" className={cn(CARTAO, 'flex flex-col gap-4 p-5')}>
          <div>
            <h3 id="mk-fluxo" className="text-body-strong text-text">
              Do investimento ao clique
            </h3>
            <p className="text-small text-text-muted">quanto entrou, quantas pessoas viram e quantas clicaram no período</p>
          </div>
          <div className="flex items-stretch gap-1 max-lg:flex-col">
            {ve('investido') && <Etapa Icone={Wallet} rotulo="Investido" valor={brl(t.spend)} sub={`em ${campanhas.length} ${campanhas.length === 1 ? 'campanha' : 'campanhas'}`} destaque />}
            {ve('cpm') && <Elo nome="CPM" valor={brl(t.cpm)} dica="para cada mil exibições" />}
            {ve('exibicoes') && <Etapa Icone={Eye} rotulo="Exibições" valor={num(t.impressions)} sub="vezes que os anúncios apareceram" />}
            {ve('ctr') && <Elo nome="CTR" valor={pct(t.ctr)} dica={t.ctr === null ? 'sem dado no período' : `${Math.round(t.ctr)} de cada 100 clicaram`} />}
            {ve('cliques') && <Etapa Icone={MousePointerClick} rotulo="Cliques" valor={num(t.clicks)} sub={ve('cpc') ? `${brl(t.cpc)} por clique (CPC)` : 'cliques nos anúncios'} />}
            {!ve('cliques') && ve('cpc') && <Elo nome="CPC" valor={brl(t.cpc)} dica="por clique" />}
          </div>
          {ve('cpc') && barato && barato.cpc !== null && (
            <p className="flex items-start gap-3 rounded-tile bg-primary px-4 py-3 text-primary-foreground">
              <Lightbulb className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span className="flex flex-col">
                <span className="text-body-strong">
                  {rotuloDaCampanha(barato.name)} tem o clique mais barato: {brl(barato.cpc)}
                </span>
                {/* Sem opacidade: com 85 %, 4,23:1 sobre o primário (Lighthouse a11y 97); inteiro, 5,28:1. */}
                <span className="text-small">
                  {t.cpc ? `${Math.round((1 - barato.cpc / t.cpc) * 100)}% abaixo do CPC médio da conta` : ''}
                  {barato.spend !== null && t.spend ? `, com ${Math.round((barato.spend / t.spend) * 100)}% do investimento.` : '.'}
                </span>
              </span>
            </p>
          )}
        </section>

        {ve('investido') && (
        <section aria-labelledby="mk-dinheiro" className={cn(CARTAO, 'flex flex-col gap-3 p-5')}>
          <h3 id="mk-dinheiro" className="text-body-strong text-text">
            Onde o dinheiro foi
          </h3>
          <Rosca fatias={fatias} total={t.spend} />
          <ul className="flex flex-col gap-1.5">
            {fatias.map((f, i) => (
              <li key={f.rotulo} className="flex items-center gap-2 text-small">
                <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-[3px]', i < PONTOS_DA_ROSCA.length ? PONTOS_DA_ROSCA[i] : 'bg-text-faint')} />
                <span className="min-w-0 flex-1 truncate text-text-muted">{f.rotulo}</span>
                <span className="font-bold tabular-nums text-text">{pct(t.spend ? (f.valor / t.spend) * 100 : 0, 1)}</span>
              </li>
            ))}
          </ul>
        </section>
        )}
      </div>

      <section aria-labelledby="mk-campanhas" className={cn(CARTAO, 'flex flex-col overflow-hidden')}>
        <div className="flex flex-wrap items-center gap-2 px-5 py-4">
          <h3 id="mk-campanhas" className="flex-1 text-body-strong text-text">
            Desempenho por campanha
          </h3>
          <label className="flex h-9 w-56 items-center gap-2 rounded-control border border-border bg-field px-2.5 focus-within:ring-2 focus-within:ring-primary-text max-md:w-full">
            <Search className="size-3.5 shrink-0 text-text-faint" aria-hidden="true" />
            <span className="sr-only">Buscar campanha</span>
            <input value={busca} onChange={(e) => aoBuscar(e.target.value)} placeholder="Buscar campanha" className="min-w-0 flex-1 bg-transparent text-small text-text outline-none placeholder:text-text-faint max-md:text-[16px]" />
          </label>
          {filtrando && (
            <Button type="button" size="sm" variant="ghost" onClick={() => aoBuscar('')}>
              Limpar
            </Button>
          )}
          <label className="flex items-center gap-1.5 text-small text-text-muted">
            <span className="sr-only">Ordenar</span>
            <select value={ordem} onChange={(e) => aoMudarOrdem(e.target.value as Ordem)} className="h-9 rounded-control border border-border bg-field px-2 text-small font-semibold text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text">
              {ORDENS.map((o) => (
                <option key={o.valor} value={o.valor}>
                  {o.rotulo}
                </option>
              ))}
            </select>
          </label>
          {(escondidas > 0 || todas) && (
            <Button type="button" size="sm" variant="secondary" aria-pressed={todas} onClick={aoMudarTodas} title="Campanhas pausadas, arquivadas ou sem dado no período — e os anúncios delas.">
              {todas ? 'Só em veiculação' : `Mostrar pausadas e sem dado (${escondidas})`}
            </Button>
          )}
        </div>
        {campanhas.length === 0 ? (
          <p className="border-t border-border px-5 py-6 text-center text-body text-text-muted">{filtrando ? 'Nenhuma campanha casa com o filtro.' : 'Nenhuma campanha em veiculação com dado no período.'}</p>
        ) : (
          <>
            <div className="overflow-x-auto max-md:hidden">
              <table className="w-full min-w-[1100px] border-t border-border text-small">
                <thead className="bg-field text-left text-[11px] font-bold uppercase tracking-[0.06em] text-text-faint">
                  <tr>
                    <th className="px-5 py-2 font-bold">Campanha</th>
                    {METRICAS_DA_TELA.filter((m) => ve(m.chave)).map((m) => m.rotulo).map((h) => (
                      <th key={h} className="px-3 py-2 text-right font-bold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {mostradas.map((c) => {
                    const p = nomeDaCampanha(c.name ?? 'Campanha sem nome');
                    return (
                      <tr key={c.id} title={c.name ?? undefined} className="border-t border-border">
                        <td className="px-5 py-3">
                          <span className="flex items-center gap-2">
                            {p.codigo && <span className="rounded-[6px] bg-primary-soft px-1.5 py-0.5 text-[11px] font-extrabold text-primary-text">{p.codigo}</span>}
                            <span className="font-bold text-text">{p.nome}</span>
                          </span>
                          {(p.meta.length > 0 || p.temperatura) && <span className="text-[11px] text-text-faint">{[...p.meta, p.temperatura && `público ${p.temperatura.toLowerCase()}`].filter(Boolean).join(' · ')}</span>}
                        </td>
                        {ve('investido') && (
                          <td className="px-3 py-3 text-right tabular-nums text-text">
                            {brl(c.spend)}
                            {c.spend !== null && t.spend ? <span className="block text-[11px] text-text-faint">{Math.round((c.spend / t.spend) * 100)}% do total</span> : null}
                          </td>
                        )}
                        {ve('exibicoes') && <td className="px-3 py-3 text-right tabular-nums text-text">{num(c.impressions)}</td>}
                        {ve('cliques') && <td className="px-3 py-3 text-right tabular-nums text-text">{num(c.clicks)}</td>}
                        {ve('ctr') && <td className="px-3 py-3 text-right tabular-nums text-text">{pct(c.ctr)}</td>}
                        {ve('cpc') && <td className={cn('px-3 py-3 text-right tabular-nums', c.cpc !== null && c.cpc === melhorCpc ? 'font-bold text-success' : c.cpc !== null && c.cpc === piorCpc ? 'font-bold text-warning' : 'text-text')}>{brl(c.cpc)}</td>}
                        {ve('cpm') && <td className="px-3 py-3 text-right tabular-nums text-text">{brl(cpm(c))}</td>}
                        {ve('conversas_iniciadas') && <td className="px-3 py-3 text-right tabular-nums text-text">{num(c.conversasIniciadas ?? null)}</td>}
                        {ve('alcance') && <td className="px-3 py-3 text-right tabular-nums text-text">{num(c.reach ?? null)}</td>}
                        {ve('frequencia') && <td className="px-3 py-3 text-right tabular-nums text-text">{dec(c.frequency ?? null)}</td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <ul className="flex flex-col border-t border-border md:hidden">
              {mostradas.map((c) => (
                <li key={c.id} className="flex flex-col gap-1.5 border-b border-border px-4 py-3 last:border-b-0">
                  <span className="font-bold text-text">{rotuloDaCampanha(c.name)}</span>
                  <dl className="grid grid-cols-3 gap-x-3 gap-y-1 text-small">
                    {(
                      [
                        ['investido', 'Investido', brl(c.spend)],
                        ['cliques', 'Cliques', num(c.clicks)],
                        ['cpc', 'CPC', brl(c.cpc)],
                        ['exibicoes', 'Exibições', num(c.impressions)],
                        ['ctr', 'CTR', pct(c.ctr)],
                        ['cpm', 'CPM', brl(cpm(c))],
                        ['conversas_iniciadas', 'Conversas', num(c.conversasIniciadas ?? null)],
                        ['alcance', 'Alcance', num(c.reach ?? null)],
                        ['frequencia', 'Frequência', dec(c.frequency ?? null)],
                      ] as const
                    )
                      .filter(([chave]) => ve(chave))
                      .map(([, k, v]) => (
                      <div key={k}>
                        <dt className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-text-faint">{k}</dt>
                        <dd className="tabular-nums text-text">{v}</dd>
                      </div>
                    ))}
                  </dl>
                </li>
              ))}
            </ul>
            {campanhas.length > campanhasNoResumo && (
              <button type="button" onClick={aoVerTodas} className="border-t border-border px-5 py-3 text-left text-small font-bold text-primary-text hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-text">
                {verTodas ? 'Mostrar menos' : `Ver as ${campanhas.length} campanhas →`}
              </button>
            )}
          </>
        )}
      </section>

      {totalDeCriativos > 0 && (
        <section aria-labelledby="mk-criativos" className={cn(CARTAO, 'flex flex-col gap-3 p-5')}>
          <div className="flex flex-wrap items-baseline gap-2">
            <h3 id="mk-criativos" className="text-body-strong text-text">
              Criativos no ar
            </h3>
            <span className="flex-1 text-small text-text-faint">criativos no ar agora — não segue o período selecionado</span>
            <button type="button" onClick={aoVerTodosCriativos} className="rounded-sm text-small font-bold text-primary-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text">
              {verTodosCriativos ? 'Ver os destaques' : `Ver todos (${totalDeCriativos}) →`}
            </button>
          </div>
          <ul className="grid grid-cols-6 gap-3 max-xl:grid-cols-4 max-md:grid-cols-2">
            {criativos.map(({ anuncio: a, campanha, copias }) => {
              const codigo = nomeDaCampanha(campanha.name ?? '').codigo;
              return (
                <li key={a.id} className="flex min-w-0 flex-col gap-1.5">
                  <div className="relative aspect-[4/5] overflow-hidden rounded-tile border border-border bg-field">
                    {a.thumbnailUrl ? <img src={a.thumbnailUrl} alt="" loading="lazy" className="absolute inset-0 size-full object-cover" /> : <span role="img" aria-label="Miniatura indisponível" className="absolute inset-0" />}
                    {a.format === 'video' && (
                      <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-[6px] bg-surface px-1.5 py-0.5 text-[10px] font-bold text-text">
                        <Play className="size-2.5 fill-current" aria-hidden="true" />
                        Vídeo
                      </span>
                    )}
                  </div>
                  <span className="truncate text-small font-bold text-text" title={a.name ?? undefined}>
                    {a.name ?? 'Anúncio sem nome'}
                  </span>
                  <span className="truncate text-[11px] text-text-faint">
                    {[codigo, copias > 1 ? `${copias} anúncios com este criativo` : null].filter(Boolean).join(' · ') || ' '}
                  </span>
                  {a.videoId && (
                    <a href={facebookVideo(a.videoId)} target="_blank" rel="noopener noreferrer" className="w-fit rounded-sm text-[11px] font-bold text-primary-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text">
                      Ver vídeo
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
          {paginacaoDosCriativos}
        </section>
      )}
    </div>
  );
}
