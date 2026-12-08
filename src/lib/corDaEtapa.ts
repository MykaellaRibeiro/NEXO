// D04d: a cor da etapa vem do banco (`pipeline_stages.color`) como classe do Tailwind
// antigo (`border-red-500`) ou, em registros antigos, como hex. Aqui ela vira um dos 6
// tokens de etapa do DESIGN (§8, card do Kanban). Arquivo puro: o teste importa direto.

export type CorDaEtapa = 'roxo' | 'azul' | 'verde' | 'ambar' | 'vermelho' | 'neutro';

const POR_NOME: Record<string, CorDaEtapa> = {
  purple: 'roxo',
  violet: 'roxo',
  blue: 'azul',
  cyan: 'azul',
  green: 'verde',
  emerald: 'verde',
  yellow: 'ambar',
  orange: 'ambar',
  red: 'vermelho',
};
const POR_HEX: Record<string, CorDaEtapa> = { '#3b82f6': 'azul', '#ef4444': 'vermelho' };

/** Aceita a classe com ou sem prefixo (`border-`, `bg-`, `text-`) e com ou sem o tom
 *  (`-500`); o hex dos registros antigos que o mapa conhece. Slate e o resto: neutro. */
export function corDaEtapa(cor: string | null | undefined): CorDaEtapa {
  const c = (cor ?? '').trim().toLowerCase();
  if (c.startsWith('#')) return POR_HEX[c] ?? 'neutro';
  const nome = c.replace(/^(border|bg|text)-/, '').replace(/-\d+$/, '');
  return POR_NOME[nome] ?? 'neutro';
}
