// #20 (e71): quem mandou a última mensagem, no começo da prévia da lista do Atendimento.
//   cliente (from_type 'user')            → sem prefixo
//   IA ('nina')                           → "IA: "
//   equipe ('human') com enviado_por = eu → "Você: "
//   equipe com enviado_por de outro       → "<primeiro nome>: "
//   celular da loja, mensagem antiga sem enviado_por, ou nome desconhecido → "Equipe: "
// (metadata.enviado_por é gravado pelo gatilho gravar_enviado_por, 20261119160000, na main.)
import type { UltimaDe } from '@/types';

export function prefixoDaUltima(
  ultima: UltimaDe | null | undefined,
  eu: string | null | undefined,
  nomeDe: (userId: string) => string | null | undefined,
): string {
  if (!ultima || !ultima.fromType || ultima.fromType === 'user') return '';
  if (ultima.fromType === 'nina') return 'IA: ';
  if (ultima.fromType !== 'human') return '';
  if (ultima.origem === 'celular' || !ultima.enviadoPor) return 'Equipe: ';
  if (eu && ultima.enviadoPor === eu) return 'Você: ';
  const primeiro = (nomeDe(ultima.enviadoPor) ?? '').trim().split(/\s+/)[0];
  return primeiro ? `${primeiro}: ` : 'Equipe: ';
}
