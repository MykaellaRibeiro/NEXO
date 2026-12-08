import type { PassoErro } from '@/services/api';

// docs/03-FLUXO.md §16: a tradução do erro das gravações de Sua IA e Atendimento.
export function textoDoErro(e: { error: PassoErro; message?: string }): string {
  if (e.error === 'invalid_input' && e.message) return e.message;
  if (e.error === 'forbidden') return 'Você não tem permissão para isso.';
  return 'Não deu certo. Tente de novo; se continuar, avise a Wolf.';
}
