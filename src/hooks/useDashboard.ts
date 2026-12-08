import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { janelaDoPeriodo, type EtapaDoPainel, type NegocioDoPainel, type Periodo } from '@/lib/dashboard';
import { api, contarConversasSemResponsavel, diaNoFuso, fetchPipelineOuErro, lerFunilDoPeriodo } from '@/services/api';
import { lerMaisVendidos } from '@/services/frente/dashboard';

/** Estado de uma leitura do Dashboard: cada bloco olha as suas. */
export type Leitura<T> = { st: 'carregando' } | { st: 'erro' } | { st: 'pronto'; v: T };
type Recurso<T> = Leitura<T> & { tentarDeNovo: () => void };

const CARREGANDO = { st: 'carregando' } as const;

/** Uma leitura com a sua própria "Tentar de novo". `ler` nulo = ainda não dá para ler
 *  (sem fuso): fica carregando e nada sai. Resposta de uma leitura
 *  anterior (outra empresa, outro período) é descartada. */
function useRecurso<T>(ler: (() => Promise<T>) | null, chave: string): Recurso<T> {
  const [estado, setEstado] = useState<{ chave: string; leitura: Leitura<T> }>({ chave, leitura: CARREGANDO });
  const [tentativa, setTentativa] = useState(0);
  useEffect(() => {
    setEstado({ chave, leitura: CARREGANDO });
    if (!ler) return;
    let vivo = true;
    ler().then(
      (v) => vivo && setEstado({ chave, leitura: { st: 'pronto', v } }),
      () => vivo && setEstado({ chave, leitura: { st: 'erro' } }),
    );
    return () => {
      vivo = false;
    };
    // `ler` muda junto com `chave`: a chave é quem decide reler.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave, tentativa, ler === null]);
  const tentarDeNovo = useCallback(() => setTentativa((t) => t + 1), []);
  const leitura = estado.chave === chave ? estado.leitura : CARREGANDO;
  return { ...leitura, tentarDeNovo };
}

// docs/03-FLUXO.md §5 (D26.1). Fontes, todas do antigo (src/components/Dashboard.tsx da
// origin/main) menos o funil: fuso (`fetchTenantTimezone`, R1), negócios
// (`fetchPipelineOuErro`), meta (`fetchTenantGoal`), motivos de perda
// (`fetchDealLostReasons`, para tirar o `contato_apagado`), leads recuperados
// (`fetchRecoveredLeadsCount`) e o funil (`lerFunilDoPeriodo`, contrato do backend,
// contratos-front-1111 item 1). Sem fuso não há recorte: nada no fuso do navegador.
export function useDashboard(periodo: Periodo) {
  const { tenant } = useAuth();
  const empresa = tenant?.tenantId ?? '';

  const fuso = useRecurso(
    useCallback(() => api.fetchTenantTimezone(empresa), [empresa]),
    `fuso:${empresa}`,
  );
  const tz = fuso.st === 'pronto' ? fuso.v : null;
  const semFuso = fuso.st === 'pronto' && !fuso.v;

  const negocios = useRecurso(
    useCallback(() => fetchPipelineOuErro().then((r) => {
      if (!r.ok) throw new Error('negócios');
      return r.negocios;
    }), []),
    `negocios:${empresa}`,
  );
  const meta = useRecurso(useCallback(() => api.fetchTenantGoal(), []), `meta:${empresa}`);
  const motivos = useRecurso(useCallback(() => api.fetchDealLostReasons(), []), `motivos:${empresa}`);
  // Conversas sem responsável AGORA (contrato do backend item 3): não depende do período
  // nem do fuso.
  const semResponsavel = useRecurso(
    useCallback(
      () =>
        contarConversasSemResponsavel().then((r) => {
          if (!r.ok) throw new Error('conversas sem responsável');
          return r.total;
        }),
      [],
    ),
    `sem-responsavel:${empresa}`,
  );

  // "Hoje" no fuso da empresa; refeito quando o fuso chega.
  const hoje = useMemo(() => (tz ? diaNoFuso(tz) : null), [tz]);
  const janela = hoje ? janelaDoPeriodo(periodo, hoje) : null;
  const chaveDoPeriodo = `${empresa}:${tz}:${janela ? `${janela.de}..${janela.ate}` : 'tudo'}`;

  const lerRecuperados = useMemo(() => {
    if (!tz || !hoje) return null;
    // R1: a main tirou o `fetchRecoveredLeadsCount` (4faaad8); os recuperados vêm do
    // `fetchDashboardResumo` (RPC `dashboard_resumo`), pelos dias locais do período.
    return () => api.fetchDashboardResumo(empresa, janela ? { first: janela.de, last: janela.ate } : null).then((r) => r.recuperados);
  }, [tz, hoje, janela?.de, janela?.ate]); // eslint-disable-line react-hooks/exhaustive-deps
  const recuperados = useRecurso(lerRecuperados, `recuperados:${chaveDoPeriodo}`);

  // Em "Tudo", `p_from` e `p_to` vão nulos: o histórico inteiro.
  const lerFunil = useMemo(() => {
    if (!tz || !hoje) return null;
    return () => lerFunilDoPeriodo(janela?.de ?? null, janela?.ate ?? null).then((r): EtapaDoPainel[] => {
        if (!r.ok) throw new Error('funil');
        return r.etapas;
      });
  }, [tz, hoje, janela?.de, janela?.ate]); // eslint-disable-line react-hooks/exhaustive-deps
  const funil = useRecurso(lerFunil, `funil:${chaveDoPeriodo}`);

  // D26.2 · Mais vendidos (`report_mais_vendidos`, envelope em frente/dashboard.ts): as datas
  // locais do período; em "Tudo", nulas.
  const lerMais = useMemo(() => {
    if (!tz || !hoje) return null;
    return () => lerMaisVendidos(janela?.de ?? null, janela?.ate ?? null).then((r) => {
        if (!r.ok) throw new Error('mais vendidos');
        return r.lista;
      });
  }, [tz, hoje, janela?.de, janela?.ate]); // eslint-disable-line react-hooks/exhaustive-deps
  const maisVendidos = useRecurso(lerMais, `mais-vendidos:${chaveDoPeriodo}`);

  /** Os negócios com os dias no fuso da empresa. */
  const doPainel = useMemo<NegocioDoPainel[] | null>(() => {
    if (negocios.st !== 'pronto' || !tz) return null;
    const dia = (iso?: string | null) => (iso ? diaNoFuso(tz, new Date(iso)) : null);
    return negocios.v.map((d) => ({
      criado: dia(d.createdAt),
      ganho: dia(d.wonAt),
      perdido: dia(d.lostAt),
      diasAteGanhar: d.wonAt && d.createdAt ? (Date.parse(d.wonAt) - Date.parse(d.createdAt)) / 86400000 : null,
      valor: Number(d.value) || 0,
      motivoId: d.lostReasonId ?? null,
      motivo: d.lostReason ?? null,
    }));
  }, [negocios, tz]);

  /** Ids do motivo de fábrica `contato_apagado` (apagar contato não é perda, D22). */
  const motivosFora = useMemo(
    () => (motivos.st === 'pronto' ? new Set(motivos.v.filter((m) => m.systemKey === 'contato_apagado').map((m) => m.id)) : null),
    [motivos],
  );

  /** Grava a meta (`saveTenantGoal`) e mostra o valor que o banco devolveu. Lança. */
  const [metaSalva, setMetaSalva] = useState<{ empresa: string; valor: number } | null>(null);
  const salvarMeta = useCallback(
    async (valor: number) => {
      const salvo = await api.saveTenantGoal(valor);
      setMetaSalva({ empresa, valor: salvo });
      return salvo;
    },
    [empresa],
  );
  const metaAtual: Leitura<number | null> =
    metaSalva && metaSalva.empresa === empresa && meta.st !== 'carregando' ? { st: 'pronto', v: metaSalva.valor } : meta;

  return { fuso, tz, semFuso, hoje, janela, negocios, doPainel, meta: { ...metaAtual, tentarDeNovo: meta.tentarDeNovo }, salvarMeta, motivos, motivosFora, recuperados, funil, maisVendidos, chaveDoPeriodo, semResponsavel };
}
