import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AvisoSemFuso } from '@/components/layout/AvisoSemFuso';
import { CabecalhoTela } from '@/components/layout/CabecalhoTela';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { useTitulo } from '@/hooks/useTitulo';
import { podeConfigurar } from '@/lib/acesso';
import { guardarDaEmpresa, lerDaEmpresa, type DaEmpresa } from '@/lib/porEmpresa';
import type { RelatorioPeriodo } from '@/lib/relatorio';
import { janelaDiferente, retorno, semNada, temAnuncioSemNome, type Numeros, type RelatorioAnuncios } from '@/lib/relatorioAnuncios';
import { ATALHOS, dataCurta, duracao, inteiro, minutos, moeda, pct, periodoDoAtalho, textoDaJanela, type Atalho } from '@/lib/relatoriosNaTela';
import { cn } from '@/lib/utils';
import { diaNoFuso } from '@/services/api';
import { lerFusoDaEmpresa, lerRelatorio, lerRelatorioAnuncios } from '@/services/frente/relatorios';
import { Link } from 'react-router-dom';

const OQueAIaViu = lazy(() => import('@/components/relatorios/OQueAIaViu'));
// #36 (PORT-A2, e83): o botão "Compartilhar com o cliente" só baixa quando a tela é da IA (veIa).
const CompartilharRelatorio = lazy(() => import('@/components/relatorios/CompartilharRelatorio').then((m) => ({ default: m.CompartilharRelatorio })));

const SEG =
  'h-[30px] flex-1 rounded-[9px] px-3 text-body text-text-muted transition-colors duration-150 ease-out hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:h-touch';
const SEG_LIGADO = 'bg-primary-soft font-bold text-primary-text';
const CAMPO = 'h-10 rounded-control border border-border bg-field px-2 text-body text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]';
const ESPERA = 'animate-pulse rounded bg-field text-transparent';

// #22 (e73) · "Resultado por campanha e anúncio": carregado só quando aberto (Bloco com
// "Abrir"/"Fechar"), igual a src/pages/Relatorios.tsx da origin/main (ResultadoPorAnuncio).
// Trocar o período some com os dados lidos (a `chave` muda) e a seção volta a pedir, se aberta.
function ResultadoPorAnuncio({ empresa, periodo, aberto, setAberto }: { empresa: string; periodo: { de: string; ate: string }; aberto: boolean; setAberto: (v: boolean) => void }) {
  const ativa = useRef(empresa);
  ativa.current = empresa;
  const [lido, setLido] = useState<DaEmpresa<{ chave: string; carga: { st: 'erro' } | { st: 'pronto'; valor: RelatorioAnuncios | 'sem_acesso' } }> | null>(null);
  const [abertas, setAbertas] = useState<Set<string>>(new Set());
  const chave = `${periodo.de}|${periodo.ate}`;

  useEffect(() => {
    if (!aberto) return;
    const deQuem = empresa;
    let vivo = true;
    void lerRelatorioAnuncios(periodo.de, periodo.ate).then((r) => {
      if (!vivo) return;
      setLido((g) => guardarDaEmpresa(g, { empresa: deQuem, valor: { chave, carga: 'error' in r ? { st: 'erro' } : { st: 'pronto', valor: r.relatorio } } }, ativa.current));
    });
    return () => {
      vivo = false;
    };
  }, [aberto, empresa, periodo.de, periodo.ate, chave]);

  const leitura = lerDaEmpresa(lido, empresa, null);
  const carga = leitura && leitura.chave === chave ? leitura.carga : null;
  const r = carga?.st === 'pronto' ? carga.valor : null;
  if (r === 'sem_acesso') return null; // #20/#22: atendente — a RPC devolve os 4 blocos nulos

  const alternar = (k: string) => setAbertas((a) => { const n = new Set(a); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const linha = (n: Numeros) => `${inteiro(n.leads)} leads · ${inteiro(n.humano)} p/ equipe · ${inteiro(n.ganhos)} ganhos · ${moeda(n.valorGanho)}`;

  return (
    <Bloco
      titulo="Resultado por campanha e anúncio"
      id="rel-anuncios"
      acao={
        <button
          type="button"
          aria-expanded={aberto}
          aria-controls="rel-anuncios-conteudo"
          onClick={() => setAberto(!aberto)}
          className="shrink-0 rounded-control px-2 py-1 text-small font-bold text-primary-text hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
        >
          {aberto ? 'Fechar' : 'Abrir'}
        </button>
      }
    >
      <div id="rel-anuncios-conteudo" className="flex flex-col gap-3">
        {!aberto ? (
          <p className="text-small text-text-muted">Leads, vendas e retorno de cada campanha e anúncio no período.</p>
        ) : carga?.st === 'erro' ? (
          <p className="text-body text-text-muted">Não foi possível carregar o resultado por campanha. Tente de novo em instantes.</p>
        ) : !r ? (
          <div aria-busy="true" aria-label="Carregando o resultado por campanha" className="flex flex-col gap-2">
            <Linha largura="w-56" />
            <Linha largura="w-40" />
            <Linha largura="w-48" />
          </div>
        ) : semNada(r) ? (
          <Vazio texto="Nenhum lead no período." />
        ) : (
          <>
            {janelaDiferente(r.janela, periodo) && (
              <p className="text-small text-text-faint">Gasto: {textoDaJanela(r.janela)}. A Meta não informa o gasto de um período livre; vale a janela mais próxima.</p>
            )}
            {temAnuncioSemNome(r) && (
              <p className="rounded-control border border-divisor p-2 text-small text-text-muted">
                Ligue a conta de anúncios em{' '}
                <Link to="/marketing" className="font-bold text-primary-text underline">
                  Marketing
                </Link>{' '}
                para ver o nome dos anúncios.
              </p>
            )}
            <ul className="flex flex-col divide-y divide-border">
              {r.campanhas.map((c) => {
                const abriu = abertas.has(c.chave);
                return (
                  <li key={c.chave} className="flex flex-col gap-1.5 py-2">
                    <span className="truncate text-body font-bold text-text">{c.campanha}</span>
                    <span className="text-small tabular-nums text-text-muted">
                      {linha(c)} · {moeda(c.gasto)} gasto · {moeda(c.custoPorLead)}/lead · {retorno(c.retorno)}
                    </span>
                    {c.anuncios.length > 0 && (
                      <button type="button" aria-expanded={abriu} onClick={() => alternar(c.chave)} className="self-start text-small font-bold text-primary-text hover:underline">
                        {abriu ? 'Esconder anúncios' : `Ver anúncios (${c.anuncios.length})`}
                      </button>
                    )}
                    {abriu && (
                      <ul className="flex flex-col gap-1.5 rounded-control bg-field p-2">
                        {c.anuncios.map((a) => (
                          <li key={a.adId || a.nome} className="flex flex-col gap-0.5">
                            <span className={cn('truncate text-small font-semibold', a.temNome ? 'text-text' : 'text-text-faint')}>{a.nome}</span>
                            <span className="text-small tabular-nums text-text-muted">{linha(a)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
            {r.semAnuncio && (
              <div className="flex flex-col gap-0.5 border-t border-border pt-2">
                <span className="text-body font-bold text-text">Sem anúncio</span>
                <span className="text-small tabular-nums text-text-muted">{linha(r.semAnuncio)}</span>
              </div>
            )}
            {r.total && (
              <div className="flex flex-col gap-0.5 border-t border-border pt-2">
                <span className="text-body font-bold text-text">Total</span>
                <span className="text-small tabular-nums text-text-muted">{linha(r.total)} · {moeda(r.total.gasto)} gasto</span>
              </div>
            )}
          </>
        )}
      </div>
    </Bloco>
  );
}

function Bloco({ titulo, id, acao, children }: { titulo: string; id: string; acao?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-titulo`} className="flex flex-col gap-3 rounded-panel border border-border bg-surface p-4 shadow-card">
      <div className="flex items-center justify-between gap-2">
        <h2 id={`${id}-titulo`} className="text-body-strong text-text">
          {titulo}
        </h2>
        {acao}
      </div>
      {children}
    </section>
  );
}
/** O número do bloco; carregando, o mesmo elemento com o valor transparente (nada pula, F106). */
function Numero({ rotulo, valor, carregando }: { rotulo: string; valor: string; carregando?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-text-faint">{rotulo}</span>
      <span aria-hidden={carregando || undefined} className={cn('truncate text-[22px] font-extrabold leading-tight tabular-nums text-text', carregando && cn(ESPERA, 'w-16'))}>
        {carregando ? '0' : valor}
      </span>
    </div>
  );
}
const Vazio = ({ texto }: { texto: string }) => <p className="text-body text-text-muted">{texto}</p>;
const Linha = ({ largura = 'w-48', pequena }: { largura?: string; pequena?: boolean }) => (
  <p aria-hidden="true" className={pequena ? 'text-small' : 'text-body'}>
    <span className={cn('inline-block', largura, ESPERA)}>.</span>
  </p>
);
const GRADE = 'grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3';
const RESUMO = ['Leads', 'Vendas', 'Faturamento', 'Perdas', 'Conversão', 'Ticket médio', 'Tempo no funil'];
const SEUS = ['Conversas', 'Vendas', 'Faturamento', 'Conversão', '1ª resposta'];

/** F106 (§8 149 da main): enquanto o relatório não chega, as seções já aparecem na ordem final,
 *  com a altura do estado com dados — o que vem abaixo ("O que a IA viu") não é empurrado. */
function Esqueleto({ ehAgent }: { ehAgent: boolean }) {
  return ehAgent ? (
    <div aria-busy="true" aria-label="Carregando o relatório">
      <Bloco titulo="Seus números" id="rel-carregando-seus">
        <div className={GRADE}>
          {SEUS.map((r) => (
            <Numero key={r} rotulo={r} valor="" carregando />
          ))}
        </div>
      </Bloco>
    </div>
  ) : (
    <div aria-busy="true" aria-label="Carregando o relatório" className="flex flex-col gap-4">
      <Bloco titulo="Resumo" id="rel-carregando-resumo">
        <div className={GRADE}>
          {RESUMO.map((r) => (
            <Numero key={r} rotulo={r} valor="" carregando />
          ))}
        </div>
      </Bloco>
      <Bloco titulo="Funil" id="rel-carregando-funil">
        <Linha largura="w-56" />
      </Bloco>
      <Bloco titulo="Tráfego" id="rel-carregando-trafego">
        <Linha pequena largura="w-40" />
        <div className="grid grid-cols-3 gap-3">
          {['Investido', 'Leads', 'Custo/lead'].map((r) => (
            <Numero key={r} rotulo={r} valor="" carregando />
          ))}
        </div>
        <Linha largura="w-56" />
      </Bloco>
      <Bloco titulo="Vendedores" id="rel-carregando-vendedores">
        <Linha largura="w-56" />
      </Bloco>
    </div>
  );
}

// Relatórios (/relatorios) · src/pages/Relatorios.tsx da origin/main (Relatórios + "O que a IA
// viu" numa aba), no visual do front novo: Hoje · Semana · Mês · Período, sempre em dias do fuso
// da EMPRESA (sem fuso, o aviso de sempre — a main caía em "America/Sao_Paulo"). Resumo, Funil,
// Tráfego e Vendedores pela `relatorio_periodo`; o Atendente vê só "Seus números" (a RPC devolve a
// ele a própria linha). "O que a IA viu" só para owner e admin. Quem tranca é a RPC/RLS/Edge.
export default function Relatorios() {
  useTitulo('Relatórios');
  const { tenant } = useAuth();
  const empresa = tenant?.tenantId ?? '';
  const papel = tenant?.role ?? 'viewer';
  const ehAgent = papel === 'agent';
  const veIa = podeConfigurar(papel);
  const ativa = useRef(empresa);
  ativa.current = empresa;
  const [fuso, setFuso] = useState<DaEmpresa<{ st: 'carregando' } | { st: 'erro' } | { st: 'pronto'; fuso: string | null }> | null>(null);
  const [atalho, setAtalho] = useState<Atalho>('mes');
  const [livre, setLivre] = useState({ de: '', ate: '' });
  const [lido, setLido] = useState<DaEmpresa<{ chave: string; carga: { st: 'erro' } | { st: 'pronto'; relatorio: RelatorioPeriodo } }> | null>(null);
  const [tentativa, setTentativa] = useState(0);
  // #22 (e73): a seção mora aberta ou fechada na página — trocar o período some com os dados
  // lidos (a `chave` muda dentro do próprio `ResultadoPorAnuncio`), e a seção tem de voltar aberta.
  const [anunciosAberto, setAnunciosAberto] = useState(false);

  useEffect(() => {
    const deQuem = empresa;
    let vivo = true;
    setFuso({ empresa: deQuem, valor: { st: 'carregando' } });
    void lerFusoDaEmpresa().then((r) => vivo && setFuso((g) => guardarDaEmpresa(g, { empresa: deQuem, valor: 'error' in r ? { st: 'erro' } : { st: 'pronto', fuso: r.fuso } }, ativa.current)));
    return () => {
      vivo = false;
    };
  }, [empresa, tentativa]);
  const cargaDoFuso = lerDaEmpresa(fuso, empresa, { st: 'carregando' } as const);
  const tz = cargaDoFuso.st === 'pronto' ? cargaDoFuso.fuso : null;
  const hoje = tz ? diaNoFuso(tz) : null;
  const periodo = useMemo(() => (hoje ? periodoDoAtalho(atalho, hoje, atalho === 'periodo' ? livre : null) : null), [hoje, atalho, livre]);
  const chave = periodo ? `${periodo.de}|${periodo.ate}|${tentativa}` : null;

  useEffect(() => {
    if (!periodo || !chave) return;
    const deQuem = empresa;
    let vivo = true;
    void lerRelatorio(periodo.de, periodo.ate).then((r) => {
      if (!vivo) return;
      setLido((g) => guardarDaEmpresa(g, { empresa: deQuem, valor: { chave, carga: 'error' in r ? { st: 'erro' } : { st: 'pronto', relatorio: r.relatorio } } }, ativa.current));
    });
    return () => {
      vivo = false;
    };
  }, [empresa, periodo, chave]);
  const leitura = lerDaEmpresa(lido, empresa, null);
  const carga = leitura && leitura.chave === chave ? leitura.carga : null;
  const rel = carga?.st === 'pronto' ? carga.relatorio : null;
  const demora = rel?.funil.maiorTempo ?? null;
  const maxHoras = rel ? Math.max(0, ...rel.funil.etapas.map((e) => e.horasMedia ?? 0)) : 0;
  const janela = rel ? textoDaJanela(rel.trafego.janela) : null;

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <CabecalhoTela
        titulo="Relatórios"
        subtitulo="Os números do período, em dias da empresa"
        acoes={
          veIa && empresa ? (
            <Suspense fallback={null}>
              <CompartilharRelatorio tenantId={empresa} periodo={periodo} />
            </Suspense>
          ) : undefined
        }
      />
      {cargaDoFuso.st === 'carregando' ? (
        <Esqueleto ehAgent={ehAgent} />
      ) : cargaDoFuso.st === 'erro' || !tz ? (
        <AvisoSemFuso falhou={cargaDoFuso.st === 'erro'} oQue="ver os relatórios" podeConfigurar={podeConfigurar(papel)} tentarDeNovo={() => setTentativa((n) => n + 1)} />
      ) : (
        <>
          <div className="flex flex-col gap-2">
            <div role="radiogroup" aria-label="Período" className="vidro-controle flex gap-0.5 p-[3px]">
              {ATALHOS.map((a) => (
                <button key={a.valor} type="button" role="radio" aria-checked={atalho === a.valor} onClick={() => setAtalho(a.valor)} className={cn(SEG, atalho === a.valor && SEG_LIGADO)}>
                  {a.rotulo}
                </button>
              ))}
            </div>
            {atalho === 'periodo' && (
              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-1 text-label text-text-muted">
                  De
                  <input type="date" value={livre.de} max={hoje ?? undefined} onChange={(e) => setLivre((l) => ({ ...l, de: e.target.value }))} className={CAMPO} />
                </label>
                <label className="flex flex-col gap-1 text-label text-text-muted">
                  Até
                  <input type="date" value={livre.ate} max={hoje ?? undefined} onChange={(e) => setLivre((l) => ({ ...l, ate: e.target.value }))} className={CAMPO} />
                </label>
              </div>
            )}
            <p aria-live="polite" className="min-h-5 px-1 text-small text-text-faint">
              {periodo ? `${dataCurta(periodo.de)} a ${dataCurta(periodo.ate)}` : atalho === 'periodo' ? 'Escolha as duas datas (até hoje).' : ''}
            </p>
          </div>

          {carga?.st === 'erro' ? (
            <div role="alert" className="flex flex-col items-start gap-2 rounded-panel border border-border bg-surface p-5 shadow-card">
              <p className="text-body text-text-muted">Não foi possível carregar o relatório.</p>
              <Button type="button" variant="secondary" onClick={() => setTentativa((n) => n + 1)}>
                Tentar de novo
              </Button>
            </div>
          ) : !periodo ? null : !rel ? (
            <Esqueleto ehAgent={ehAgent} />
          ) : ehAgent ? (
            <Bloco titulo="Seus números" id="rel-seus">
              {!rel.vendedores[0] ? (
                <Vazio texto="Nenhuma conversa sua no período." />
              ) : (
                <div className={GRADE}>
                  <Numero rotulo="Conversas" valor={inteiro(rel.vendedores[0].conversas)} />
                  <Numero rotulo="Vendas" valor={inteiro(rel.vendedores[0].vendas)} />
                  <Numero rotulo="Faturamento" valor={moeda(rel.vendedores[0].receita)} />
                  <Numero rotulo="Conversão" valor={pct(rel.vendedores[0].conversao)} />
                  <Numero rotulo="1ª resposta" valor={minutos(rel.vendedores[0].primeiraRespostaMin)} />
                </div>
              )}
            </Bloco>
          ) : (
            <div className="flex flex-col gap-4">
              <Bloco titulo="Resumo" id="rel-resumo">
                <div className={GRADE}>
                  <Numero rotulo="Leads" valor={inteiro(rel.resumo.leads)} />
                  <Numero rotulo="Vendas" valor={inteiro(rel.resumo.vendas)} />
                  <Numero rotulo="Faturamento" valor={moeda(rel.resumo.receita)} />
                  <Numero rotulo="Perdas" valor={inteiro(rel.resumo.perdas)} />
                  <Numero rotulo="Conversão" valor={pct(rel.resumo.conversao)} />
                  <Numero rotulo="Ticket médio" valor={moeda(rel.resumo.ticketMedio)} />
                  <Numero rotulo="Tempo no funil" valor={duracao(rel.resumo.tempoMedioFunilHoras)} />
                </div>
              </Bloco>
              <Bloco titulo="Funil" id="rel-funil">
                {!demora ? (
                  <Vazio texto="Sem tempo de etapa no período." />
                ) : (
                  <>
                    <p className="text-body text-text-muted">
                      Onde o lead mais demora: <span className="font-bold text-text">{demora.etapa}</span> · <span className="font-bold tabular-nums text-text">{duracao(demora.horas)}</span> em média
                    </p>
                    <ul className="flex flex-col gap-2">
                      {rel.funil.etapas.map((e) => (
                        <li key={e.etapa} className="flex flex-col gap-1">
                          <div className="flex items-baseline justify-between gap-2 text-body">
                            <span className="truncate text-text">{e.etapa}</span>
                            <span className="shrink-0 text-small tabular-nums text-text-muted">
                              {inteiro(e.negociosAgora)} agora · {duracao(e.horasMedia)}
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-field">
                            <div className="h-1.5 rounded-full bg-primary" style={{ width: `${maxHoras > 0 && e.horasMedia ? Math.max(4, (e.horasMedia / maxHoras) * 100) : 0}%` }} />
                          </div>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </Bloco>
              <Bloco titulo="Tráfego" id="rel-trafego">
                {janela && <p className="text-small text-text-faint">{janela}</p>}
                <div className="grid grid-cols-3 gap-3">
                  <Numero rotulo="Investido" valor={moeda(rel.trafego.total.investimento)} />
                  <Numero rotulo="Leads" valor={inteiro(rel.trafego.total.leads)} />
                  <Numero rotulo="Custo/lead" valor={moeda(rel.trafego.total.custoPorLead)} />
                </div>
                {rel.trafego.canais.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-text-faint">Leads por canal</span>
                    <ul aria-label="Leads por canal" className="flex flex-wrap gap-x-4 gap-y-1">
                      {rel.trafego.canais.map((c) => (
                        <li key={c.canal} className="text-body text-text">
                          {c.canal} <span className="font-bold tabular-nums">{inteiro(c.leads)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </Bloco>
              {periodo && <ResultadoPorAnuncio empresa={empresa} periodo={periodo} aberto={anunciosAberto} setAberto={setAnunciosAberto} />}
              <Bloco titulo="Vendedores" id="rel-vendedores">
                {rel.vendedores.length === 0 ? (
                  <Vazio texto="Nenhum vendedor com conversa no período." />
                ) : (
                  <ul aria-label="Vendedores" className="flex flex-col divide-y divide-border">
                    {rel.vendedores.map((v) => (
                      <li key={v.nome} className="flex items-start justify-between gap-3 py-2">
                        <div className="min-w-0">
                          <p className="truncate text-body font-bold text-text">{v.nome}</p>
                          <p className="text-small tabular-nums text-text-faint">
                            {inteiro(v.conversas)} conversas · 1ª resposta {minutos(v.primeiraRespostaMin)}
                          </p>
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="text-body font-bold tabular-nums text-text">{inteiro(v.vendas)} vendas</p>
                          <p className="text-small tabular-nums text-text-muted">{moeda(v.receita)}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Bloco>
            </div>
          )}
          {veIa && (
            <Suspense fallback={<div aria-busy="true" aria-label="Carregando o que a IA viu" className="h-28 animate-pulse rounded-panel bg-field" />}>
              <OQueAIaViu fuso={tz} />
            </Suspense>
          )}
        </>
      )}
    </div>
  );
}
