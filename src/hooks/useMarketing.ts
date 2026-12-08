import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { guardarDaEmpresa, lerDaEmpresa, type DaEmpresa } from '@/lib/porEmpresa';
import { lerAnuncios, lerCampanhas, lerConfigDoMarketing, lerJanelas, lerMetricasEscolhidas, sincronizarMeta } from '@/services/frente/marketing';
import type { MetaCampaignWindows } from '@/services/api';
import type { MetaAd, MetaCampaign } from '@/types';

export type CargaDaConfig = { st: 'carregando' } | { st: 'erro' } | { st: 'pronto'; contas: string[]; fuso: string | null };
export type Parte<T> = { st: 'carregando' } | { st: 'erro' } | { st: 'pronto'; valor: T };
export interface DadosDaConta {
  conta: string;
  campanhas: Parte<MetaCampaign[]>;
  anuncios: Parte<MetaAd[]>;
  janelas: Parte<MetaCampaignWindows>;
}

// Marketing (src/components/Marketing.tsx:252-312 da origin/main): primeiro a configuração (as
// contas ativas e o fuso; sem ela não há o que ler), depois as três leituras da conta escolhida,
// cada uma por si (uma que falha não derruba as outras). Com mais de uma conta, a tela escolhe
// qual (a main lia só a primeira). Tudo marcado com a empresa de quem leu (padrão `porEmpresa`):
// na troca, nada da anterior aparece. "Recarregar" relê sem esconder a tela.
export function useMarketing(contaEscolhida: string | null) {
  const { tenant } = useAuth();
  const empresa = tenant?.tenantId ?? '';
  const ativa = useRef(empresa);
  ativa.current = empresa;
  const [config, setConfig] = useState<DaEmpresa<CargaDaConfig> | null>(null);
  const [dados, setDados] = useState<DaEmpresa<DadosDaConta> | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [recarga, setRecarga] = useState(0);
  const [metricas, setMetricas] = useState<DaEmpresa<string[] | null> | null>(null);
  const [leituraDasMetricas, setLeituraDasMetricas] = useState(0);

  useEffect(() => {
    const deQuem = empresa;
    let vivo = true;
    setConfig({ empresa: deQuem, valor: { st: 'carregando' } });
    void lerConfigDoMarketing().then((r) => {
      if (!vivo) return;
      const valor: CargaDaConfig = 'error' in r ? { st: 'erro' } : { st: 'pronto', contas: r.contas, fuso: r.fuso };
      setConfig((g) => guardarDaEmpresa(g, { empresa: deQuem, valor }, ativa.current));
    });
    return () => {
      vivo = false;
    };
  }, [empresa, tentativa]);

  // e92 (b): as métricas escolhidas para a empresa (sem linha, ou falha de leitura = todas: nada some sozinho).
  useEffect(() => {
    const deQuem = empresa;
    let vivo = true;
    void lerMetricasEscolhidas().then((r) => {
      if (!vivo) return;
      setMetricas((g) => guardarDaEmpresa(g, { empresa: deQuem, valor: 'error' in r ? null : r.metricas }, ativa.current));
    });
    return () => {
      vivo = false;
    };
  }, [empresa, leituraDasMetricas]);

  const cfg = lerDaEmpresa<CargaDaConfig>(config, empresa, { st: 'carregando' });
  const contas = cfg.st === 'pronto' ? cfg.contas : [];
  const conta = contaEscolhida && contas.includes(contaEscolhida) ? contaEscolhida : (contas[0] ?? null);
  const vista = useRef('');

  useEffect(() => {
    if (!conta) return;
    const deQuem = empresa;
    let vivo = true;
    const chave = `${deQuem}|${conta}|${tentativa}`;
    // Outra conta (ou "Tentar de novo") mostra o carregando; "Recarregar" deixa a tela.
    if (vista.current !== chave) {
      vista.current = chave;
      setDados({ empresa: deQuem, valor: { conta, campanhas: { st: 'carregando' }, anuncios: { st: 'carregando' }, janelas: { st: 'carregando' } } });
    }
    void Promise.all([lerCampanhas(conta), lerAnuncios(conta), lerJanelas(conta)]).then(([c, a, j]) => {
      if (!vivo) return;
      const valor: DadosDaConta = {
        conta,
        campanhas: 'error' in c ? { st: 'erro' } : { st: 'pronto', valor: c.campanhas },
        anuncios: 'error' in a ? { st: 'erro' } : { st: 'pronto', valor: a.anuncios },
        janelas: 'error' in j ? { st: 'erro' } : { st: 'pronto', valor: j.janelas },
      };
      setDados((g) => guardarDaEmpresa(g, { empresa: deQuem, valor }, ativa.current));
    });
    return () => {
      vivo = false;
    };
  }, [empresa, conta, tentativa, recarga]);

  const lidos = lerDaEmpresa<DadosDaConta | null>(dados, empresa, null);
  const tentarDeNovo = useCallback(() => setTentativa((t) => t + 1), []);
  const recarregar = useCallback(() => setRecarga((n) => n + 1), []);

  return {
    empresa,
    metricas: lerDaEmpresa<string[] | null>(metricas, empresa, null),
    relerMetricas: () => setLeituraDasMetricas((n) => n + 1),
    config: cfg,
    conta,
    dados: lidos && lidos.conta === conta ? lidos : null,
    tentarDeNovo,
    recarregar,
    /** Da empresa de quem pediu: resposta de outra empresa é ignorada (null). Deu certo, relê. */
    sincronizar: async () => {
      const deQuem = ativa.current;
      const r = await sincronizarMeta(contas.length > 1 ? conta : null);
      if (deQuem !== ativa.current) return null;
      if (r.ok) setRecarga((n) => n + 1);
      return r;
    },
  };
}
