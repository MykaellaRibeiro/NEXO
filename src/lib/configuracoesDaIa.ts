// docs/03-FLUXO.md §14 (D18.2a): regras puras de Configurações para o estado da IA, o
// modo e o follow-up. Arquivo puro (sem alias `@/`): o teste em tests/unit importa
// direto. `ModoDaIa` e `Followup` têm a mesma forma dos tipos do `api.ts` (bloco "Front
// novo"): o arquivo puro não importa de lá, que usa o alias `@/`.

export type ModoDaIa = 'flash' | 'pro' | 'pro3' | 'adaptive';

/** Os 4 valores do CHECK `nina_settings_ai_model_mode_check`, com os rótulos do antigo
 *  (AgentSettings.tsx:46-51, origin/main). O modo escolhe o esforço do mesmo modelo. */
export const MODOS_DA_IA: readonly { valor: ModoDaIa; rotulo: string }[] = [
  { valor: 'flash', rotulo: 'Rápido — esforço baixo' },
  { valor: 'pro', rotulo: 'Equilibrado — esforço médio (padrão)' },
  { valor: 'pro3', rotulo: 'Profundo — esforço alto' },
  { valor: 'adaptive', rotulo: 'Adaptativo — varia com a conversa' },
];

export interface Followup {
  ligado: boolean;
  horas: number;
  tentativas: number;
}

/** Padrões das colunas (20260916120000): desligado, 26 h, 3 tentativas. */
export const FOLLOWUP_PADRAO: Followup = { ligado: false, horas: 26, tentativas: 3 };
export const LIMITE_HORAS = { min: 1, max: 720 } as const;
export const LIMITE_TENTATIVAS = { min: 1, max: 10 } as const;

// As frases do antigo (AgentSettings.tsx:70-73) para os CHECKs do banco.
export const ERRO_HORAS = 'O intervalo do follow-up precisa estar entre 1 e 720 horas.';
export const ERRO_TENTATIVAS = 'O máximo de tentativas de follow-up precisa estar entre 1 e 10.';

const inteiroEntre = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;

/** O que o banco recusaria, antes de mandar: a mesma frase do CHECK. null = pode salvar. */
export function erroDoFollowup(f: Followup): string | null {
  if (!inteiroEntre(f.horas, LIMITE_HORAS.min, LIMITE_HORAS.max)) return ERRO_HORAS;
  if (!inteiroEntre(f.tentativas, LIMITE_TENTATIVAS.min, LIMITE_TENTATIVAS.max)) return ERRO_TENTATIVAS;
  return null;
}

/** Campo numérico → número (vazio vira NaN, que a validação recusa). */
export const numeroDoCampo = (texto: string): number => (texto.trim() === '' ? Number.NaN : Number(texto));

const vezes = (n: number) => (n === 1 ? '1 vez' : `${n} vezes`);
const horas = (n: number) => (n === 1 ? '1 hora' : `${n} horas`);

/** Linha de estado do bloco Follow-up, com os valores SALVOS: "{h} h · até {n} vezes"
 *  ou "Desligado". */
export function resumoDoFollowup(f: Followup): string {
  return f.ligado ? `${f.horas} h · até ${vezes(f.tentativas)}` : 'Desligado';
}

/** A frase que explica a regra, no cartão do Atendimento. */
export function fraseDoFollowup(f: Followup, nomeDaIa: string): string {
  const ia = nomeDaIa.trim() ? `a ${nomeDaIa.trim()}` : 'a IA';
  if (!f.ligado) return `Desligado: ${ia} não escreve de novo para quem parou de responder.`;
  return `Se o lead parar de responder, ${ia} escreve de novo depois de ${horas(f.horas)}, até ${vezes(f.tentativas)}.`;
}

/** "Quanto o cliente fala": 0 a 10, padrão 7, como o gerador antigo
 *  (PromptGeneratorSheet.tsx:89 e :461-467). Vale só para uma geração. */
export const CLIENTE_FALA = { min: 0, max: 10, padrao: 7 } as const;
export function clienteFalaValido(n: number): number {
  if (!Number.isFinite(n)) return CLIENTE_FALA.padrao;
  return Math.min(CLIENTE_FALA.max, Math.max(CLIENTE_FALA.min, Math.round(n)));
}

/** Painel de status da tela de blocos. `ativa` null = não leu (nunca "atendendo"). */
export function estadoDoPainel(ativa: boolean | null | undefined, nomeDaIa: string): { titulo: string; tom: 'ativa' | 'pausada' | 'desconhecido' } {
  const ia = nomeDaIa.trim() || 'IA';
  if (ativa === true) return { titulo: `A ${ia} está atendendo`, tom: 'ativa' };
  if (ativa === false) return { titulo: `A ${ia} está pausada`, tom: 'pausada' };
  return { titulo: `Não deu pra ler o estado da ${ia}.`, tom: 'desconhecido' };
}

/** Linha de baixo do painel com a IA ativa: o que ela faz hoje, das leituras que vieram. */
export function resumoDoPainel(partes: { tom?: string; perguntas?: number }): string {
  const itens = ['Responde toda conversa nova, 24 horas'];
  if (partes.tom) itens.push(`tom ${partes.tom.toLowerCase()}`);
  if (partes.perguntas !== undefined)
    itens.push(
      partes.perguntas === 0
        ? 'passa direto pra equipe, sem perguntas'
        : `faz ${partes.perguntas === 1 ? '1 pergunta' : `${partes.perguntas} perguntas`} antes de passar pra equipe`,
    );
  return itens.join(' · ');
}
