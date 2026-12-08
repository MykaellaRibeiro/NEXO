import type { ReactElement } from 'react';
import { Link, useMatch, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  ChartColumn,
  Contact,
  Kanban,
  LayoutDashboard,
  LogOut,
  MessagesSquare,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  SquareCheckBig,
  Target,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { LogoPrincipal } from '@/components/marca/LogoPrincipal';
import { Submarca } from '@/components/marca/Marca';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { SeletorDeEmpresa } from './SeletorDeEmpresa';
import { Sino } from './Sino';
import type { Sino as SinoDaLateral } from '@/hooks/useSino';
import { useAuth } from '@/hooks/useAuth';
import { useNaoSalvo } from '@/hooks/useNaoSalvo';
import { marketingNaLateral, podeConectarWhatsapp, podeConfigurar, ROTULO_DO_PAPEL, type Papel } from '@/lib/acesso';
import { cn } from '@/lib/utils';

// `pode`: o item só aparece para esses papéis (D04d; Configurações D18.3a; Catálogo D31a;
// Equipe só owner e admin, D19; Marketing todos menos o atendente, Sidebar.tsx:43 da main). Esconder não é a permissão.
type Item = { rotulo: string; para: string; Icone: LucideIcon; pode?: (p: Papel) => boolean };

// docs/03-FLUXO.md §1: grupos, ordem, rótulos e ícones fixos.
const GRUPOS: { nome: string; itens: Item[] }[] = [
  {
    nome: 'Operação',
    itens: [
      { rotulo: 'Dashboard', para: '/', Icone: LayoutDashboard },
      { rotulo: 'Atendimento', para: '/atendimento', Icone: MessagesSquare },
      { rotulo: 'Pipeline', para: '/pipeline', Icone: Kanban },
      { rotulo: 'Contatos', para: '/contatos', Icone: Contact },
      { rotulo: 'Atividades', para: '/atividades', Icone: SquareCheckBig },
      { rotulo: 'Catálogo', para: '/catalogo', Icone: Package, pode: podeConfigurar },
      // "Links" saiu da lateral: a main não tem a tela (inventário do fim do front, 13/11).
    ],
  },
  {
    nome: 'Análise',
    itens: [
      { rotulo: 'Marketing', para: '/marketing', Icone: Target, pode: marketingNaLateral },
      { rotulo: 'Relatórios', para: '/relatorios', Icone: ChartColumn },
    ],
  },
  {
    nome: 'Conta',
    itens: [
      // D19: como na main (Sidebar.tsx:50, `minRole: 'admin'`), só owner e admin veem o item.
      { rotulo: 'Equipe', para: '/equipe', Icone: Users, pode: podeConfigurar },
      { rotulo: 'Configurações', para: '/configuracoes', Icone: Settings, pode: podeConectarWhatsapp },
    ],
  },
];

const FOCO = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text';
// docs/04-DESIGN.md §8, "Navegação lateral": item 38 px, raio de controle, ícone 18 px.
const ITEM = `flex h-botao w-full items-center gap-2.5 rounded-control px-3 text-body transition-colors duration-150 ease-out ${FOCO} [@media(pointer:coarse)]:min-h-touch`;
const BOTAO_ICONE = `flex shrink-0 items-center justify-center rounded-control text-text-muted transition-colors duration-150 ease-out hover:bg-nav-hover hover:text-text ${FOCO} [@media(pointer:coarse)]:min-h-touch [@media(pointer:coarse)]:min-w-touch`;

// Recolhida, o item vira só ícone: o rótulo passa para tooltip e aria-label.
function ComDica({ rotulo, mostrar, children }: { rotulo: string; mostrar: boolean; children: ReactElement }) {
  if (!mostrar) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{rotulo}</TooltipContent>
    </Tooltip>
  );
}

// Estado ativo calculado aqui, não por `NavLink`: o Slot do TooltipTrigger junta
// `className` como texto e a função do NavLink viraria string.
function ItemNav({ rotulo, para, Icone, recolhida, aoNavegar }: Omit<Item, 'pode'> & { recolhida: boolean; aoNavegar?: () => void }) {
  const ativo = useMatch(para === '/' ? { path: '/', end: true } : { path: `/${para.split('/')[1]}/*` }) !== null;
  // F143: com alteração não salva na tela, o link pergunta antes de sair.
  const { antesDoLink } = useNaoSalvo();
  const navigate = useNavigate();
  return (
    <ComDica rotulo={rotulo} mostrar={recolhida}>
      <Link
        to={para}
        onClick={(e) => {
          antesDoLink(e, () => {
            navigate(para);
            aoNavegar?.();
          });
          if (!e.defaultPrevented) aoNavegar?.();
        }}
        aria-current={ativo ? 'page' : undefined}
        aria-label={recolhida ? rotulo : undefined}
        className={cn(
          ITEM,
          recolhida && 'justify-center px-0',
          ativo
            ? 'bg-nav-ativo font-bold text-primary-text shadow-nav-ativo'
            : 'font-medium text-text-muted hover:bg-nav-hover hover:text-text',
        )}
      >
        <Icone className="size-[18px] shrink-0" aria-hidden="true" />
        {!recolhida && <span className="truncate">{rotulo}</span>}
      </Link>
    </ComDica>
  );
}

function iniciais(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return '';
  const [primeira, ...resto] = partes;
  return (primeira[0] + (resto.length ? resto[resto.length - 1][0] : '')).toUpperCase();
}

interface Props {
  recolhida: boolean;
  // Ausente na gaveta do celular, que não recolhe.
  alternarRecolhida?: () => void;
  aoNavegar?: () => void;
  // F105: a leitura do sino, uma só no AppLayout (a lateral e a gaveta dividem).
  sino: SinoDaLateral;
}

// docs/04-DESIGN.md §8 e docs/03-FLUXO.md §1. O vidro fica em quem monta a lateral
// (AppLayout); na gaveta do celular ela fica sobre o fundo sólido do drawer.
export function Lateral({ recolhida, alternarRecolhida, aoNavegar, sino }: Props) {
  const { tenant, session, sair } = useAuth();
  const papel: Papel = tenant?.role ?? 'viewer';
  const nomeUsuario = (session?.user.user_metadata?.full_name as string | undefined) || session?.user.email || '';
  const rotuloRecolher = recolhida ? 'Abrir navegação' : 'Recolher navegação';
  // Saída que falhou (CX1111b): a sessão continua e a pessoa fica na tela; o aviso é o
  // toast do layout logado (canto inferior direito), o mesmo texto do convite.
  const sairOuAvisar = async () => {
    const r = await sair();
    if (!r.ok) toast.error('Não deu pra sair. Tente de novo.');
  };

  return (
    <div className="flex h-full flex-col px-3 pb-3.5 pt-5">
      <div className={cn('flex flex-col gap-1 pb-3', recolhida ? 'items-center' : 'px-2.5')}>
        <div className={cn('flex items-center', recolhida ? 'flex-col gap-3' : 'justify-between gap-2')}>
          {recolhida ? <Submarca className="h-7" /> : <LogoPrincipal className="h-[18px]" />}
          {alternarRecolhida && (
            <ComDica rotulo={rotuloRecolher} mostrar>
              <button type="button" onClick={alternarRecolhida} aria-label={rotuloRecolher} className={cn(BOTAO_ICONE, 'size-[30px]')}>
                {recolhida ? <PanelLeftOpen className="size-4" aria-hidden="true" /> : <PanelLeftClose className="size-4" aria-hidden="true" />}
              </button>
            </ComDica>
          )}
        </div>
        {/* Seletor de empresa (S2): o bloco da v15 (sigla e nome) troca de empresa. */}
        <SeletorDeEmpresa recolhida={recolhida} aoNavegar={aoNavegar} />
      </div>

      {/* Rolagem só quando a janela é baixa: barra fina com tokens (nunca a cinza do
          sistema, sem setas); `scrollbar-width: thin` não desenha setas no Chromium. */}
      <nav
        className="-mr-1.5 flex flex-1 flex-col gap-0.5 overflow-y-auto pr-1.5 [scrollbar-color:var(--border-strong)_transparent] [scrollbar-gutter:stable] [scrollbar-width:thin]"
        aria-label="Navegação"
      >
        {GRUPOS.map(({ nome, itens }) => {
          // D18.3a: o atendente vê Configurações (só a seção WhatsApp, como na main). D31a:
          // Catálogo só para owner e admin.
          const visiveis = itens.filter((i) => !i.pode || i.pode(papel));
          if (visiveis.length === 0) return null;
          return (
            <div key={nome} className="flex flex-col gap-0.5">
              {recolhida ? (
                <div className="mx-auto my-2 h-px w-6 bg-divisor" aria-hidden="true" />
              ) : (
                <p className="px-3 pb-1.5 pt-3.5 text-label text-text-faint">{nome}</p>
              )}
              {visiveis.map(({ rotulo, para, Icone }) => (
                <ItemNav key={para} rotulo={rotulo} para={para} Icone={Icone} recolhida={recolhida} aoNavegar={aoNavegar} />
              ))}
            </div>
          );
        })}
      </nav>

      <div className={cn('mt-4 flex items-center gap-2.5 border-t border-divisor pt-3', recolhida ? 'flex-col px-0' : 'px-2')}>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-small font-bold text-primary-foreground" aria-hidden="true">
          {iniciais(nomeUsuario)}
        </span>
        {!recolhida && (
          <span className="min-w-0 flex-1">
            <span className="block truncate text-body-strong text-text">{nomeUsuario}</span>
            <span className="block text-small text-text-faint">{ROTULO_DO_PAPEL[papel]}</span>
          </span>
        )}
        {/* F105: o sino (só o botão e o selo aqui; o painel baixa sob demanda). */}
        <Sino s={sino} recolhida={recolhida} classeDoBotao={BOTAO_ICONE} />
        <ComDica rotulo="Sair" mostrar>
          <button type="button" onClick={() => void sairOuAvisar()} aria-label="Sair" className={cn(BOTAO_ICONE, 'size-8')}>
            <LogOut className="size-4" aria-hidden="true" />
          </button>
        </ComDica>
      </div>
    </div>
  );
}
