// Erro do `set_ai_paused` -> frase do interruptor da IA (AiPauseToggle). Módulo
// sem import de propósito: o teste roda no Deno, fora do Vite.
//
// Ligar sem prompt salvo: o banco recusa com 22023 `sem_prompt: ...`
// (20261110190000) e a tela pede o prompt. Qualquer outro erro: a frase de antes.
export const FRASE_SEM_PROMPT = 'Gere o prompt da IA antes de ligar.';
// #17 (PORT-A2, F181, origin/main ac9a6e39): a IA só liga depois da conferência
// (`nina_settings.ativada_em`, gravado pela `activate_agent`) — ligar direto pelo
// interruptor sem nunca ter passado pela ativação recusa com 22023 `ia_nunca_ativada`.
export const FRASE_NUNCA_ATIVADA = 'Ative a IA em Configurações → WhatsApp antes de ligar por aqui.';

export function mensagemDoErroDaPausa(err: unknown): string {
  const { code, message } = (err ?? {}) as { code?: string; message?: string };
  if (code === '22023' && typeof message === 'string') {
    const m = message.trim();
    if (m.startsWith('sem_prompt')) return FRASE_SEM_PROMPT;
    if (m.startsWith('ia_nunca_ativada')) return FRASE_NUNCA_ATIVADA;
  }
  return 'Não foi possível alterar o estado da IA.';
}
