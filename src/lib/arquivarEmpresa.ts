// W05 · resposta da Edge `archive-tenant` -> o que a tela mostra. Módulo sem import:
// o teste (`tests/unit/arquivar-empresa.test.ts`) roda no Deno, fora do Vite.
//
// Erros da Edge (docs/05-BACKEND.md, `archive-tenant`): 400 `invalid_input` /
// `nome_nao_confere` / `ja_arquivada` / `empresa_inexistente`; 401 `unauthorized`;
// 403 `papel_negado`; 500 `unexpected`. Em todos, NADA foi arquivado: a Edge só
// arquiva quando a RPC aceita, e depois disso responde 200 (falha no logout vira aviso).

/** Erro do "Arquivar empresa" com a frase pronta para a tela. */
export class ErroAoArquivar extends Error {
  constructor(readonly codigo: string | null, mensagem: string) {
    super(mensagem);
    this.name = 'ErroAoArquivar';
  }
}

export const FALHA_AO_ARQUIVAR = 'Não foi possível arquivar a empresa.';

const FRASE_DO_ERRO: Record<string, string> = {
  nome_nao_confere: 'O nome digitado não confere com o nome da empresa.',
  ja_arquivada: 'Esta empresa já está arquivada.',
  empresa_inexistente: 'Empresa não encontrada.',
  papel_negado: 'Só a equipe Wolf pode arquivar empresas.',
  unauthorized: 'Sua sessão expirou. Entre de novo e tente outra vez.',
  invalid_input: 'Confira o nome digitado e tente de novo.',
};

/** Código de erro da Edge (ou nenhum: rede, corpo ilegível) -> erro com a frase da tela. */
export function erroDoArquivar(codigo: string | null): ErroAoArquivar {
  return new ErroAoArquivar(codigo, (codigo && FRASE_DO_ERRO[codigo]) || FALHA_AO_ARQUIVAR);
}

/** O que a Edge devolve sobre o WhatsApp (`archive-tenant/desconectar.ts`). */
export type DesconexaoDoWhatsapp = {
  provider: string | null;
  desconectado: boolean;
  aviso?: string;
};

const MOTIVO: Record<string, string> = {
  provedor_fora: 'o provedor não respondeu',
  provedor_recusou: 'o provedor recusou o pedido',
  sem_credencial_da_plataforma: 'falta a credencial da plataforma',
  falha_interna: 'falha interna',
};

/** Aviso quando a empresa tinha WhatsApp com logout (Evolution ou Z-API) e ele NÃO saiu.
 *  Desconectado, sem canal, Cloud API, stub ou sem instância configurada: nada a avisar. */
export function avisoDoWhatsapp(w: DesconexaoDoWhatsapp | null | undefined): string | null {
  if (!w || w.desconectado) return null;
  if (w.provider !== 'evolution' && w.provider !== 'zapi') return null;
  if (w.aviso === 'sem_instancia') return null;
  return `A empresa foi arquivada, mas o WhatsApp não foi desconectado (${MOTIVO[w.aviso ?? ''] ?? 'motivo desconhecido'}). Desconecte pelo aparelho.`;
}
