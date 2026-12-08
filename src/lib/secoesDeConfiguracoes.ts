// Quais seções de Configurações a pessoa vê (AT-1, correção do Codex).
//
// Regra da Pessoa A: o atendente (agent) só conecta o WhatsApp. Para ele, só a
// seção WhatsApp é montada; Agente, Motivos de perda e Zona de risco nem
// entram na tela, nem em leitura (Catálogo também não, §8 132). O "Gerar com IA" é só de owner e admin:
// `can_setup` (H06b) não libera nada nesta tela. Owner e admin veem tudo;
// viewer vê tudo em leitura, como antes.
//
// É SÓ TELA. Quem tranca é o banco: RLS e RPCs (`save_agent_prompt` etc.)
// e a Edge `whatsapp-connect`.

export type PapelNaEmpresa = 'owner' | 'admin' | 'agent' | 'viewer';
export type SecaoDeConfiguracoes = 'agente' | 'whatsapp' | 'catalogo' | 'motivos' | 'risco';

const TODAS: SecaoDeConfiguracoes[] = ['agente', 'whatsapp', 'catalogo', 'motivos', 'risco'];

/** `canSetup` vem junto do papel (useTenant) e, de propósito, não muda o resultado. */
export function secoesDeConfiguracoes(membro: { papel: PapelNaEmpresa | null; canSetup: boolean }): {
  secoes: SecaoDeConfiguracoes[];
  gerarComIA: boolean;
} {
  if (membro.papel === 'agent') return { secoes: ['whatsapp'], gerarComIA: false };
  const gestor = membro.papel === 'owner' || membro.papel === 'admin';
  return { secoes: TODAS, gerarComIA: gestor };
}
