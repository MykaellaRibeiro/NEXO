import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Target } from 'lucide-react';
import { toast } from 'sonner';
import { PainelDoMarketing } from '@/components/marketing/PainelDoMarketing';
import { PersonalizarMetricas } from '@/components/marketing/PersonalizarMetricas';
import { CabecalhoTela } from '@/components/layout/CabecalhoTela';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { useMarketing } from '@/hooks/useMarketing';
import { useTitulo } from '@/hooks/useTitulo';
import { podeConfigurar } from '@/lib/acesso';
import {
  campanhasDaJanela,
  campanhasVisiveis,
  CAMPANHAS_NO_RESUMO,
  criativos as escolherCriativos,
  CRIATIVOS_POR_PAGINA,
  emVeiculacao,
  JANELA_PADRAO,
  JANELAS,
  metricasVisiveis,
  periodo as rotuloDoPeriodo,
  rotuloDaConta,
  totais as somar,
  type Ordem,
} from '@/lib/marketing';
import { lerDaEmpresa, type DaEmpresa } from '@/lib/porEmpresa';
import { cn } from '@/lib/utils';
import { souDaWolf } from '@/services/frente/seletor';
import type { MetaWindowPreset } from '@/services/api';

const ModalContaDaMeta = lazy(() => import('@/components/marketing/ModalContaDaMeta'));

const SEG =
  'inline-flex h-[30px] shrink-0 items-center whitespace-nowrap rounded-[9px] px-3 text-body text-text-muted transition-colors duration-150 ease-out hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text disabled:opacity-50 [@media(pointer:coarse)]:h-touch';
const SEG_LIGADO = 'bg-primary-soft font-bold text-primary-text';
const VAZIO = 'flex flex-col items-center gap-1 rounded-panel border border-border bg-surface px-6 py-12 text-center shadow-card';

/** "18/11/2026 às 03:10" no fuso da empresa; sem fuso, nada (nunca o do navegador). */
const instante = (iso: string, fuso: string | null) => {
  if (!fuso) return null;
  try {
    return new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso)).replace(',', ' às');
  } catch {
    return null;
  }
};
const hora = (iso: string, fuso: string | null) => {
  if (!fuso) return null;
  try {
    return new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
  } catch {
    return null;
  }
};

// Marketing (/marketing) · src/components/Marketing.tsx da origin/main (o painel aprovado,
// MarketingView.tsx, que é a referência v15), no visual do front novo: o que está rodando na
// conta Meta da empresa, medido na janela escolhida (Hoje · 7 · 14 · 30 · 90 dias · Todo o
// período). Com mais de uma conta ativa, o seletor de conta no topo (a main lia só a primeira).
// "Sincronizar" (owner/admin) chama a `meta-ads-sync`. Sem conta: "Escolher conta de anúncios"
// só para a equipe Wolf; os outros, "Fale com a Wolf.". O Atendente não entra (rota e lateral).
export default function Marketing() {
  useTitulo('Marketing');
  const { tenant } = useAuth();
  const papel = tenant?.role ?? 'viewer';
  const empresa = tenant?.tenantId ?? '';
  const [contaEscolhida, setContaEscolhida] = useState<DaEmpresa<string> | null>(null);
  const m = useMarketing(lerDaEmpresa<string | null>(contaEscolhida, empresa, null));
  const [janela, setJanela] = useState<MetaWindowPreset>(JANELA_PADRAO);
  const [busca, setBusca] = useState('');
  const [ordem, setOrdem] = useState<Ordem>('spend');
  const [todas, setTodas] = useState(false);
  const [verTodas, setVerTodas] = useState(false);
  const [verTodosCriativos, setVerTodosCriativos] = useState(false);
  const [pagina, setPagina] = useState(0);
  const [sincronizando, setSincronizando] = useState(false);
  const [wolf, setWolf] = useState<DaEmpresa<boolean> | null>(null);
  const [modal, setModal] = useState(false);
  const [personalizando, setPersonalizando] = useState(false);
  /** O modal só baixa na primeira vez que a Wolf abre; depois fica montado (o foco volta ao fechar). */
  const [modalBaixado, setModalBaixado] = useState(false);
  const voltarPara = useRef<HTMLElement | null>(null);

  useEffect(() => {
    let vivo = true;
    void souDaWolf().then((s) => vivo && setWolf({ empresa, valor: s }));
    return () => {
      vivo = false;
    };
  }, [empresa]);
  const daWolf = lerDaEmpresa(wolf, empresa, false);

  const metricasDaTela = useMemo(() => metricasVisiveis(m.metricas), [m.metricas]);
  const fuso = m.config.st === 'pronto' ? m.config.fuso : null;
  const d = m.dados;
  const carregando = m.config.st === 'carregando' || (m.conta !== null && (!d || d.campanhas.st === 'carregando' || d.anuncios.st === 'carregando' || d.janelas.st === 'carregando'));
  const identidade = d?.campanhas.st === 'pronto' ? d.campanhas.valor : [];
  const anuncios = d?.anuncios.st === 'pronto' ? d.anuncios.valor : [];
  const janelas = d?.janelas.st === 'pronto' ? d.janelas.valor : {};
  const falhas = d ? ([d.campanhas.st === 'erro' && 'as campanhas', d.anuncios.st === 'erro' && 'os anúncios', d.janelas.st === 'erro' && 'os números do período'].filter(Boolean) as string[]) : [];
  const temDado = identidade.length > 0 || anuncios.length > 0;
  const ativa = janelas[janela];
  const daJanela = useMemo(() => campanhasDaJanela(ativa), [ativa]);
  const fatia = useMemo(() => campanhasVisiveis(daJanela, { todas, busca, ordem }), [daJanela, todas, busca, ordem]);
  const escondidas = useMemo(() => daJanela.filter((c) => !emVeiculacao(c)).length, [daJanela]);
  const t = useMemo(() => somar(fatia), [fatia]);
  const cri = useMemo(() => escolherCriativos(anuncios, fatia, todas), [anuncios, fatia, todas]);
  const paginas = Math.max(1, Math.ceil(cri.todos.length / CRIATIVOS_POR_PAGINA));
  const paginaAtual = Math.min(pagina, paginas - 1);
  const ultimaSync = useMemo(() => {
    const t0 = [...daJanela.map((c) => c.syncedAt), ...anuncios.map((a) => a.syncedAt)].map((x) => Date.parse(x)).filter((n) => !Number.isNaN(n));
    return t0.length ? new Date(Math.max(...t0)).toISOString() : null;
  }, [daJanela, anuncios]);
  const parcial = janela === 'today' && ativa ? hora(ativa.syncedAt, fuso) : null;
  const periodo = ativa?.dateStart && ativa?.dateStop ? rotuloDoPeriodo(ativa.dateStart, ativa.dateStop) : JANELAS.find((j) => j.valor === janela)!.rotulo;

  const sincronizar = async () => {
    if (sincronizando) return;
    setSincronizando(true);
    const r = await m.sincronizar();
    setSincronizando(false);
    if (r === null) return;
    if (!('error' in r)) return void toast.success('Sincronizado — os dados da Meta estão atualizados.');
    if (r.error === 'recente') return void toast('Os dados já estão atualizados.', { description: 'A sincronização automática roda em intervalos — a última foi há poucos minutos.' });
    if (r.error === 'forbidden') return void toast.error('Não foi possível sincronizar agora.', { description: 'Só o dono ou um admin desta empresa sincroniza a Meta.' });
    toast.error('Não foi possível sincronizar agora.', { description: `Código: ${r.codigo}` });
  };

  const contas = m.config.st === 'pronto' ? m.config.contas : [];
  // F115: enquanto a configuração lê, os botões do cabeçalho já estão lá, desligados (no celular
  // eles ocupam uma linha inteira e, chegando depois, empurravam o painel). Sem conta, somem.
  const lendoConfig = m.config.st === 'carregando';
  const acoes = (
    <div className="flex flex-wrap items-center gap-2 max-md:w-full">
      {contas.length > 1 && (
        <label className="flex items-center gap-2 text-small text-text-muted max-md:w-full">
          Conta
          <select
            value={m.conta ?? ''}
            onChange={(e) => setContaEscolhida({ empresa, valor: e.target.value })}
            className="h-botao min-w-0 rounded-control border border-border bg-surface px-2 text-body text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:flex-1"
          >
            {contas.map((c) => (
              <option key={c} value={c}>
                {rotuloDaConta(c)}
              </option>
            ))}
          </select>
        </label>
      )}
      {(m.conta || lendoConfig) && (
        <Button type="button" variant="secondary" disabled={carregando || sincronizando} onClick={m.recarregar}>
          <RefreshCw aria-hidden="true" />
          Recarregar
        </Button>
      )}
      {daWolf && m.conta && (
        <Button type="button" variant="secondary" aria-expanded={personalizando} onClick={() => setPersonalizando((v) => !v)}>
          Personalizar métricas
        </Button>
      )}
      {(m.conta || lendoConfig) && podeConfigurar(papel) && (
        <Button type="button" variant="primary" carregando={sincronizando} disabled={lendoConfig} onClick={() => void sincronizar()}>
          {sincronizando ? 'Sincronizando…' : 'Sincronizar'}
        </Button>
      )}
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      <CabecalhoTela titulo="Marketing" subtitulo="Campanhas e anúncios em veiculação na conta Meta desta empresa." acoes={acoes} />

      {m.config.st === 'erro' ? (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-panel border border-border bg-surface p-5 shadow-card">
          <p className="text-body text-text-muted">Não carregou a configuração de anúncios.</p>
          <Button type="button" variant="secondary" onClick={m.tentarDeNovo}>
            Tentar de novo
          </Button>
        </div>
      ) : m.config.st === 'pronto' && !m.conta ? (
        <div className={VAZIO}>
          <Target className="mb-2 size-7 text-text-faint" aria-hidden="true" />
          <p className="text-body-strong text-text">Nenhuma conta de anúncio conectada.</p>
          {daWolf ? (
            <>
              <p className="max-w-md text-small text-text-muted">A sincronização precisa saber qual das contas do token ela deve ler. Escolha uma para esta empresa.</p>
              <Button
                type="button"
                variant="primary"
                className="mt-3"
                onClick={(e) => {
                  voltarPara.current = e.currentTarget;
                  setModalBaixado(true);
                  setModal(true);
                }}
              >
                Escolher conta de anúncios
              </Button>
            </>
          ) : (
            <p className="text-small text-text-muted">Fale com a Wolf.</p>
          )}
        </div>
      ) : (
        <>
          {daWolf && personalizando && <PersonalizarMetricas key={empresa} atuais={metricasDaTela} aoFechar={() => setPersonalizando(false)} aoSalvar={m.relerMetricas} />}
          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="Período" className="vidro-controle flex max-w-full gap-0.5 overflow-x-auto p-[3px]">
              {JANELAS.map((j) => (
                <button key={j.valor} type="button" aria-pressed={janela === j.valor} disabled={carregando} onClick={() => setJanela(j.valor)} className={cn(SEG, janela === j.valor && SEG_LIGADO)}>
                  {j.rotulo}
                </button>
              ))}
            </div>
            {parcial && <span className="rounded-[8px] bg-warning-soft px-2 py-1 text-small font-bold text-warning">parcial, até {parcial} — o dia é o da conta de anúncios da Meta</span>}
            {/* F115: a linha da conta existe desde o primeiro quadro (vazia enquanto lê): no celular
                ela quebra para baixo do seletor e, chegando depois, empurrava o painel. */}
            <span className="ml-auto min-h-4 text-small text-text-faint max-md:ml-0 max-md:w-full">{m.conta && `Meta Ads · ${rotuloDaConta(m.conta)}`}</span>
          </div>

          {falhas.length > 0 && (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-tile bg-danger-soft px-3.5 py-2.5 text-body text-danger">
              <span className="min-w-0 flex-1">Não carregou {falhas.join(', ')}.</span>
              <Button type="button" size="sm" variant="secondary" onClick={m.tentarDeNovo}>
                Tentar de novo
              </Button>
            </div>
          )}

          {carregando && !temDado ? (
            <div aria-busy="true" aria-label="Carregando campanhas e anúncios" className="flex flex-col gap-4">
              <div className="h-8 w-64 animate-pulse rounded-tile bg-field" />
              <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
                <div className="h-[220px] animate-pulse rounded-panel bg-field" />
                <div className="h-[220px] animate-pulse rounded-panel bg-field" />
              </div>
              <div className="h-[260px] animate-pulse rounded-panel bg-field" />
            </div>
          ) : falhas.length === 0 && !temDado ? (
            <div className={VAZIO}>
              <p className="text-body-strong text-text">Esta conta ainda não foi sincronizada</p>
              <p className="max-w-lg text-small text-text-muted">A conta está configurada, mas nenhuma campanha ou anúncio dela foi gravado ainda. A sincronização com a Meta roda no servidor — esta tela lê o que ela deixou.</p>
            </div>
          ) : temDado && daJanela.length === 0 && d?.janelas.st === 'pronto' ? (
            <div className={VAZIO}>
              <p className="text-body-strong text-text">Nenhuma campanha veiculou neste período</p>
              <p className="max-w-lg text-small text-text-muted">A Meta não devolve número para campanha que não rodou. Escolha um período maior.</p>
            </div>
          ) : (
            daJanela.length > 0 && (
              <div className={cn('transition-opacity duration-150', carregando && 'opacity-60')}>
                <PainelDoMarketing
                  campanhas={fatia}
                  totais={t}
                  periodo={periodo}
                  sincronizadoEm={ultimaSync ? instante(ultimaSync, fuso) : null}
                  campanhasNoResumo={CAMPANHAS_NO_RESUMO}
                  verTodas={verTodas}
                  aoVerTodas={() => setVerTodas((v) => !v)}
                  ordem={ordem}
                  aoMudarOrdem={setOrdem}
                  busca={busca}
                  aoBuscar={setBusca}
                  todas={todas}
                  aoMudarTodas={() => setTodas((v) => !v)}
                  escondidas={escondidas}
                  criativos={verTodosCriativos ? cri.todos.slice(paginaAtual * CRIATIVOS_POR_PAGINA, (paginaAtual + 1) * CRIATIVOS_POR_PAGINA).map((c) => ({ ...c, copias: 1 })) : cri.destaque}
                  totalDeCriativos={cri.todos.length}
                  verTodosCriativos={verTodosCriativos}
                  aoVerTodosCriativos={() => {
                    setVerTodosCriativos((v) => !v);
                    setPagina(0);
                  }}
                  metricas={metricasDaTela}
                  paginacaoDosCriativos={
                    verTodosCriativos && paginas > 1 ? (
                      <div className="flex items-center justify-end gap-2 text-small text-text-muted">
                        <Button type="button" size="sm" variant="secondary" disabled={paginaAtual === 0} onClick={() => setPagina(paginaAtual - 1)}>
                          Anterior
                        </Button>
                        <span className="tabular-nums">
                          {paginaAtual + 1} de {paginas}
                        </span>
                        <Button type="button" size="sm" variant="secondary" disabled={paginaAtual >= paginas - 1} onClick={() => setPagina(paginaAtual + 1)}>
                          Próxima
                        </Button>
                      </div>
                    ) : null
                  }
                />
              </div>
            )
          )}
        </>
      )}

      {modalBaixado && (
        <Suspense fallback={null}>
          <ModalContaDaMeta aberto={modal} voltarPara={voltarPara.current} aoFechar={() => setModal(false)} aoSalvar={m.tentarDeNovo} />
        </Suspense>
      )}
    </div>
  );
}
