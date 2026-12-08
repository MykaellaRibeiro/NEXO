import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Clock } from 'lucide-react';
import { toast } from 'sonner';
import { MotivosDePerda, NumerosDoPeriodo } from '@/components/dashboard/BlocosDoPeriodo';
import { FaturamentoDoMes, type EstadoDoFaturamento } from '@/components/dashboard/FaturamentoDoMes';
import { FiltroDePeriodo } from '@/components/dashboard/FiltroDePeriodo';
import { FunilDeConversao, type EstadoDoFunil } from '@/components/dashboard/FunilDeConversao';
import { Indicadores } from '@/components/dashboard/Indicadores';
import { MaisVendidos, type EstadoDosMaisVendidos } from '@/components/dashboard/MaisVendidos';
import { ModalDaMeta } from '@/components/dashboard/ModalDaMeta';
import { CabecalhoTela } from '@/components/layout/CabecalhoTela';
import { useAuth } from '@/hooks/useAuth';
import { useDashboard, type Leitura } from '@/hooks/useDashboard';
import { useTitulo } from '@/hooks/useTitulo';
import { podeConfigurar } from '@/lib/acesso';
import {
  acumuladoPorDia,
  coorte,
  emAbertoNa,
  ganhosNa,
  janelaAnterior,
  leadsNa,
  mesDe,
  motivosDePerda,
  nomeDoMes,
  pct1,
  reais,
  ritmoDoMes,
  subtituloDoPeriodo,
  variacao,
  type Periodo,
} from '@/lib/dashboard';

type ComTentar = { tentarDeNovo: () => void };
type Estado<T> = { st: 'carregando' } | { st: 'sem-fuso' } | { st: 'erro'; tentarDeNovo: () => void } | ({ st: 'pronto' } & T);

/** Junta as leituras de um bloco: alguma com erro, erro (o "Tentar de novo" relê as que
 *  falharam); alguma carregando, carregando; sem fuso, o bloco fica sem número. */
function juntar<T>(semFuso: boolean, leituras: (Leitura<unknown> & ComTentar)[], pronto: () => T): Estado<T> {
  if (semFuso) return { st: 'sem-fuso' };
  const falhas = leituras.filter((l) => l.st === 'erro');
  if (falhas.length) return { st: 'erro', tentarDeNovo: () => falhas.forEach((l) => l.tentarDeNovo()) };
  if (leituras.some((l) => l.st !== 'pronto')) return { st: 'carregando' };
  return { st: 'pronto', ...pronto() };
}

// docs/03-FLUXO.md §5 · Dashboard (D26.1, referência docs/design/v15/dashboard-*.html).
export default function Dashboard() {
  useTitulo('Dashboard');
  const { tenant } = useAuth();
  const pode = tenant ? podeConfigurar(tenant.role) : false;
  const [periodo, setPeriodo] = useState<Periodo>('mes');
  const d = useDashboard(periodo);
  // CX1112-D26 P0: o modal da meta é da empresa em que foi aberto; trocou de empresa, ele
  // fecha (senão "Salvar meta" gravaria a meta na empresa nova).
  const empresa = tenant?.tenantId ?? '';
  const [modal, setModal] = useState<{ empresa: string; aberto: boolean; volta: HTMLElement | null }>({ empresa: '', aberto: false, volta: null });
  const modalAberto = modal.aberto && modal.empresa === empresa;

  const { semFuso, fuso, negocios, meta, motivos, recuperados, funil, doPainel, hoje, janela, motivosFora, semResponsavel, maisVendidos, chaveDoPeriodo } = d;
  const base = [fuso, negocios];
  const ns = doPainel ?? [];
  const metaValor = meta.st === 'pronto' ? meta.v : null;

  const blocos = useMemo(() => {
    const mes = hoje ? mesDe(hoje) : null;
    const anterior = hoje ? janelaAnterior(periodo, hoje) : null;
    const daCoorte = coorte(ns, janela);
    const ganhos = ganhosNa(ns, janela);
    const acumulado = hoje ? acumuladoPorDia(ns, hoje) : [];
    const ritmo = mes ? ritmoDoMes(acumulado[acumulado.length - 1] ?? 0, metaValor, mes) : null;

    const faturamento: EstadoDoFaturamento = (() => {
      const e = juntar(semFuso, [...base, meta], () => ({}));
      if (e.st !== 'pronto') return e;
      return { st: 'pronto', hoje: hoje!, mes: mes!, acumulado, meta: metaValor, ritmo: ritmo! };
    })();

    const funilEstado: EstadoDoFunil = (() => {
      const e = juntar(semFuso, [fuso, funil], () => ({}));
      if (e.st !== 'pronto') return e;
      return { st: 'pronto', etapas: funil.st === 'pronto' ? funil.v : [] };
    })();

    const maisVendidosEstado: EstadoDosMaisVendidos = (() => {
      const e = juntar(semFuso, [fuso, maisVendidos], () => ({}));
      if (e.st !== 'pronto') return e;
      return { st: 'pronto', lista: maisVendidos.st === 'pronto' ? maisVendidos.v : [] };
    })();

    return {
      meta: juntar(semFuso, [...base, meta], () => ({ faturado: ritmo?.faturado ?? 0, meta: metaValor, pct: ritmo?.pct ?? null, diasRestantes: ritmo?.diasRestantes ?? 0 })),
      leads: juntar(semFuso, base, () => ({ n: leadsNa(ns, janela), variacao: anterior ? variacao(leadsNa(ns, janela), leadsNa(ns, anterior)) : null, compara: anterior !== null })),
      conversao: juntar(semFuso, base, () => ({ taxa: daCoorte.taxa, vendas: daCoorte.vendas, leads: daCoorte.leads })),
      // O agora: não depende do período nem do fuso (aparece mesmo sem fuso).
      atencao: juntar(false, [semResponsavel], () => ({ n: semResponsavel.st === 'pronto' ? semResponsavel.v : 0 })),
      faturamento,
      funil: funilEstado,
      maisVendidos: maisVendidosEstado,
      conversaoTotal: negocios.st === 'pronto' && !semFuso ? pct1(daCoorte.taxa) : null,
      numeros: juntar(semFuso, base, () => ({
        emAberto: emAbertoNa(ns, janela),
        diasMedios: ganhos.diasMedios,
        ticket: ganhos.ticket,
        recuperados: (recuperados.st === 'pronto' ? { st: 'pronto', n: recuperados.v } : recuperados.st === 'erro' ? { st: 'erro', tentarDeNovo: recuperados.tentarDeNovo } : { st: 'carregando' }) as Estado<{ n: number }>,
      })),
      motivos: juntar(semFuso, [...base, motivos], () => motivosDePerda(ns, janela, motivosFora ?? new Set())),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [semFuso, fuso, negocios, meta, motivos, recuperados, funil, doPainel, hoje, janela?.de, janela?.ate, motivosFora, periodo, metaValor, semResponsavel, maisVendidos]);

  const abrirMeta = (botao: HTMLElement | null) => setModal({ empresa, aberto: true, volta: botao });

  const salvarMeta = async (valor: number): Promise<string | null> => {
    try {
      const salvo = await d.salvarMeta(valor);
      setModal((m) => ({ ...m, aberto: false }));
      toast.success(`Meta salva: ${reais(salvo)}.`);
      return null;
    } catch (e) {
      const code = (e as { code?: string } | null)?.code;
      console.error('[Dashboard] meta não salva:', { code });
      return code === '42501' ? 'Você não tem permissão para alterar a meta.' : 'Não deu para salvar a meta. Tentar de novo.';
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <CabecalhoTela
        titulo="Dashboard"
        subtitulo={subtituloDoPeriodo(periodo, hoje)}
        acoes={<FiltroDePeriodo valor={periodo} aoMudar={setPeriodo} hoje={hoje} />}
      />

      {semFuso && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-tile bg-warning-soft px-3.5 py-2.5 text-body font-bold text-warning">
          <Clock className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">Defina o fuso da empresa para ver os números.</span>
          {pode && (
            <Link to="/configuracoes" className="rounded-sm underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:py-2">
              Ir para Configurações
            </Link>
          )}
        </div>
      )}

      <Indicadores meta={blocos.meta} leads={blocos.leads} conversao={blocos.conversao} atencao={blocos.atencao} podeDefinirMeta={pode} aoDefinirMeta={abrirMeta} />

      <FaturamentoDoMes estado={blocos.faturamento} mesNome={hoje ? nomeDoMes(hoje) : null} podeDefinirMeta={pode} aoDefinirMeta={() => abrirMeta(document.activeElement as HTMLElement | null)} />

      <div className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        <FunilDeConversao estado={blocos.funil} conversao={blocos.conversaoTotal} empresaToda={tenant?.role === 'agent'} />
        <div className="flex min-w-0 flex-col gap-4">
          <NumerosDoPeriodo estado={blocos.numeros} />
          <MotivosDePerda estado={blocos.motivos} />
        </div>
      </div>

      {/* D26.2: o link do catálogo só para quem acessa o /catalogo (owner e admin, D31a). */}
      <MaisVendidos estado={blocos.maisVendidos} chave={chaveDoPeriodo} empresaToda={tenant?.role === 'agent'} veCatalogo={pode} />

      {pode && (
        <ModalDaMeta
          aberto={modalAberto}
          metaAtual={metaValor}
          voltarPara={modal.volta}
          aoFechar={() => setModal((m) => ({ ...m, aberto: false }))}
          aoSalvar={salvarMeta}
        />
      )}
    </div>
  );
}
