// Insights com IA · o que a tela faz com a linha de `ai_insights` e com a resposta da Edge
// `insights-generate` (contrato: docs/05-BACKEND.md e docs/provas/INSIGHTS-IA.md).
// Módulo sem import de propósito: o teste roda no Deno, fora do Vite.
// F121 (14/11): aqui fica só o LEITOR (o api.ts o usa); rótulos, mensagens e datas da tela estão em
// lib/relatoriosNaTela.ts, só da rota de Relatórios.

export const DIAS_INSIGHTS = [7, 30, 90] as const;
export type DiasInsights = (typeof DIAS_INSIGHTS)[number];

export type PerguntaInsight = 'perdas' | 'perguntas' | 'objecoes' | 'produtos' | 'ia' | 'vendedores' | 'canais';
export type ConfiancaInsight = 'alta' | 'media' | 'baixa';
export type StatusInsights = 'pendente' | 'ok' | 'sem_dados' | 'erro';

export type InsightCard = {
  pergunta: PerguntaInsight;
  titulo: string;
  achado: string;
  acao: string;
  confianca: ConfiancaInsight;
  conversas: string[];
  base: number;
  /** #36 (PORT-A2, e83): posição no array bruto `ai_insights.insights` — o relatório
   *  compartilhável escolhe recomendações por ela (sem id próprio por card). */
  posicao?: number;
};

export type RelatorioInsights = {
  id: string;
  de: string; // 'YYYY-MM-DD' (dias no fuso da empresa)
  ate: string;
  gatilho: 'semanal' | 'manual';
  status: StatusInsights;
  geradoEm: string; // ISO (finished_at, senão created_at)
  amostra: number;
  cards: InsightCard[];
};

const PERGUNTAS: PerguntaInsight[] = ['perdas', 'perguntas', 'objecoes', 'produtos', 'ia', 'vendedores', 'canais'];
const CONFIANCAS: ConfiancaInsight[] = ['alta', 'media', 'baixa'];
const STATUS: StatusInsights[] = ['pendente', 'ok', 'sem_dados', 'erro'];
const texto = (v: unknown) => (typeof v === 'string' ? v : '');

/** Card da tabela → card da tela. Fora do contrato = descartado (a tela não inventa campo). */
export function paraCard(v: unknown): InsightCard | null {
  const c = v as Record<string, unknown> | null;
  if (!c || typeof c !== 'object') return null;
  if (!PERGUNTAS.includes(c.pergunta as PerguntaInsight) || !CONFIANCAS.includes(c.confianca as ConfiancaInsight)) return null;
  if (!texto(c.titulo) || !texto(c.achado)) return null;
  const conversas = Array.isArray(c.conversas) ? c.conversas.filter((x): x is string => typeof x === 'string') : [];
  const base = typeof c.base === 'number' && Number.isFinite(c.base) ? c.base : conversas.length;
  return {
    pergunta: c.pergunta as PerguntaInsight, titulo: texto(c.titulo), achado: texto(c.achado), acao: texto(c.acao),
    confianca: c.confianca as ConfiancaInsight, conversas, base,
  };
}

/** Linha de `ai_insights` → relatório. Linha sem id/período/status conhecido = null. */
export function paraRelatorio(r: Record<string, unknown>): RelatorioInsights | null {
  const status = r.status as StatusInsights;
  if (typeof r.id !== 'string' || !texto(r.period_from) || !texto(r.period_to) || !STATUS.includes(status)) return null;
  const cards = Array.isArray(r.insights)
    ? r.insights.map((v, i): InsightCard | null => { const c = paraCard(v); return c ? { ...c, posicao: i } : null; }).filter((c): c is InsightCard => c !== null)
    : [];
  return {
    id: r.id,
    de: texto(r.period_from),
    ate: texto(r.period_to),
    gatilho: r.trigger === 'semanal' ? 'semanal' : 'manual',
    status,
    geradoEm: texto(r.finished_at) || texto(r.created_at),
    amostra: typeof r.amostra === 'number' ? r.amostra : 0,
    cards: status === 'ok' ? cards : [],
  };
}
