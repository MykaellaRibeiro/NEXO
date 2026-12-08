// Catálogo pela planilha (§8 132 parte B, contrato em docs/provas/CATALOGO-CSV.md
// seção 5). Módulo sem import de propósito: o teste roda no Deno, fora do Vite.

/** Colunas da planilha modelo, na ordem do `export_catalog_csv` e do leitor. */
// `foto` é a 7ª coluna, obrigatória (460e698): link https da imagem ou vazia.
export const COLUNAS_DO_MODELO = ['codigo', 'nome', 'preco', 'categoria', 'descricao', 'ativo', 'foto'] as const;

/** Recusa das RPCs do catálogo (`save_catalog_source`, `export_catalog_csv`):
 *  `raise ... errcode P0001, message 'forbidden'|'invalid_input', detail <frase>`.
 *  A tela mostra a frase do `detail` como vem; qualquer outro erro vira `fallback`
 *  (nunca o texto cru do Postgres). */
export function mensagemDoCatalogo(err: unknown, fallback: string): string {
  const { code, details } = (err ?? {}) as { code?: string; details?: unknown };
  return code === 'P0001' && typeof details === 'string' && details.trim() ? details.trim() : fallback;
}

/** Recusa HTTP da Edge `catalog-sync` (corpo `{ error, message? }`) -> frase. */
export function mensagemDaSincronizacao(codigo: string | null, message?: string): string {
  if ((codigo === 'sem_fonte' || codigo === 'conflict') && message) return message;
  if (codigo === 'sem_fonte') return 'O catálogo ainda não foi configurado.';
  if (codigo === 'conflict') return 'Já tem uma sincronização rodando.';
  if (codigo === 'forbidden') return 'Só o dono ou um admin da conta sincroniza o catálogo.';
  return 'Não foi possível falar com o catálogo agora. Tente de novo em instantes.';
}

/** `catalogo-AAAA-MM-DD.csv`, com o dia no fuso da empresa (sem fuso: o do navegador). */
export function nomeDoArquivoDoCatalogo(agora: Date, fuso: string | null): string {
  const dia = new Intl.DateTimeFormat('en-CA', { ...(fuso ? { timeZone: fuso } : {}), year: 'numeric', month: '2-digit', day: '2-digit' }).format(agora);
  return `catalogo-${dia}.csv`;
}
