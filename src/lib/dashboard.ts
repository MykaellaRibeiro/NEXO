// docs/03-FLUXO.md §5 (D26.1): regras puras do Dashboard. Arquivo sem alias `@/`: o
// teste em tests/unit importa direto. Os dias chegam prontos no fuso da empresa
// ('AAAA-MM-DD'); aqui só se anda na folhinha.

// ---------------------------------------------------------------- período

export type Periodo = 'hoje' | '7' | '30' | 'mes' | 'tudo' | { de: string; ate: string };
export interface Janela {
  de: string;
  ate: string;
}

const doisDigitos = (n: number) => String(n).padStart(2, '0');

/** Soma dias a 'AAAA-MM-DD' (calendário, sem fuso). O `somaDias` do api.ts é o mesmo,
 *  mas importá-lo traria o cliente do Supabase para o teste puro. */
export const outroDia = (dia: string, n: number): string => {
  const [a, m, d] = dia.split('-').map(Number);
  const t = new Date(Date.UTC(a, m - 1, d) + n * 86400000);
  return `${t.getUTCFullYear()}-${doisDigitos(t.getUTCMonth() + 1)}-${doisDigitos(t.getUTCDate())}`;
};

/** Dias de `de` a `ate`, as duas pontas inclusive. */
export const diasEntre = (de: string, ate: string): number => {
  const [a1, m1, d1] = de.split('-').map(Number);
  const [a2, m2, d2] = ate.split('-').map(Number);
  return Math.round((Date.UTC(a2, m2 - 1, d2) - Date.UTC(a1, m1 - 1, d1)) / 86400000) + 1;
};

/** A janela do período, terminando hoje. `null` = Tudo (sem recorte). */
export function janelaDoPeriodo(p: Periodo, hoje: string): Janela | null {
  if (p === 'tudo') return null;
  if (typeof p === 'object') return p.de <= p.ate ? p : { de: p.ate, ate: p.de };
  if (p === 'hoje') return { de: hoje, ate: hoje };
  if (p === 'mes') return { de: `${hoje.slice(0, 8)}01`, ate: hoje };
  return { de: outroDia(hoje, -(Number(p) - 1)), ate: hoje };
}

/** A janela anterior, como o antigo (src/components/Dashboard.tsx:42-43): o mesmo número
 *  de dias logo antes. Só Hoje, 7, 30 e Este mês comparam; Tudo e Personalizado, não. */
export function janelaAnterior(p: Periodo, hoje: string): Janela | null {
  if (p === 'tudo' || typeof p === 'object') return null;
  const atual = janelaDoPeriodo(p, hoje)!;
  const n = diasEntre(atual.de, atual.ate);
  return { de: outroDia(atual.de, -n), ate: outroDia(atual.de, -1) };
}

/** Dentro da janela? Sem janela (Tudo), sempre (como o `inRange` do antigo). */
export const naJanela = (dia: string | null, j: Janela | null): boolean => (j ? dia !== null && dia >= j.de && dia <= j.ate : true);

/** Variação % contra a janela anterior, como `formatVariation` do antigo
 *  (src/components/Dashboard.tsx:65-70): sem anterior, nada; anterior zerado, +100% se
 *  houve algo e nada se não. */
export function variacao(atual: number, anterior: number | null): number | null {
  if (anterior === null) return null;
  if (anterior === 0) return atual > 0 ? 100 : null;
  return Math.round(((atual - anterior) / anterior) * 100);
}

// ---------------------------------------------------------------- negócios

/** Um negócio com os dias já no fuso da empresa. `aberto` = sem ganho nem perda. */
export interface NegocioDoPainel {
  criado: string | null;
  ganho: string | null;
  perdido: string | null;
  /** Dias (com fração) de `created_at` a `won_at`; null se não foi ganho. */
  diasAteGanhar: number | null;
  valor: number;
  motivoId: string | null;
  motivo: string | null;
}

const criadoNa = (n: NegocioDoPainel, j: Janela | null) => (j ? naJanela(n.criado, j) : true);
const ganhoNa = (n: NegocioDoPainel, j: Janela | null) => n.ganho !== null && (j ? naJanela(n.ganho, j) : true);
const aberto = (n: NegocioDoPainel) => n.ganho === null && n.perdido === null;

/** Leads = negócios criados na janela (src/components/Dashboard.tsx:160). */
export const leadsNa = (ns: NegocioDoPainel[], j: Janela | null): number => ns.filter((n) => criadoNa(n, j)).length;

/** Conversão da coorte (`conversaoDaCoorte`): dos criados na janela, quantos foram
 *  ganhos (em qualquer data). O texto usa o mesmo recorte: vendas e leads da coorte. */
export function coorte(ns: NegocioDoPainel[], j: Janela | null): { leads: number; vendas: number; taxa: number } {
  const daCoorte = ns.filter((n) => criadoNa(n, j));
  const vendas = daCoorte.filter((n) => n.ganho !== null).length;
  return { leads: daCoorte.length, vendas, taxa: daCoorte.length ? (vendas / daCoorte.length) * 100 : 0 };
}

/** Em aberto: criados na janela e sem ganho nem perda (src/components/Dashboard.tsx:219). */
export const emAbertoNa = (ns: NegocioDoPainel[], j: Janela | null): number => ns.filter((n) => aberto(n) && criadoNa(n, j)).length;

/** Ganhos na janela (por `won_at`): receita, quantos, ticket e tempo médio até ganhar. */
export function ganhosNa(ns: NegocioDoPainel[], j: Janela | null): { receita: number; vendas: number; ticket: number | null; diasMedios: number | null } {
  const g = ns.filter((n) => ganhoNa(n, j));
  const receita = g.reduce((s, n) => s + n.valor, 0);
  const comTempo = g.filter((n) => n.diasAteGanhar !== null);
  return {
    receita,
    vendas: g.length,
    ticket: g.length ? receita / g.length : null,
    diasMedios: comTempo.length ? comTempo.reduce((s, n) => s + Math.max(0, n.diasAteGanhar!), 0) / comTempo.length : null,
  };
}

export const SEM_MOTIVO = 'Sem motivo informado';

/** Motivos de perda na janela (por `lost_at`), sem os de `idsFora` (o `contato_apagado`,
 *  como a D22 define), os 10 primeiros. `total` conta todos os que ficaram. */
export function motivosDePerda(ns: NegocioDoPainel[], j: Janela | null, idsFora: Set<string>): { total: number; motivos: { rotulo: string; n: number }[] } {
  const conta = new Map<string, number>();
  let total = 0;
  for (const n of ns) {
    if (n.perdido === null || (j && !naJanela(n.perdido, j))) continue;
    if (n.motivoId && idsFora.has(n.motivoId)) continue;
    total++;
    const rotulo = n.motivo?.trim() || SEM_MOTIVO;
    conta.set(rotulo, (conta.get(rotulo) ?? 0) + 1);
  }
  const motivos = [...conta.entries()]
    .map(([rotulo, n]) => ({ rotulo, n }))
    .sort((a, b) => b.n - a.n || a.rotulo.localeCompare(b.rotulo, 'pt-BR'))
    .slice(0, 10);
  return { total, motivos };
}

// ---------------------------------------------------------------- mês e meta

export interface MesAtual {
  inicio: string;
  diasNoMes: number;
  /** Número do dia de hoje (1 a 31). */
  hoje: number;
}

export function mesDe(hoje: string): MesAtual {
  const [a, m, d] = hoje.split('-').map(Number);
  return { inicio: `${hoje.slice(0, 8)}01`, diasNoMes: new Date(Date.UTC(a, m, 0)).getUTCDate(), hoje: d };
}

/** Faturado acumulado no mês, um valor por dia de 1 até hoje (ganhos por `won_at`). */
export function acumuladoPorDia(ns: NegocioDoPainel[], hoje: string): number[] {
  const mes = mesDe(hoje);
  const porDia = new Array<number>(mes.hoje).fill(0);
  for (const n of ns) {
    if (!n.ganho || n.ganho < mes.inicio || n.ganho > hoje) continue;
    porDia[Number(n.ganho.slice(8, 10)) - 1] += n.valor;
  }
  let soma = 0;
  return porDia.map((v) => (soma += v));
}

export interface Ritmo {
  faturado: number;
  mediaPorDia: number;
  /** No ritmo de hoje, quanto o mês fecha. */
  projecao: number;
  /** Dias depois de hoje até o fim do mês. */
  diasRestantes: number;
  /** Só com meta: */
  pct: number | null;
  falta: number | null;
  porDia: number | null;
}

/** Ritmo do mês. `porDia` divide o que falta pelos dias que restam; no último dia, o que
 *  falta é para hoje. Meta zero conta como batida. */
export function ritmoDoMes(faturado: number, meta: number | null, mes: MesAtual): Ritmo {
  const mediaPorDia = faturado / Math.max(1, mes.hoje);
  const diasRestantes = Math.max(0, mes.diasNoMes - mes.hoje);
  if (meta === null) return { faturado, mediaPorDia, projecao: mediaPorDia * mes.diasNoMes, diasRestantes, pct: null, falta: null, porDia: null };
  const falta = Math.max(0, meta - faturado);
  return {
    faturado,
    mediaPorDia,
    projecao: mediaPorDia * mes.diasNoMes,
    diasRestantes,
    pct: meta > 0 ? (faturado / meta) * 100 : 100,
    falta,
    porDia: falta / Math.max(1, diasRestantes),
  };
}

/** Teto do eixo do gráfico, que tem 3 faixas: o primeiro valor "redondo em terços" ≥ o
 *  maior (90 mil → 30, 60, 90; 120 mil → 40, 80, 120, como na referência). */
export function tetoDoEixo(maior: number): number {
  if (!(maior > 0)) return 3000;
  const base = 10 ** Math.floor(Math.log10(maior));
  for (const f of [1.2, 1.5, 1.8, 2.4, 3, 3.6, 4.5, 6, 7.5, 9, 12]) if (f * base >= maior) return f * base;
  return 12 * base;
}

// ---------------------------------------------------------------- funil

export interface EtapaDoPainel {
  id: string;
  nome: string;
  posicao: number;
  entrou: number;
  tipo: 'open' | 'won' | 'lost';
}

/** As bandejas: etapas abertas por `position` e Ganho por último. Perdido fica fora
 *  (aparece no rodapé do bloco). */
export function bandejasDoFunil(etapas: EtapaDoPainel[]): EtapaDoPainel[] {
  const porPosicao = (a: EtapaDoPainel, b: EtapaDoPainel) => a.posicao - b.posicao;
  return [...etapas.filter((e) => e.tipo === 'open').sort(porPosicao), ...etapas.filter((e) => e.tipo === 'won').sort(porPosicao)];
}

export const perdidosDoFunil = (etapas: EtapaDoPainel[]): number => etapas.filter((e) => e.tipo === 'lost').reduce((s, e) => s + e.entrou, 0);

/** % de cada bandeja sobre a anterior (a primeira não tem). Anterior zerada: sem %.
 *  Negócio pode pular etapa: o % mostra o valor real, mesmo acima de 100. */
export const taxasDoFunil = (bandejas: EtapaDoPainel[]): (number | null)[] =>
  bandejas.map((b, i) => (i === 0 || bandejas[i - 1].entrou <= 0 ? null : (b.entrou / bandejas[i - 1].entrou) * 100));

/** F204 · As bandejas formam um funil quando nenhuma tem mais entradas que a anterior. O
 *  `report_funnel` conta ENTRADAS na etapa, não "chegou até a etapa": negócio que pula etapa
 *  (a IA leva direto de Novos Leads a Proposta ou a Ganho) deixa a seguinte maior que a
 *  anterior, e aí % entre etapas e destaques não querem dizer nada (300%, "melhor etapa"
 *  8,3%). Sem funil, a tela mostra só as entradas por etapa (F205 pede o "chegou até"). */
export const ehFunil = (bandejas: EtapaDoPainel[]): boolean => bandejas.every((b, i) => i === 0 || b.entrou <= bandejas[i - 1].entrou);

/** F204 · O nome da etapa como a empresa digitou, com a primeira letra maiúscula (só na
 *  tela; o banco fica igual): "negociação" → "Negociação". */
export function nomeNaTela(nome: string): string {
  const t = nome.trim();
  return t ? t.charAt(0).toLocaleUpperCase('pt-BR') + t.slice(1) : t;
}

/** Maior queda: a menor taxa abaixo de 100%. Melhor etapa: a maior taxa até 100%.
 *  Etapa que subiu (> 100%) nunca é destaque. Com menos de 2 bandejas com entrada, nenhum.
 *  Se as duas caem na mesma passagem (uma só comparável), fica só a Maior queda.
 *  Empate: a primeira. Devolve o índice da bandeja de chegada. */
export function destaquesDoFunil(bandejas: EtapaDoPainel[]): { maiorQueda: number | null; melhorEtapa: number | null } {
  if (bandejas.filter((b) => b.entrou > 0).length < 2) return { maiorQueda: null, melhorEtapa: null };
  const taxas = taxasDoFunil(bandejas);
  let maiorQueda: number | null = null;
  let melhorEtapa: number | null = null;
  taxas.forEach((t, i) => {
    if (t === null) return;
    if (t < 100 && (maiorQueda === null || t < taxas[maiorQueda]!)) maiorQueda = i;
    if (t <= 100 && (melhorEtapa === null || t > taxas[melhorEtapa]!)) melhorEtapa = i;
  });
  if (melhorEtapa === maiorQueda) melhorEtapa = null;
  return { maiorQueda, melhorEtapa };
}

/** Geometria das bandejas no viewBox de 664 de largura (referência v15: 5 bandejas, 86 de
 *  passo vertical, cada uma 23 mais estreita de cada lado). De 2 a 8: o mesmo passo
 *  vertical e o mesmo afunilamento por bandeja, limitado para a última não ficar mais
 *  estreita que a última do desenho (220), onde o número ainda cabe. */
export const PASSO_VERTICAL = 86;
export const LARGURA_DA_PRIMEIRA = 404;
export const LARGURA_MINIMA = 220;
export function recuoPorBandeja(n: number): number {
  if (n <= 1) return 0;
  return Math.min(23, (LARGURA_DA_PRIMEIRA - LARGURA_MINIMA) / 2 / (n - 1));
}

// ---------------------------------------------------------------- textos

const inteiro = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const umaCasa = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const numero = (n: number): string => inteiro.format(n);
export const pct1 = (n: number): string => `${umaCasa.format(n)}%`;
/** R$ sem centavos ("R$ 86.420"), como na referência. */
export const reais = (n: number): string => `R$ ${inteiro.format(Math.round(n))}`;

/** Valor curto para o eixo e a projeção: "40 mil", "1,2 mi", "500". */
export function curto(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(n / 1_000_000)} mi`;
  if (Math.abs(n) >= 1000) return `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(n / 1000)} mil`;
  return inteiro.format(n);
}

export function tempoDeFechamento(dias: number | null): string {
  if (dias === null) return '—';
  if (dias < 1) return 'menos de 1 dia';
  const n = Math.round(dias);
  return n === 1 ? '1 dia' : `${n} dias`;
}

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export const nomeDoMes = (dia: string): string => MESES[Number(dia.slice(5, 7)) - 1];
const MESES_CURTOS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
export const diaCurto = (dia: string): string => `${Number(dia.slice(8, 10))} ${MESES_CURTOS[Number(dia.slice(5, 7)) - 1]}`;
const ddmm = (dia: string) => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`;

/** Subtítulo da tela, pelo período. Antes do fuso chegar (`hoje` nulo), "Este mês" no
 *  lugar do nome do mês: o mesmo tamanho, sem pulo de layout. */
export function subtituloDoPeriodo(p: Periodo, hoje: string | null): string {
  const fim = 'Como as vendas estão andando.';
  if (p === 'hoje') return `Hoje. ${fim}`;
  if (p === '7') return `Últimos 7 dias. ${fim}`;
  if (p === '30') return `Últimos 30 dias. ${fim}`;
  if (p === 'tudo') return `Todo o período. ${fim}`;
  if (p === 'mes') {
    if (!hoje) return `Este mês, até hoje. ${fim}`;
    const m = nomeDoMes(hoje);
    return `${m[0].toUpperCase()}${m.slice(1)}, até hoje. ${fim}`;
  }
  const j = janelaDoPeriodo(p, hoje ?? p.ate)!;
  return `De ${ddmm(j.de)} a ${ddmm(j.ate)}. ${fim}`;
}

/** Frases dos destaques do funil (docs/03-FLUXO.md §5). */
export const fraseDaQueda = (taxa: number, de: string, para: string): string => `${pct1(100 - taxa)} não passou de ${de} para ${para}`;
export const fraseDaMelhor = (taxa: number, de: string, para: string): string => `${pct1(taxa)} de ${de} chegou a ${para}`;

/** Quebra um texto em linhas de até `max` caracteres, por palavra (o SVG não quebra). */
export function quebrarLinhas(texto: string, max: number): string[] {
  const linhas: string[] = [];
  let atual = '';
  for (const p of texto.split(' ')) {
    if (atual && (atual + ' ' + p).length > max) {
      linhas.push(atual);
      atual = p;
    } else atual = atual ? `${atual} ${p}` : p;
  }
  if (atual) linhas.push(atual);
  return linhas;
}

/** "Mais vendidos" (D26.2): os 5 primeiros, ou todos com "Ver mais" (até 20 lidos), como
 *  `visiveisDosMaisVendidos` do MaisVendidosCard.tsx:23-28 da origin/main. */
export const TOPO_DOS_MAIS_VENDIDOS = 5;
export const visiveisDosMaisVendidos = <T,>(lista: T[], verMais: boolean): T[] => (verMais ? lista : lista.slice(0, TOPO_DOS_MAIS_VENDIDOS));
