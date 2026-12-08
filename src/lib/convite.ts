// docs/03-FLUXO.md §3 (D04c): regras puras da tela do convite, iguais às de
// src/pages/AcceptInvite.tsx (origin/main). Arquivo puro (sem alias `@/`): o teste em
// tests/unit importa direto. O erro do link fica em `linkDoConvite.ts`, que o App importa
// sem trazer os textos desta tela para o pacote inicial.
export { erroDoLink, erroDoLinkNaEntrada } from './linkDoConvite.ts';
import { ROTULO_DO_PAPEL, type Papel } from './acesso.ts';

/** O token do convite guardado para depois do login, como o antigo: só no
 *  sessionStorage, nunca na URL (AcceptInvite.tsx:96, Auth.tsx:61-69). */
export const CHAVE_CONVITE_PENDENTE = 'pending_invite_token';
/** Aviso para a primeira tela logada (o toast só existe dentro do SoLogado). */
export const CHAVE_AVISO_PENDENTE = 'nexo-aviso-pendente';


/** A mesma forma do `ConviteLido` do `api.ts` (bloco "Front novo"). */
export interface Convite {
  estado: 'inexistente' | 'aceito' | 'cancelado' | 'vencido' | 'pendente';
  empresa: string | null;
  papel: string | null;
  emailMascarado: string | null;
  emailConfere: boolean;
  precisaSenha: boolean;
}

export type TelaDoConvite =
  | { tipo: 'carregando' }
  | { tipo: 'link-vencido' }
  | { tipo: 'ir-para-login' }
  | { tipo: 'erro-de-leitura' }
  | { tipo: 'invalido' }
  | { tipo: 'expirado' }
  | { tipo: 'outra-conta'; emailMascarado: string }
  | { tipo: 'aceitar'; contaNova: boolean; convite: Convite };

/** Que tela mostrar, na ordem do antigo (AcceptInvite.tsx:74-132): sem sessão, link
 *  vencido ou login; com sessão, a leitura do convite. */
export function telaDoConvite(sessao: 'carregando' | 'sem' | 'com', linkComErro: boolean, leitura: 'carregando' | 'erro' | Convite): TelaDoConvite {
  if (sessao === 'carregando') return { tipo: 'carregando' };
  if (sessao === 'sem') return linkComErro ? { tipo: 'link-vencido' } : { tipo: 'ir-para-login' };
  if (leitura === 'carregando') return { tipo: 'carregando' };
  if (leitura === 'erro') return { tipo: 'erro-de-leitura' };
  if (leitura.estado === 'inexistente' || leitura.estado === 'aceito' || leitura.estado === 'cancelado') return { tipo: 'invalido' };
  if (leitura.estado === 'vencido') return { tipo: 'expirado' };
  if (!leitura.emailConfere) return { tipo: 'outra-conta', emailMascarado: leitura.emailMascarado ?? 'outra conta' };
  return { tipo: 'aceitar', contaNova: leitura.precisaSenha, convite: leitura };
}

/** Rótulo do papel no convite: o mesmo nome de toda tela, de `ROTULO_DO_PAPEL`
 *  (acesso.ts, fonte única desde a D24.2a-c). Papel desconhecido sai como veio. */
export const papelDoConvite = (papel: string | null) => (papel ? (ROTULO_DO_PAPEL[papel as Papel] ?? papel) : '');

export type ErroDoAceite = 'email_mismatch' | 'invalid_or_expired' | 'empresa_arquivada' | 'not_authenticated' | 'unknown';

/** Os dois textos do antigo (AcceptInvite.tsx:162-165), os de 11/11 para o arquivamento
 *  (W05) e a sessão, e o genérico do FLUXO §16; nunca o texto cru do banco. */
export const TEXTO_DO_ERRO_DO_ACEITE: Record<ErroDoAceite, string> = {
  email_mismatch: 'Este convite pertence a outro e-mail. Entre com a conta correta.',
  invalid_or_expired: 'Convite inválido ou expirado. Peça um novo link.',
  empresa_arquivada: 'Esta empresa foi arquivada. Fale com quem te convidou.',
  not_authenticated: 'Sua sessão terminou. Entre de novo para aceitar o convite.',
  unknown: 'Não deu certo. Tente de novo; se continuar, avise a Wolf.',
};

export const SENHA_MINIMA = 8;
export interface ErrosDaContaNova {
  nome?: string;
  senha?: string;
  confirmar?: string;
}

/** Conta nova: nome, senha de 8 ou mais (AcceptInvite.tsx:137-138) e a senha repetida. */
export function validarContaNova(campos: { nome: string; senha: string; confirmar: string }): ErrosDaContaNova {
  const erros: ErrosDaContaNova = {};
  if (!campos.nome.trim()) erros.nome = 'Informe seu nome.';
  if (campos.senha.length < SENHA_MINIMA) erros.senha = 'A senha precisa ter pelo menos 8 caracteres.';
  else if (campos.confirmar !== campos.senha) erros.confirmar = 'As senhas não são iguais.';
  return erros;
}

/** Depois do login: o convite guardado vence o `?next=` (Auth.tsx:64). */
export const destinoDepoisDoLogin = (pendente: string | null, next: string) =>
  pendente && pendente.trim() ? `/convite/${encodeURIComponent(pendente.trim())}` : next;
