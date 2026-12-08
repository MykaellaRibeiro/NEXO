// #22 (e73) · Relatórios, "Resultado por campanha e anúncio": o que a tela faz com a resposta da
// `relatorio_anuncios` (migration 20261119170000; contrato no 05-BACKEND). Leitura tolerante num
// lugar só: campo que falta vira null e a tela mostra "—", nunca 0 nem NaN. Custo por lead,
// retorno e totais vêm do SERVIDOR: a tela não recalcula (fonte única). Igual a
// src/lib/relatorioAnuncios.ts da origin/main, com `num`/`txt`/`lista` de `./relatorio` (aqui
// exportados pra isso) e `TRACO` de `./relatoriosNaTela` (aqui é onde moram os formatos de tela).
import { lista, num, type JanelaMeta } from './relatorio';
import { TRACO } from './relatoriosNaTela';

export type Numeros = { leads: number | null; humano: number | null; ganhos: number | null; valorGanho: number | null };
export type AnuncioDoRelatorio = Numeros & { adId: string; nome: string; temNome: boolean };
export type CampanhaDoRelatorio = Numeros & {
  chave: string; campanha: string; gasto: number | null; custoPorLead: number | null; retorno: number | null;
  leadsSemNome: number; anuncios: AnuncioDoRelatorio[];
};
export type RelatorioAnuncios = {
  janela: JanelaMeta | null;
  campanhas: CampanhaDoRelatorio[];
  semAnuncio: Numeros | null;
  total: (Numeros & { leadsDeAnuncio: number | null; gasto: number | null }) | null;
};

const obj = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : null);
const txt = (v: unknown, padrao: string) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : padrao);
const numeros = (o: Record<string, unknown>): Numeros => ({
  leads: num(o.leads), humano: num(o.passados_para_humano), ganhos: num(o.ganhos), valorGanho: num(o.valor_ganho),
});

/** jsonb da RPC → relatório da tela. Não é objeto = null (erro). Os 4 blocos nulos (atendente) =
 *  'sem_acesso': a seção não aparece. */
export function paraRelatorioAnuncios(v: unknown): RelatorioAnuncios | 'sem_acesso' | null {
  const o = obj(v);
  if (!o) return null;
  if (o.campanhas == null && o.total == null && o.sem_anuncio == null && o.janela == null) return 'sem_acesso';
  const jan = obj(o.janela);
  const semAnuncio = obj(o.sem_anuncio);
  const total = obj(o.total);
  return {
    janela: jan ? { preset: txt(jan.preset, ''), de: typeof jan.date_start === 'string' ? jan.date_start : null, ate: typeof jan.date_stop === 'string' ? jan.date_stop : null } : null,
    campanhas: lista(o.campanhas).map((c, i) => ({
      ...numeros(c),
      chave: `${typeof c.campanha_id === 'string' ? c.campanha_id : ''}|${txt(c.campanha, '')}|${i}`,
      campanha: txt(c.campanha, 'Sem campanha'),
      gasto: num(c.gasto), custoPorLead: num(c.custo_por_lead), retorno: num(c.retorno),
      leadsSemNome: num(c.leads_sem_nome_de_anuncio) ?? 0,
      anuncios: lista(c.anuncios).map((a) => ({
        ...numeros(a), adId: txt(a.ad_id, ''), nome: txt(a.anuncio, 'Anúncio sem nome'), temNome: a.tem_nome === true,
      })),
    })),
    semAnuncio: semAnuncio ? numeros(semAnuncio) : null,
    total: total ? { ...numeros(total), leadsDeAnuncio: num(total.leads_de_anuncio), gasto: num(total.gasto) } : null,
  };
}

/** Retorno (valor ganho ÷ gasto) como multiplicador: "2,5×"; nulo = "—". */
export const retorno = (n: number | null) => (n === null ? TRACO : `${n.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}×`);

/** A janela de gasto da Meta só aparece quando é diferente do período escolhido. */
export const janelaDiferente = (j: JanelaMeta | null, periodo: { de: string; ate: string }) =>
  !!j && !!j.preset && (j.de !== periodo.de || j.ate !== periodo.ate);

/** "Nenhum lead no período": sem lead nenhum e sem campanha com gasto. */
export const semNada = (r: RelatorioAnuncios) => (r.total?.leads ?? 0) === 0 && r.campanhas.length === 0;

/** Algum lead de anúncio sem o nome do anúncio (conta de anúncios não ligada/sincronizada). */
export const temAnuncioSemNome = (r: RelatorioAnuncios) => r.campanhas.some((c) => c.leadsSemNome > 0);
