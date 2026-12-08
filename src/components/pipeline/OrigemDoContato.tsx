import { CircleHelp, FileText, Link as LinkIcon, Megaphone, MessageCircle, UserPlus, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

// docs/04-DESIGN.md §1 "Origem do contato": sempre ícone + texto, nunca só cor, com os
// tokens `--origem-*` (D04d).
const ORIGENS: Record<string, { rotulo: string; Icone: LucideIcon; cor: string; fundo: string }> = {
  whatsapp: { rotulo: 'WhatsApp', Icone: MessageCircle, cor: 'text-[color:var(--origem-whatsapp)]', fundo: 'bg-[var(--origem-whatsapp-soft)]' },
  tracking_link: { rotulo: 'Link', Icone: LinkIcon, cor: 'text-[color:var(--origem-link)]', fundo: 'bg-[var(--origem-link-soft)]' },
  landing_page: { rotulo: 'Landing page', Icone: FileText, cor: 'text-[color:var(--origem-landing)]', fundo: 'bg-[var(--origem-landing-soft)]' },
  meta_ads: { rotulo: 'Meta Ads', Icone: Megaphone, cor: 'text-[color:var(--origem-meta)]', fundo: 'bg-[var(--origem-meta-soft)]' },
  manual: { rotulo: 'Manual', Icone: UserPlus, cor: 'text-text-muted', fundo: 'bg-surface-hover' },
};
// Valores antigos de `contacts.source`: o nome deles, com o ícone de origem desconhecida.
const ANTIGAS: Record<string, string> = { instagram: 'Instagram', facebook: 'Facebook', google: 'Google', indicacao: 'Indicação', csv: 'Importado' };
const DESCONHECIDA = { rotulo: 'Origem desconhecida', Icone: CircleHelp, cor: 'text-text-faint', fundo: 'bg-surface-hover' };

export function dadosDaOrigem(origem: string) {
  return ORIGENS[origem] ?? (ANTIGAS[origem] ? { ...DESCONHECIDA, rotulo: ANTIGAS[origem] } : DESCONHECIDA);
}

/** Ícone de 22 px do card (raio 7 px, fundo `-soft`, ícone 13 px), com o nome na dica e
 *  para leitor de tela. */
export function IconeDaOrigem({ origem }: { origem: string }) {
  const { rotulo, Icone, cor, fundo } = dadosDaOrigem(origem);
  return (
    <span title={rotulo} className={cn('flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[7px]', fundo, cor)}>
      <Icone className="size-[13px]" aria-hidden="true" />
      <span className="sr-only">Origem: {rotulo}</span>
    </span>
  );
}

/** Badge `source` (docs/04-DESIGN.md §8): ícone + nome da origem. */
export function BadgeDaOrigem({ origem }: { origem: string }) {
  const { rotulo, Icone, cor, fundo } = dadosDaOrigem(origem);
  return (
    <span className={cn('inline-flex h-5 items-center gap-1 rounded-full px-1.5 text-small font-medium', fundo, cor)}>
      <Icone className="size-3.5" aria-hidden="true" />
      {rotulo}
    </span>
  );
}
