// Relatórios · a parte de TELA de lib/relatorio.ts e lib/insights.ts (F121, 14/11): atalhos de
// período, formatos, a janela do Meta, rótulos e mensagens de "O que a IA viu" e datas. Fica num
// arquivo só da rota de Relatórios: no mesmo arquivo do leitor (que o api.ts importa) o Rollup a
// punha no pedaço do api.ts, que toda rota baixa (+1,27 kB em todas). Só imports de tipo: o teste
// roda no Deno.
import type { JanelaMeta } from './relatorio.ts';
import type { ConfiancaInsight, PerguntaInsight, RelatorioInsights } from './insights.ts';

export type Atalho = 'hoje' | 'semana' | 'mes' | 'periodo';
export const ATALHOS: { valor: Atalho; rotulo: string }[] = [
  { valor: 'hoje', rotulo: 'Hoje' },
  { valor: 'semana', rotulo: 'Semana' },
  { valor: 'mes', rotulo: 'Mês' },
  { valor: 'periodo', rotulo: 'Período' },
];

const ROTULO_JANELA: Record<string, string> = {
  today: 'hoje', last_7d: 'últimos 7 dias', last_14d: 'últimos 14 dias', last_30d: 'últimos 30 dias',
  last_90d: 'últimos 90 dias', maximum: 'todo o período',
};
const ddmm = (d: string | null) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : null);
/** "Meta: últimos 7 dias (04/11–10/11)": o tráfego pode cobrir outra janela que o resto (o Meta não aceita data livre). */
/** F148 · Tráfego: as campanhas por leads no período (empate: a de mais investido); a tela mostra
 *  as `TOPO_DAS_CAMPANHAS` primeiras até "Ver todas" (o padrão do "Ver mais" do Mais vendidos). */
export const TOPO_DAS_CAMPANHAS = 5;
export const campanhasPorLeads = <T extends { leads: number | null; investimento: number | null }>(lista: T[]): T[] =>
  [...lista].sort((a, b) => (b.leads ?? 0) - (a.leads ?? 0) || (b.investimento ?? 0) - (a.investimento ?? 0));

export function textoDaJanela(j: JanelaMeta | null): string | null {
  if (!j || !j.preset) return null;
  const nome = ROTULO_JANELA[j.preset] ?? j.preset;
  const de = ddmm(j.de);
  const ate = ddmm(j.ate);
  return `Meta: ${nome}${de && ate ? ` (${de}–${ate})` : ''}`;
}

const DIA = /^\d{4}-\d{2}-\d{2}$/;
function somar(dia: string, n: number) {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/**
 * Período do atalho, em dias do fuso da empresa (`hoje` = `diaNoFuso(tz)` do api.ts), pontas inclusivas:
 * Hoje = hoje; Semana = de segunda até hoje; Mês = do dia 1 até hoje; Período = as duas datas
 * (de ≤ até, nenhuma no futuro; inválido = null).
 */
export function periodoDoAtalho(atalho: Atalho, hoje: string, livre: { de: string; ate: string } | null = null):
  { de: string; ate: string } | null {
  if (atalho === 'hoje') return { de: hoje, ate: hoje };
  if (atalho === 'semana') {
    const dow = new Date(`${hoje}T12:00:00Z`).getUTCDay(); // 0 = domingo
    return { de: somar(hoje, -((dow + 6) % 7)), ate: hoje };
  }
  if (atalho === 'mes') return { de: `${hoje.slice(0, 7)}-01`, ate: hoje };
  if (!livre || !DIA.test(livre.de) || !DIA.test(livre.ate) || livre.de > livre.ate || livre.ate > hoje) return null;
  return livre;
}

// ---- formatos (pt-BR; nulo = "—") ------------------------------------------------------------
export const TRACO = '—';
export const inteiro = (n: number | null) => (n === null ? TRACO : Math.round(n).toLocaleString('pt-BR'));
export const moeda = (n: number | null) =>
  n === null ? TRACO : n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: n >= 1000 ? 0 : 2 });
export const pct = (n: number | null) => (n === null ? TRACO : `${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);
/** Horas → "5 h", "2 d 4 h", "40 min". */
export function duracao(h: number | null): string {
  if (h === null) return TRACO;
  if (h < 1) return `${Math.round(h * 60)} min`;
  if (h < 24) return `${Math.round(h)} h`;
  const d = Math.floor(h / 24);
  const r = Math.round(h - d * 24);
  return r === 0 ? `${d} d` : `${d} d ${r} h`;
}
export const minutos = (m: number | null) => (m === null ? TRACO : m < 60 ? `${Math.round(m)} min` : duracao(m / 60));

// ---- O que a IA viu ----------------------------------------------------------------------------
export const ROTULO_PERGUNTA: Record<PerguntaInsight, string> = {
  perdas: 'Por que você está perdendo vendas',
  perguntas: 'O que os clientes mais perguntam',
  objecoes: 'Objeções mais comuns',
  produtos: 'Produtos procurados sem preço ou estoque',
  ia: 'Como a IA está se saindo',
  vendedores: 'Quem converte mais',
  canais: 'De onde vêm os melhores clientes',
};
export const ROTULO_CONFIANCA: Record<ConfiancaInsight, string> = { alta: 'Confiança alta', media: 'Confiança média', baixa: 'Confiança baixa' };

export const MSG_SEM_DADOS = 'Poucas conversas no período para uma análise (mínimo 10)';

/** Mensagem da tela para a falha do "Gerar agora": frase fixa pelo código (CX1511). O `message` da
 *  `insights-generate` não é lido: o contrato (docs/05-BACKEND.md) não o define como texto para a
 *  pessoa, e há texto técnico nele ("Corpo precisa ser um objeto JSON.", "Erro ao gerar insights."). */
export function mensagemDoGerar(codigo: string | null): string {
  switch (codigo) {
    case 'forbidden': return 'Só o dono ou um admin da conta gera insights.';
    case 'limite_diario': return 'Você já gerou insights nas últimas 24 horas. Tente amanhã.';
    case 'teto_custo': return 'O limite de insights deste mês foi atingido.';
    case 'invalid_input': return 'Escolha 7, 30 ou 90 dias.';
    case 'demorou': return 'A IA demorou demais. Tente de novo mais tarde.';
    case 'ia_falhou': return 'A IA não respondeu. Tente de novo mais tarde.';
    case 'timeout': return 'A geração está demorando. O relatório aparece aqui quando ficar pronto.';
    default: return 'Não foi possível gerar os insights agora. Tente de novo mais tarde.';
  }
}

/** O que a área do relatório diz quando não há card para mostrar. */
export function avisoDoRelatorio(r: RelatorioInsights): string | null {
  if (r.status === 'sem_dados') return MSG_SEM_DADOS;
  if (r.status === 'pendente') return 'Gerando a análise… ela aparece aqui quando ficar pronta.';
  if (r.status === 'erro') return 'Não foi possível gerar este relatório. Use "Gerar agora" para tentar de novo.';
  if (r.cards.length === 0) return 'A análise não encontrou nenhum padrão sustentado por pelo menos 10 conversas.';
  return null;
}

/** 'YYYY-MM-DD' → 'dd/mm/aaaa' (a data já é do fuso da empresa). */
export const dataCurta = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : d);

/** Instante ISO → 'dd/mm/aaaa às hh:mm' no fuso da EMPRESA (nunca o do navegador). */
export function momentoNoFuso(iso: string, tz: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('pt-BR', {
    timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} às ${p.hour}:${p.minute}`;
}

export const textoBase = (n: number) => `baseado em ${n} ${n === 1 ? 'conversa' : 'conversas'}`;
