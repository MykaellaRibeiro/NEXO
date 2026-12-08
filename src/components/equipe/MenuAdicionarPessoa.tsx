import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { nomeDaPessoa, type PessoaRoteada } from '@/lib/equipe';
import type { LinhaDeRoteamento, MembroDaEquipe } from '@/services/frente/equipe';

type PessoaDaTela = PessoaRoteada<MembroDaEquipe, LinhaDeRoteamento>;

// F149 · o menu "Adicionar pessoa" de uma coluna de time, baixado só no primeiro clique (a Equipe
// mostra antes um botão igual ao gatilho). O mesmo marcado do popover de antes (D19b).
export default function MenuAdicionarPessoa({
  titulo,
  candidatas,
  aoEscolher,
  aberto,
  aoMudar,
}: {
  titulo: string;
  candidatas: PessoaDaTela[];
  aoEscolher: (p: PessoaDaTela) => void;
  aberto: boolean;
  aoMudar: (aberto: boolean) => void;
}) {
  return (
    <Popover open={aberto} onOpenChange={aoMudar}>
      <PopoverTrigger asChild>
        <Button type="button" variant="secondary" size="sm" className="border-dashed bg-transparent" disabled={candidatas.length === 0}>
          <Plus aria-hidden="true" />
          Adicionar pessoa
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-1.5">
        <ul aria-label={`Adicionar pessoa a ${titulo}`} className="flex flex-col">
          {candidatas.map((p) => (
            <li key={p.membro.id}>
              <button
                type="button"
                onClick={() => {
                  aoMudar(false);
                  aoEscolher(p);
                }}
                className="flex w-full items-center rounded-control px-2.5 py-2 text-left text-body text-text hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
              >
                {nomeDaPessoa(p.membro)}
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
