import type { ReactNode } from 'react';
import { Menu, Monitor, Moon, Sun, type LucideIcon } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ROTULO_TEMA, useTheme, type Tema } from '@/hooks/useTheme';
import { useAbrirGaveta } from './gaveta';

const ICONE_TEMA: Record<Tema, LucideIcon> = { system: Monitor, light: Sun, dark: Moon };

// Controle de vidro do cabeçalho (docs/04-DESIGN.md §8, "Botão de ícone").
const BOTAO_ICONE =
  'vidro-controle flex h-botao w-botao shrink-0 items-center justify-center text-text-muted transition-colors duration-150 ease-out hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text';

// docs/04-DESIGN.md §4 e §8: sem barra superior. Título e subtítulo à esquerda; ações à
// direita, com o botão de tema por último (docs/03-FLUXO.md §1). No celular, o botão
// que abre a gaveta fica antes do título.
export function CabecalhoTela({
  titulo,
  subtitulo,
  acoes,
  subtituloDeDuasLinhas = false,
}: {
  titulo: string;
  subtitulo?: string;
  acoes?: ReactNode;
  /** O subtítulo vem da leitura e ocupa duas linhas no celular (Atendimento, Pipeline): reserva
   *  as duas desde o primeiro quadro. Na mesa, uma. */
  subtituloDeDuasLinhas?: boolean;
}) {
  const abrirGaveta = useAbrirGaveta();
  const { tema, alternar } = useTheme();
  const IconeTema = ICONE_TEMA[tema];
  const dicaTema = `Tema: ${ROTULO_TEMA[tema]}`;

  return (
    <header className="flex flex-wrap items-center gap-3 px-1 pt-1.5">
      {abrirGaveta && (
        <button type="button" onClick={abrirGaveta} aria-label="Abrir navegação" className={`${BOTAO_ICONE} md:hidden`}>
          <Menu className="size-[18px]" aria-hidden="true" />
        </button>
      )}
      <div className="min-w-0 flex-1">
        <h1 className="text-title text-text">{titulo}</h1>
        {/* F55: a linha do subtítulo existe desde o primeiro quadro (vazia até a leitura, sem
            texto inventado): o subtítulo que chega depois não empurra a tela. */}
        <p className={`min-h-5 text-body text-text-muted ${subtituloDeDuasLinhas ? 'max-md:min-h-10' : ''}`} aria-hidden={subtitulo ? undefined : true}>
          {subtitulo}
        </p>
      </div>
      {acoes}
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" onClick={alternar} aria-label={dicaTema} className={`${BOTAO_ICONE} [@media(pointer:coarse)]:min-h-touch [@media(pointer:coarse)]:min-w-touch`}>
            <IconeTema className="size-[18px]" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent>{dicaTema}</TooltipContent>
      </Tooltip>
    </header>
  );
}
