// docs/03-FLUXO.md §13 (D19): regras puras da Equipe. Arquivo sem alias `@/`: o teste em
// tests/unit importa direto. O que o antigo fazia (src/components/Team.tsx e
// team/TeamView.tsx da origin/main, d9a37de): quem pode mexer em quem, os papéis do
// seletor e do convite, a busca e as frases dos erros. Esconder no front não é a
// permissão: quem recusa são as RPCs (DEFINER) e a Edge `invite-member`.
import { ROTULO_DO_PAPEL, type Papel } from './acesso.ts';

export { ROTULO_DO_PAPEL };
export type { Papel };

/** Igual a TeamView.tsx:375 e :386: na linha do dono e na sua própria, nem seletor de
 *  papel nem "Remover"; nas outras, só para owner e admin. */
export function podeMexerEm(meuPapel: Papel, euUserId: string | null, membro: { papel: Papel; userId: string }): boolean {
  return (meuPapel === 'owner' || meuPapel === 'admin') && membro.userId !== euUserId && membro.papel !== 'owner';
}

/** Mudar papel: "Dono" não é escolhível (Team.tsx:50); o dono sai pela entrega. */
export const PAPEIS_DO_SELETOR: readonly Papel[] = ['admin', 'agent', 'viewer'];

/** Convite: só o dono convida outro dono (Team.tsx:52; a `invite-member` recusa o resto). */
export const papeisDoConvite = (meuPapel: Papel): Papel[] => (meuPapel === 'owner' ? ['owner', 'admin', 'agent', 'viewer'] : ['admin', 'agent', 'viewer']);
/** O convite abre em Administrador, como o antigo (Team.tsx:533). */
export const PAPEL_PADRAO_DO_CONVITE: Papel = 'admin';

export const emailValido = (texto: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(texto.trim());

const semAcento = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Busca "por nome ou e-mail" (TeamView.tsx:229), sem acento e sem maiúscula. */
export function filtrarPessoas<T extends { nome: string | null; email: string | null }>(lista: readonly T[], busca: string): T[] {
  const q = semAcento(busca.trim());
  if (!q) return [...lista];
  return lista.filter((m) => semAcento(m.nome ?? '').includes(q) || semAcento(m.email ?? '').includes(q));
}

/** Ordem da tela: o dono primeiro, depois por nome (pt-BR); sem nome, pelo e-mail. */
export function ordenarPessoas<T extends { papel: Papel; nome: string | null; email: string | null }>(lista: readonly T[]): T[] {
  return [...lista].sort((a, b) => Number(b.papel === 'owner') - Number(a.papel === 'owner') || (a.nome ?? a.email ?? '').localeCompare(b.nome ?? b.email ?? '', 'pt-BR'));
}

/** Nome que a tela mostra: o nome, senão o e-mail. */
export const nomeDaPessoa = (m: { nome: string | null; email: string | null }): string => m.nome || m.email || 'Sem nome';

export type ErroDaEquipe = 'proprio' | 'ultimo_dono' | 'so_dono' | 'forbidden' | 'not_found' | 'invalid_input' | 'unknown';

/** Erro das RPCs da Equipe → frase nossa (docs/03-FLUXO.md §13 e §16); nunca o texto cru. */
export function textoDoErro(erro: ErroDaEquipe, acao: 'papel' | 'remover' | 'convite' | 'entregar', detalhe?: string): string {
  if (erro === 'proprio') return acao === 'remover' ? 'Você não pode se remover da equipe.' : 'Você não pode mudar o seu próprio papel.';
  if (erro === 'ultimo_dono') return 'A empresa precisa de pelo menos um Responsável pela conta.';
  if (erro === 'so_dono') return 'Só o Responsável pela conta mexe em outro Responsável.';
  if (erro === 'forbidden') return 'Você não tem permissão para isso.';
  if (erro === 'not_found') return 'Não encontramos esse registro.';
  if (erro === 'invalid_input' && detalhe) return detalhe;
  return 'Não deu certo. Tente de novo; se continuar, avise a Wolf.';
}

/** Erro da `invite-member` → frase (Team.tsx:63-68, com os papéis no vocabulário do front). */
export function textoDoConvite(erro: 'conflict' | 'invalid_input' | 'forbidden' | 'email_failed' | 'unknown'): string {
  return {
    conflict: 'Essa pessoa já faz parte da empresa.',
    invalid_input: 'Confira o e-mail e o papel.',
    forbidden: 'Só o Responsável pela conta ou um administrador pode convidar.',
    email_failed: 'O e-mail do convite não foi enviado. Confira a configuração de e-mail (SMTP) do Supabase.',
    unknown: 'Não foi possível enviar o convite.',
  }[erro];
}

/** "dd/mm/aaaa" de um dia 'AAAA-MM-DD'. */
export const dataCurta = (dia: string): string => `${dia.slice(8, 10)}/${dia.slice(5, 7)}/${dia.slice(0, 4)}`;

// ------------------------------------------------------------------ D19b

/** As 6 cores de time (RoutingSettingsModal.tsx:46-53 da origin/main): o NOME do token; a
 *  tela grava o valor calculado dele, como a main. */
export const CORES_DO_TIME: readonly { token: string; nome: string }[] = [
  { token: '--team-swatch-accent', nome: 'Roxo' },
  { token: '--team-swatch-info', nome: 'Anil' },
  { token: '--team-swatch-teal', nome: 'Verde-água' },
  { token: '--team-swatch-success', nome: 'Verde' },
  { token: '--team-swatch-warning', nome: 'Amarelo' },
  { token: '--team-swatch-danger', nome: 'Vermelho' },
];

export const pessoasNoTexto = (n: number): string => `${n} ${n === 1 ? 'pessoa' : 'pessoas'}`;

/** Uma pessoa com a linha de roteamento dela (casada pelo e-mail, como Team.tsx:200-208 da
 *  origin/main); sem linha = "Roteamento pendente". */
export interface PessoaRoteada<M, L> {
  membro: M;
  linha: L | null;
}

/** As colunas da tela: cada time ativo com as pessoas dele, e "Sem time" (sem linha, sem
 *  time ou num time que saiu da lista). */
export function agruparPorTime<M extends { email: string | null }, L extends { email: string | null; timeId: string | null }, T extends { id: string }>(
  pessoas: readonly M[],
  linhas: readonly L[],
  times: readonly T[],
): { colunas: { time: T; pessoas: PessoaRoteada<M, L>[] }[]; semTime: PessoaRoteada<M, L>[] } {
  const chave = (e: string | null) => (e ?? '').trim().toLowerCase();
  const porEmail = new Map(linhas.filter((l) => chave(l.email)).map((l) => [chave(l.email), l]));
  const roteadas = pessoas.map((membro) => ({ membro, linha: (chave(membro.email) && porEmail.get(chave(membro.email))) || null }));
  const ativos = new Set(times.map((t) => t.id));
  return {
    colunas: times.map((time) => ({ time, pessoas: roteadas.filter((p) => p.linha?.timeId === time.id) })),
    semTime: roteadas.filter((p) => !p.linha || !p.linha.timeId || !ativos.has(p.linha.timeId)),
  };
}

/** Dias que faltam no mês, contando hoje ('AAAA-MM-DD' no fuso da empresa). */
export function diasQueFaltamNoMes(hoje: string): number {
  const [a, m, d] = hoje.split('-').map(Number);
  const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate();
  return ultimo - d + 1;
}

/** Progresso da meta do mês: a porcentagem (com uma casa), quanto falta e quanto por dia. */
export function progressoDaMeta(receita: number, meta: number, dias: number | null): { pct: number; faltam: number; porDia: number | null } {
  const pct = meta > 0 ? Math.round((receita / meta) * 1000) / 10 : 0;
  const faltam = Math.max(0, meta - receita);
  return { pct, faltam, porDia: dias && dias > 0 && faltam > 0 ? faltam / dias : null };
}
