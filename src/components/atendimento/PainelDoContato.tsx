import type { ReactNode } from 'react';
import { Sparkles, Undo2, UserRoundCheck } from 'lucide-react';
import { dadosDaOrigem } from '@/components/pipeline/OrigemDoContato';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { textoDoAnuncio } from '@/hooks/useAnunciosDosNegocios';
import { textoDaOrigem } from '@/lib/atendimento';
import { formatPhone } from '@/lib/utils';
import type { AnuncioDoNegocio, OrigemDoContatoLida } from '@/services/api';
import type { TeamMember, UIConversation } from '@/types';
import { AvatarDoContato, EtiquetaDeApagado, nomeDaConversa } from './ListaDeConversas';

/** Igual a ChatInterface.tsx:376-384: o que a IA guardou do contato, em blocos. */
function blocosDaMemoria(c: UIConversation): { titulo: string; itens: string[] }[] {
  const perfil = c.clientMemory?.lead_profile;
  const vendas = c.clientMemory?.sales_intelligence;
  return [
    { titulo: 'Interesses', itens: perfil?.interests ?? [] },
    { titulo: 'Produtos conversados', itens: perfil?.products_discussed ?? [] },
    { titulo: 'Objeções', itens: perfil?.objections ?? [] },
    { titulo: 'Dores identificadas', itens: vendas?.pain_points ?? [] },
  ].filter((b) => b.itens.length > 0);
}

// docs/04-DESIGN.md §8 "Painel do contato": responsável (transferir), Assumir ou
// Devolver pra IA e o que a IA sabe. D23.2: "Contato apagado" ao lado do nome e a linha
// "Origem" depois de Responsável (contrato itens 5 e 6). F155: o negócio da conversa (etapa, valor,
// próxima tarefa) depois de Origem. Quem só lê vê sem os controles; quem recusa de verdade é o
// banco (RLS e `transfer_conversation`).
export function PainelDoContato({
  conversa,
  contato,
  equipe,
  meuId,
  nomeDaIa,
  podeAgir,
  aoAssumir,
  aoDevolver,
  aoTransferir,
  negocio,
  notas,
  anuncio,
}: {
  conversa: UIConversation;
  contato: OrigemDoContatoLida | null;
  equipe: TeamMember[];
  meuId: string | null;
  nomeDaIa: string;
  podeAgir: boolean;
  aoAssumir: () => void;
  aoDevolver: () => void;
  aoTransferir: (membroId: string) => void;
  /** F155: o negócio da conversa (etapa, valor, próxima tarefa), depois de Origem. */
  negocio?: ReactNode;
  /** F155b: as notas do contato, antes do que a IA sabe. */
  notas?: ReactNode;
  /** #28 (PORT-A2, e60): o anúncio do negócio aberto (`anuncios_dos_negocios`, mesmo dado e
   *  mesmo hook do #5 no card/gaveta do Pipeline), com prioridade sobre plataforma+campanha
   *  do contato. `undefined` = ainda não respondeu; `null` = sem anúncio. */
  anuncio?: AnuncioDoNegocio | null;
}) {
  const ia = nomeDaIa || 'IA';
  const ativos = equipe.filter((m) => m.status === 'active');
  const responsavel = conversa.assignedUserId ? equipe.find((m) => m.id === conversa.assignedUserId) : undefined;
  const ehMinha = !!meuId && conversa.assignedUserId === meuId && conversa.status === 'human';
  const blocos = blocosDaMemoria(conversa);
  const origem = contato ? textoDaOrigem(contato) : null;
  const textoOrigem = anuncio
    ? textoDoAnuncio(anuncio).linha
    : origem
      ? ('texto' in origem ? origem.texto : dadosDaOrigem(origem.fonte).rotulo)
      : null;
  const campanhaDoAnuncio = anuncio ? textoDoAnuncio(anuncio).campanha : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <AvatarDoContato nome={conversa.contactName} tamanho={48} />
        <div className="min-w-0">
          <p className="truncate text-h2 text-text">{nomeDaConversa(conversa)}</p>
          {contato?.apagadoEm && (
            <span className="mt-1 flex">
              <EtiquetaDeApagado />
            </span>
          )}
          {conversa.contactPhone && <p className="truncate text-small tabular-nums text-text-muted">{formatPhone(conversa.contactPhone)}</p>}
        </div>
      </div>

      <div className="flex flex-col gap-1.5 rounded-tile border border-divisor bg-field px-3 py-2.5">
        <span className="text-label uppercase tracking-[.04em] text-text-faint" id="rotulo-responsavel">
          Responsável
        </span>
        {podeAgir ? (
          <Select value={conversa.assignedUserId ?? ''} onValueChange={(v) => v && v !== conversa.assignedUserId && aoTransferir(v)}>
            <SelectTrigger aria-labelledby="rotulo-responsavel" className="h-8 border-0 bg-transparent px-0 text-body-strong font-bold shadow-none">
              <SelectValue placeholder="Sem responsável" />
            </SelectTrigger>
            <SelectContent>
              {ativos.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.id === meuId ? `${m.name} (você)` : m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span className="text-body-strong font-bold text-text">{responsavel?.name ?? 'Sem responsável'}</span>
        )}
      </div>

      {textoOrigem && (
        <div className="flex flex-col gap-1 rounded-tile border border-divisor bg-field px-3 py-2.5">
          <span className="text-label uppercase tracking-[.04em] text-text-faint">Origem</span>
          <span className="text-body-strong font-bold text-text">{textoOrigem}</span>
          {campanhaDoAnuncio && <span className="text-small text-text-muted">Campanha: {campanhaDoAnuncio}</span>}
        </div>
      )}

      {negocio}

      {podeAgir && (
        <div className="flex flex-col gap-2">
          {!ehMinha && (
            <Button variant="secondary" onClick={aoAssumir} className="w-full">
              <UserRoundCheck aria-hidden="true" />
              Assumir
            </Button>
          )}
          {conversa.status !== 'nina' && (
            <Button variant="secondary" onClick={aoDevolver} className="w-full">
              <Undo2 aria-hidden="true" />
              Devolver pra {ia}
            </Button>
          )}
        </div>
      )}

      {notas}

      <div className="flex flex-col gap-2 border-t border-divisor pt-4">
        <h3 className="flex items-center gap-1.5 text-label uppercase tracking-[.08em] text-primary-text">
          <Sparkles className="size-3.5" aria-hidden="true" />O que {nomeDaIa ? `a ${nomeDaIa}` : 'a IA'} sabe
        </h3>
        {blocos.length === 0 ? (
          <p className="text-body text-text-muted">Nada guardado ainda.</p>
        ) : (
          blocos.map((b) => (
            <div key={b.titulo} className="flex flex-col gap-1">
              <p className="text-small font-bold text-text-muted">{b.titulo}</p>
              <ul className="list-disc pl-5 text-body text-text">
                {b.itens.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
