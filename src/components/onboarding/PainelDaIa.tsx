import { Package, Sparkles, Users } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export interface UltimaResposta {
  handoff: boolean;
  motivo: string | null;
  produtos: string[];
}

function Linha({ Icone, rotulo, valor, detalhe }: { Icone: LucideIcon; rotulo: string; valor: string; detalhe?: string | null }) {
  return (
    <div className="flex gap-3 border-t border-divisor py-3.5 first-of-type:border-t-0">
      <span className="flex size-[34px] shrink-0 items-center justify-center rounded-control bg-field text-primary-text">
        <Icone className="size-4" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <p className="text-small font-bold text-text-faint">{rotulo}</p>
        <p className="text-h2 text-text">{valor}</p>
        {detalhe && <p className="text-small text-text-muted">{detalhe}</p>}
      </div>
    </div>
  );
}

// docs/03-FLUXO.md §4, Passo 4 · painel "O que a {nome da IA} faria", com a última
// resposta: passaria para a equipe (e o motivo) e os produtos consultados.
export function PainelDaIa({ nomeDaIa, ultima }: { nomeDaIa: string; ultima: UltimaResposta | null }) {
  return (
    <aside aria-label={`O que a ${nomeDaIa} faria`} className="vidro vidro-destaque flex w-[340px] shrink-0 flex-col p-[22px] max-lg:w-full">
      <p className="flex items-center gap-2 text-h2 text-primary-text">
        <Sparkles className="size-4" aria-hidden="true" />O que a {nomeDaIa} faria
      </p>
      <p className="mb-2 text-small text-text-muted">Com a última resposta dela</p>
      {ultima && (
        <div aria-live="polite">
          <Linha Icone={Users} rotulo="Passaria para a equipe" valor={ultima.handoff ? 'Sim' : 'Não'} detalhe={ultima.motivo} />
          <Linha Icone={Package} rotulo="Produtos consultados" valor={ultima.produtos.length > 0 ? ultima.produtos.join(', ') : 'nenhum'} />
        </div>
      )}
    </aside>
  );
}
