// Erro do banco -> frase para a tela. Módulo sem import de propósito: o teste
// (`mensagemDaRpc.test.ts`) roda no Deno, fora do Vite.
//
// As RPCs do projeto recusam com "codigo: texto legível" (ex.
// `papel_negado: seu papel nesta empresa nao move negocio`): a tela mostra o
// texto. Nos códigos conhecidos SEM esse formato (RLS, grant, trigger, UNIQUE),
// vai uma frase fixa — nunca o texto cru do Postgres. Qualquer outro código
// cai no `fallback` de quem chamou.

const FRASE: Record<string, string> = {
  '42501': 'Você não tem permissão para fazer isso nesta empresa.',
  '23502': 'Faltou um dado obrigatório. Recarregue a página e tente de novo.',
  '22023': 'Algum valor enviado não é válido.',
  '23505': 'Já existe um registro com esses dados.',
};

// `codigo_em_snake: texto` — o formato das recusas escritas nas nossas RPCs.
const RECUSA_DA_RPC = /^[a-z][a-z0-9_]*:\s*(\S[\s\S]*)$/;

export function mensagemDaRpc(err: unknown, fallback: string): string {
  const { code, message } = (err ?? {}) as { code?: string; message?: string };
  if (!code || !(code in FRASE)) return fallback;
  const texto = typeof message === 'string' ? RECUSA_DA_RPC.exec(message.trim())?.[1] : undefined;
  return texto ? texto.trim() : FRASE[code];
}
