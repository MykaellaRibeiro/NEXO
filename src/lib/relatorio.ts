// Relatórios (aba única com os insights, pedido da Pessoa A, 11/11) · o que a tela faz com a
// resposta da `relatorio_periodo` (sessão M, migration 20261112000000; contrato em
// docs/provas/RELATORIO-PERIODO.md e no 05-BACKEND). Leitura tolerante num lugar só: campo que
// falta vira null e a tela mostra "—", nunca um número inventado. A etapa mais demorada
// (`funil.maior_tempo`) e os totais do tráfego (`trafego.total`) vêm do SERVIDOR: a tela não
// recalcula (fonte única). Módulo sem import: o teste roda no Deno.
// F121 (14/11): aqui fica só o LEITOR (o api.ts o usa, e ele vai no pedaço que toda rota baixa);
// atalhos, formatos e textos da tela estão em lib/relatoriosNaTela.ts, só da rota de Relatórios.

export type Resumo = {
  leads: number | null; vendas: number | null; receita: number | null; perdas: number | null;
  conversao: number | null; ticketMedio: number | null; tempoMedioFunilHoras: number | null;
};
export type EtapaFunil = { etapa: string; negociosAgora: number | null; entraram: number | null; horasMedia: number | null };
export type Campanha = { campanha: string; investimento: number | null; leads: number | null; custoPorLead: number | null };
export type Canal = { canal: string; leads: number | null; vendas: number | null; conversao: number | null };
export type Vendedor = {
  nome: string; conversas: number | null; vendas: number | null; receita: number | null; conversao: number | null; primeiraRespostaMin: number | null;
};
/** Janela do Meta que a RPC usou (o Meta não aceita data livre: a menor janela que cobre o período). */
export type JanelaMeta = { preset: string; de: string | null; ate: string | null };
export type RelatorioPeriodo = {
  resumo: Resumo;
  funil: { etapas: EtapaFunil[]; maiorTempo: { etapa: string; horas: number | null } | null };
  trafego: {
    janela: JanelaMeta | null;
    total: { investimento: number | null; leads: number | null; custoPorLead: number | null };
    campanhas: Campanha[];
    canais: Canal[];
  };
  vendedores: Vendedor[];
};

// #22 (e73): exportados para `relatorioAnuncios.ts` reusar (mesma leitura tolerante, fonte única).
export const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
export const txt = (v: unknown, padrao: string) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : padrao);
export const lista = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];

/** jsonb da `relatorio_periodo` → relatório da tela. Não é objeto = null (a tela mostra o erro). */
export function paraRelatorioPeriodo(v: unknown): RelatorioPeriodo | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const obj = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {});
  const r = obj(o.resumo);
  const f = obj(o.funil);
  const t = obj(o.trafego);
  const tot = obj(t.total);
  const jan = t.janela && typeof t.janela === 'object' ? t.janela as Record<string, unknown> : null;
  const maior = f.maior_tempo && typeof f.maior_tempo === 'object' ? f.maior_tempo as Record<string, unknown> : null;
  return {
    resumo: {
      leads: num(r.leads), vendas: num(r.vendas), receita: num(r.receita), perdas: num(r.perdas),
      conversao: num(r.conversao), ticketMedio: num(r.ticket_medio), tempoMedioFunilHoras: num(r.tempo_medio_funil_horas),
    },
    funil: {
      etapas: lista(f.etapas).map((e) => ({
        etapa: txt(e.etapa, 'Sem nome'), negociosAgora: num(e.negocios_agora), entraram: num(e.entraram), horasMedia: num(e.horas_media),
      })),
      maiorTempo: maior ? { etapa: txt(maior.etapa, 'Sem nome'), horas: num(maior.horas) } : null,
    },
    trafego: {
      janela: jan ? { preset: txt(jan.preset, ''), de: typeof jan.date_start === 'string' ? jan.date_start : null, ate: typeof jan.date_stop === 'string' ? jan.date_stop : null } : null,
      total: { investimento: num(tot.investimento), leads: num(tot.leads), custoPorLead: num(tot.custo_por_lead) },
      campanhas: lista(t.campanhas).map((c) => ({
        campanha: txt(c.campanha, 'Sem nome'), investimento: num(c.investimento), leads: num(c.leads), custoPorLead: num(c.custo_por_lead),
      })),
      canais: lista(t.canais).map((c) => ({ canal: txt(c.canal, 'Sem canal'), leads: num(c.leads), vendas: num(c.vendas), conversao: num(c.conversao) })),
    },
    vendedores: lista(o.vendedores).map((s) => ({
      nome: txt(s.nome, 'Sem nome'), conversas: num(s.conversas), vendas: num(s.vendas), receita: num(s.receita),
      conversao: num(s.conversao), primeiraRespostaMin: num(s.primeira_resposta_min),
    })),
  };
}
