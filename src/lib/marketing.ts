// Marketing (/marketing) · regras puras da tela, copiadas da origin/main: format.ts,
// windowSlice.ts, Marketing.tsx (fatia, ordenação, criativos) e MarketingView.tsx (nome da
// campanha, rosca, clique mais barato). Só imports de tipo: o teste em tests/unit importa direto.
// Número ausente NÃO é zero: a Meta não devolve linha para o que não rodou, e a tela mostra "—".
import type { MetaAd, MetaCampaign } from '../types.ts';
import type { MetaCampaignWindow, MetaWindowPreset } from '../services/api.ts';

/** windowSlice.ts:24-41 da main. */
export const JANELAS: { valor: MetaWindowPreset; rotulo: string }[] = [
  { valor: 'today', rotulo: 'Hoje' },
  { valor: 'last_7d', rotulo: '7 dias' },
  { valor: 'last_14d', rotulo: '14 dias' },
  { valor: 'last_30d', rotulo: '30 dias' },
  { valor: 'last_90d', rotulo: '90 dias' },
  { valor: 'maximum', rotulo: 'Todo o período' },
];
export const JANELA_PADRAO: MetaWindowPreset = 'last_30d';
/** Campanhas visíveis no resumo (Marketing.tsx:87) e criativos em destaque (:136). */
export const CAMPANHAS_NO_RESUMO = 5;
export const CRIATIVOS_EM_DESTAQUE = 6;
export const CRIATIVOS_POR_PAGINA = 24;

/** As campanhas de uma janela na forma de `MetaCampaign` (windowSlice.ts:45-68). */
export function campanhasDaJanela(janela: MetaCampaignWindow | undefined): MetaCampaign[] {
  if (!janela) return [];
  return janela.campaigns.map((c) => ({
    id: c.campaignId,
    campaignId: c.campaignId,
    name: c.name,
    objective: c.objective,
    status: c.status,
    effectiveStatus: c.effectiveStatus,
    dailyBudget: null,
    spend: c.spend,
    impressions: c.impressions,
    clicks: c.clicks,
    leads: c.leads,
    conversasIniciadas: c.conversasIniciadas,
    reach: c.reach,
    frequency: c.frequency,
    ctr: c.ctr,
    cpc: c.cpc,
    cpl: c.cpl,
    insightsDateStart: c.dateStart,
    insightsDateStop: c.dateStop,
    syncedAt: janela.syncedAt,
  }));
}

/** Rodou no período (format.ts:159-160) e está em veiculação: ACTIVE e com insight (:167-168). */
export const temInsight = (c: MetaCampaign): boolean => c.spend !== null || c.impressions !== null || c.clicks !== null;
export const emVeiculacao = (c: MetaCampaign): boolean => (c.effectiveStatus ?? c.status) === 'ACTIVE' && temInsight(c);

export type Ordem = 'spend' | 'clicks' | 'ctr' | 'cpc';
/** MarketingView.tsx:133-138 da main; CPC é o menor primeiro, os outros o maior. */
export const ORDENS: { valor: Ordem; rotulo: string }[] = [
  { valor: 'spend', rotulo: 'Maior gasto' },
  { valor: 'clicks', rotulo: 'Mais cliques' },
  { valor: 'ctr', rotulo: 'Maior CTR' },
  { valor: 'cpc', rotulo: 'Menor CPC' },
];

/** A fatia única da tela (Marketing.tsx:400-450): por padrão só as em veiculação; "mostrar
 *  pausadas e sem dado" alarga tudo; a busca pelo nome; nulo sempre por último. */
export function campanhasVisiveis(lista: MetaCampaign[], o: { todas: boolean; busca: string; ordem: Ordem }): MetaCampaign[] {
  const termo = o.busca.trim().toLowerCase();
  const filtradas = lista.filter((c) => (o.todas || emVeiculacao(c)) && (!termo || (c.name ?? '').toLowerCase().includes(termo)));
  const valor = (c: MetaCampaign) => c[o.ordem];
  return [...filtradas].sort((a, b) => {
    const av = valor(a);
    const bv = valor(b);
    if (av === null && bv === null) return 0;
    if (av === null) return 1;
    if (bv === null) return -1;
    return o.ordem === 'cpc' ? av - bv : bv - av;
  });
}

const somaOuNulo = (v: (number | null)[]) => {
  const ha = v.filter((x): x is number => x !== null && x !== undefined);
  return ha.length > 0 ? ha.reduce((a, b) => a + b, 0) : null;
};
export interface Totais {
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  ctr: number | null;
  cpc: number | null;
  cpm: number | null;
}
/** Totais PONDERADOS (razão das somas, nunca média de médias) — format.ts:238-262. */
export function totais(lista: MetaCampaign[]): Totais {
  const spend = somaOuNulo(lista.map((c) => c.spend));
  const impressions = somaOuNulo(lista.map((c) => c.impressions));
  const clicks = somaOuNulo(lista.map((c) => c.clicks));
  return {
    spend,
    impressions,
    clicks,
    ctr: impressions && impressions > 0 && clicks !== null ? (clicks / impressions) * 100 : null,
    cpc: clicks && clicks > 0 && spend !== null ? spend / clicks : null,
    cpm: spend !== null && impressions !== null && impressions > 0 ? (spend / impressions) * 1000 : null,
  };
}

const TEMPERATURAS = ['QUENTE', 'FRIO', 'QUENTE/FRIO', 'MORNO'];
const OBJETIVOS = ['CONVERSÃO', 'TRÁFEGO', 'ENGAJAMENTO', 'ADD TO CART', 'LEADS', 'ALCANCE', 'VENDAS'];
const titulo = (s: string) => s.toLowerCase().replace(/(^|\s)\p{L}/gu, (m) => m.toUpperCase());
/** "[CP42] [CONVERSÃO] [FRIO] [CATÁLOGOS] [01/11/26]" → código, nome e o resto. Só para
 *  exibir, nunca gravar (MarketingView.tsx:118-130 da main). */
export function nomeDaCampanha(bruto: string): { codigo: string | null; nome: string; meta: string[]; temperatura: string | null } {
  const partes = [...bruto.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1].trim());
  if (partes.length < 2) return { codigo: null, nome: bruto, meta: [], temperatura: null };
  const codigo = /^[A-Z]{1,4}\d+$/.test(partes[0]) ? partes.shift()! : null;
  if (partes.length && /\d{2}\/\d{2}\/\d{2,4}/.test(partes[partes.length - 1])) partes.pop();
  const temperatura = partes.find((p) => TEMPERATURAS.includes(p.toUpperCase())) ?? null;
  const objetivo = partes.find((p) => OBJETIVOS.includes(p.toUpperCase()));
  const resto = partes.filter((p) => p !== temperatura && p !== objetivo);
  const nome = resto.length ? titulo(resto[resto.length - 1]) : bruto;
  const meta = [objetivo ? titulo(objetivo) : null, ...resto.slice(0, -1)].filter(Boolean) as string[];
  return { codigo, nome, meta, temperatura };
}
export const rotuloDaCampanha = (bruto: string | null): string => {
  const p = nomeDaCampanha(bruto ?? 'Campanha sem nome');
  return `${p.codigo ? `${p.codigo} · ` : ''}${p.nome}`;
};

/** "Onde o dinheiro foi": as 5 primeiras da fatia e "Outras N" (MarketingView.tsx:338-343). */
export function fatiasDoDinheiro(lista: MetaCampaign[]): { rotulo: string; valor: number }[] {
  const topo = lista.slice(0, CAMPANHAS_NO_RESUMO).map((c) => ({ rotulo: rotuloDaCampanha(c.name), valor: c.spend ?? 0 }));
  const resto = lista.slice(CAMPANHAS_NO_RESUMO);
  const valorDoResto = resto.reduce((a, c) => a + (c.spend ?? 0), 0);
  return valorDoResto > 0 ? [...topo, { rotulo: `Outras ${resto.length}`, valor: valorDoResto }] : topo;
}

/** A campanha com o clique mais barato (com cliques), para o destaque (MarketingView.tsx:332-336). */
export const cliqueMaisBarato = (lista: MetaCampaign[]): MetaCampaign | null =>
  lista.filter((c) => c.cpc !== null && (c.clicks ?? 0) > 0).sort((a, b) => (a.cpc ?? 0) - (b.cpc ?? 0))[0] ?? null;

export interface CartaoDeCriativo {
  anuncio: MetaAd;
  campanha: MetaCampaign;
  /** Anúncios com o mesmo criativo (mesma imagem) juntados num cartão só. */
  copias: number;
}
/** Mesma imagem → um cartão (Marketing.tsx:166-171). */
const chaveDoCriativo = (ad: MetaAd): string => {
  const arquivo = ad.thumbnailUrl?.split('?')[0].split('/').pop();
  if (arquivo) return `img:${arquivo}`;
  if (ad.creativeId) return `creative:${ad.creativeId}`;
  return `ad:${ad.id}`;
};
/** "Criativos no ar" (Marketing.tsx:474-551): os anúncios das campanhas da fatia (ativos, se
 *  só as em veiculação), na ordem da fatia, com imagem primeiro; em destaque, um por criativo,
 *  pelo gasto da campanha. Sem a fatia inteira, só os 6 do destaque. */
export function criativos(anuncios: MetaAd[], campanhas: MetaCampaign[], todas: boolean): { destaque: CartaoDeCriativo[]; todos: CartaoDeCriativo[] } {
  const porId = new Map(campanhas.map((c) => [c.campaignId, c]));
  const ordem = new Map(campanhas.map((c, i) => [c.campaignId, i]));
  const cartoes: CartaoDeCriativo[] = [];
  for (const ad of anuncios) {
    const campanha = ad.campaignId ? porId.get(ad.campaignId) : undefined;
    if (!campanha) continue;
    if (!todas && (ad.effectiveStatus ?? ad.status) !== 'ACTIVE') continue;
    cartoes.push({ anuncio: ad, campanha, copias: 1 });
  }
  cartoes.sort((a, b) => {
    const d = (ordem.get(a.campanha.campaignId) ?? 0) - (ordem.get(b.campanha.campaignId) ?? 0);
    if (d) return d;
    const ai = a.anuncio.thumbnailUrl !== null;
    const bi = b.anuncio.thumbnailUrl !== null;
    if (ai !== bi) return ai ? -1 : 1;
    return (a.anuncio.name ?? '').localeCompare(b.anuncio.name ?? '', 'pt-BR');
  });
  const porCriativo = new Map<string, CartaoDeCriativo>();
  for (const c of cartoes) {
    const k = chaveDoCriativo(c.anuncio);
    const visto = porCriativo.get(k);
    if (!visto) porCriativo.set(k, { ...c });
    else {
      visto.copias += 1;
      const melhor =
        (visto.anuncio.thumbnailUrl !== null) !== (c.anuncio.thumbnailUrl !== null)
          ? visto.anuncio.thumbnailUrl !== null
            ? visto
            : c
          : (visto.campanha.spend ?? -1) >= (c.campanha.spend ?? -1)
            ? visto
            : c;
      visto.anuncio = melhor.anuncio;
      visto.campanha = melhor.campanha;
    }
  }
  const destaque = [...porCriativo.values()]
    .sort((a, b) => (b.campanha.spend ?? -1) - (a.campanha.spend ?? -1) || (a.anuncio.name ?? '').localeCompare(b.anuncio.name ?? '', 'pt-BR'))
    .slice(0, CRIATIVOS_EM_DESTAQUE);
  return { destaque, todos: cartoes };
}

/** "dd/mm–dd/mm" da janela (format.ts:20-23), recortando a string (sem `new Date`, sem fuso). */
export const periodo = (de: string | null, ate: string | null): string => (de && ate ? `${de.slice(8, 10)}/${de.slice(5, 7)}–${ate.slice(8, 10)}/${ate.slice(5, 7)}` : '—');

/** Rótulo da conta: "act_123…4567" (v15). */
export const rotuloDaConta = (conta: string): string => {
  const id = conta.startsWith('act_') ? conta : `act_${conta}`;
  return id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
};

// e92 (b): quais métricas a tela mostra. Preferência de exibição por empresa (`marketing_metricas`,
// migration 20261125140000; docs/05-BACKEND.md). Sem linha = todas. As chaves são as da lista
// fechada do banco (`metricas_marketing_validas()`), as mesmas nove, na mesma ordem. Leva 1 (02/12):
// conversas iniciadas, alcance e frequência são POR CAMPANHA (colunas da tabela), sem cartão de total.
export const METRICAS_DA_TELA = [
  { chave: 'investido', rotulo: 'Investido' },
  { chave: 'exibicoes', rotulo: 'Exibições' },
  { chave: 'cliques', rotulo: 'Cliques' },
  { chave: 'ctr', rotulo: 'CTR' },
  { chave: 'cpc', rotulo: 'CPC' },
  { chave: 'cpm', rotulo: 'CPM' },
  { chave: 'conversas_iniciadas', rotulo: 'Conversas' },
  { chave: 'alcance', rotulo: 'Alcance' },
  { chave: 'frequencia', rotulo: 'Frequência' },
] as const;
export type ChaveDeMetrica = (typeof METRICAS_DA_TELA)[number]['chave'];

/** As métricas a mostrar: sem escolha (null), ou escolha sem nenhuma que a tela conheça, = todas. */
export function metricasVisiveis(escolhidas: readonly string[] | null): ReadonlySet<ChaveDeMetrica> {
  const todas = METRICAS_DA_TELA.map((m) => m.chave);
  const dentro = todas.filter((c) => escolhidas?.includes(c));
  return new Set(dentro.length > 0 ? dentro : todas);
}
