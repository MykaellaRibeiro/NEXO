import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Archive, Check, ChevronsUpDown, Plus, Search } from 'lucide-react';
import { ModalEmpresasArquivadas, ModalNovaEmpresa } from '@/components/empresas/ModaisDeEmpresa';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useAuth } from '@/hooks/useAuth';
import { useNaoSalvo } from '@/hooks/useNaoSalvo';
import { iniciais } from '@/lib/iniciais';
import { BUSCA_A_PARTIR_DE, filtrarEmpresas, ordenarEmpresas, rotaDepoisDaTroca, rotuloNoSeletor } from '@/lib/seletor';
import { cn } from '@/lib/utils';
import { souDaWolf } from '@/services/frente/seletor';

const ITEM =
  'flex w-full items-center gap-2.5 rounded-control px-2 py-2 text-left transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch';

function Sigla({ nome, pequena }: { nome: string; pequena?: boolean }) {
  return (
    <span aria-hidden="true" className={cn('flex shrink-0 items-center justify-center rounded-[9px] bg-primary-soft font-bold text-primary-text', pequena ? 'size-7 text-[10.5px]' : 'size-8 text-[11px]')}>
      {iniciais(nome)}
    </span>
  );
}

// docs/03-FLUXO.md §1 · seletor de empresa (o `TenantSwitcher` de src/components/Sidebar.tsx da
// origin/main; na referência v15, o bloco com a sigla e o nome no topo da lateral). A atual
// primeiro, as outras por nome, cada uma com o papel ("Equipe Wolf" para o admin da Wolf);
// "Buscar empresa" a partir de 7; setas, Home e End. Trocar muda a empresa na hora e a
// pessoa fica na mesma seção (rota com id da empresa anterior volta para a raiz). Só para
// a equipe Wolf: "Criar nova empresa" e "Empresas arquivadas".
export function SeletorDeEmpresa({ recolhida, aoNavegar }: { recolhida: boolean; aoNavegar?: () => void }) {
  const { tenant, session, trocarEmpresa } = useAuth();
  const { trocar } = useNaoSalvo();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [aberto, setAberto] = useState(false);
  const [busca, setBusca] = useState('');
  const [wolf, setWolf] = useState<{ userId: string; valor: boolean } | null>(null);
  const [modal, setModal] = useState<'nova' | 'arquivadas' | null>(null);
  const gatilho = useRef<HTMLButtonElement | null>(null);
  const lista = useRef<HTMLUListElement | null>(null);
  const buscaRef = useRef<HTMLInputElement | null>(null);
  const userId = session?.user.id ?? '';
  const ehWolf = wolf?.userId === userId && wolf.valor;

  // A equipe Wolf é perguntada ao banco ao abrir a primeira vez (só a linha da própria pessoa).
  useEffect(() => {
    if (!aberto || !userId || wolf?.userId === userId) return;
    let vivo = true;
    void souDaWolf().then((v) => vivo && setWolf({ userId, valor: v }));
    return () => {
      vivo = false;
    };
  }, [aberto, userId, wolf?.userId]);

  const empresas = tenant?.empresas ?? [];
  const ordenadas = useMemo(() => ordenarEmpresas(empresas, tenant?.tenantId ?? null), [empresas, tenant?.tenantId]);
  const visiveis = filtrarEmpresas(ordenadas, busca);
  const comBusca = empresas.length >= BUSCA_A_PARTIR_DE;
  if (!tenant) return null;
  const nome = tenant.tenantName;

  const fechar = () => {
    setAberto(false);
    setBusca('');
  };
  const escolher = (id: string) => {
    fechar();
    if (id === tenant.tenantId) return;
    // F146: com alteração não salva na tela, pergunta antes ("Descartar alterações?", useNaoSalvo).
    trocar(() => {
      trocarEmpresa(id);
      navigate(rotaDepoisDaTroca(pathname));
      aoNavegar?.();
    });
  };
  const itens = () => Array.from(lista.current?.querySelectorAll<HTMLButtonElement>('button[data-empresa]') ?? []);
  const moverFoco = (e: React.KeyboardEvent) => {
    const todos = itens();
    const i = todos.indexOf(document.activeElement as HTMLButtonElement);
    const alvo = e.key === 'ArrowDown' ? todos[Math.min(i + 1, todos.length - 1)] : e.key === 'ArrowUp' ? (i <= 0 ? null : todos[i - 1]) : e.key === 'Home' ? todos[0] : e.key === 'End' ? todos[todos.length - 1] : undefined;
    if (alvo === undefined) return;
    e.preventDefault();
    if (alvo) alvo.focus();
    else buscaRef.current?.focus();
  };

  return (
    <>
      <Popover open={aberto} onOpenChange={(a) => (a ? setAberto(true) : fechar())}>
        <PopoverTrigger asChild>
          <button
            ref={gatilho}
            type="button"
            aria-label={`Empresa: ${nome}. Trocar de empresa`}
            className={cn(
              'flex w-full min-w-0 items-center gap-2.5 rounded-tile bg-field text-left transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text',
              recolhida ? 'justify-center p-1' : 'mt-3 px-2.5 py-2',
            )}
          >
            <Sigla nome={nome} />
            {!recolhida && (
              <>
                <span className="min-w-0 flex-1 truncate text-body-strong text-text">{nome}</span>
                <ChevronsUpDown className="size-4 shrink-0 text-text-faint" aria-hidden="true" />
              </>
            )}
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          // F147: na gaveta do celular, o popover fica dentro do diálogo dela (leitor de tela o acha).
          container={aberto ? (gatilho.current?.closest<HTMLElement>('[role="dialog"]') ?? undefined) : undefined}
          className="flex max-h-[min(70vh,480px)] w-[280px] flex-col gap-1 p-1.5"
          onOpenAutoFocus={(e) => {
            // Foco na busca só com mouse/touchpad (no celular abriria o teclado por cima da lista).
            e.preventDefault();
            if (comBusca && window.matchMedia('(pointer: fine)').matches) buscaRef.current?.focus();
            else itens()[0]?.focus();
          }}
        >
          {comBusca && (
            <label className="flex h-9 shrink-0 items-center gap-2 rounded-control border border-border bg-field px-2.5 text-text-faint">
              <Search className="size-4 shrink-0" aria-hidden="true" />
              <input
                ref={buscaRef}
                type="search"
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                onKeyDown={(e) => e.key === 'ArrowDown' && (e.preventDefault(), itens()[0]?.focus())}
                placeholder="Buscar empresa"
                aria-label="Buscar empresa"
                className="min-w-0 flex-1 bg-transparent text-body text-text outline-none placeholder:text-text-faint max-md:text-[16px]"
              />
            </label>
          )}
          <ul ref={lista} aria-label="Empresas" onKeyDown={moverFoco} className="min-h-0 flex-1 overflow-y-auto">
            {visiveis.length === 0 ? (
              <li className="px-2 py-3 text-center text-small text-text-muted">Nenhuma empresa com "{busca.trim()}".</li>
            ) : (
              visiveis.map((e) => {
                const atual = e.tenantId === tenant.tenantId;
                return (
                  <li key={e.tenantId}>
                    <button type="button" data-empresa={e.tenantId} aria-current={atual ? 'true' : undefined} onClick={() => escolher(e.tenantId)} className={cn(ITEM, atual && 'bg-primary-soft')}>
                      <Sigla nome={e.nome} pequena />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body-strong text-text">{e.nome}</span>
                        <span className="block truncate text-small text-text-muted">{rotuloNoSeletor(e.papel, ehWolf)}</span>
                      </span>
                      {atual && <Check className="size-4 shrink-0 text-primary-text" aria-hidden="true" />}
                    </button>
                  </li>
                );
              })
            )}
          </ul>
          {ehWolf && (
            <div className="flex shrink-0 flex-col border-t border-divisor pt-1">
              <button type="button" onClick={() => (fechar(), setModal('nova'))} className={cn(ITEM, 'text-body text-text')}>
                <Plus className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
                Criar nova empresa
              </button>
              <button type="button" onClick={() => (fechar(), setModal('arquivadas'))} className={cn(ITEM, 'text-body text-text')}>
                <Archive className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
                Empresas arquivadas
              </button>
            </div>
          )}
        </PopoverContent>
      </Popover>
      <ModalNovaEmpresa aberto={modal === 'nova'} voltarPara={gatilho.current} aoFechar={() => setModal(null)} />
      <ModalEmpresasArquivadas aberto={modal === 'arquivadas'} voltarPara={gatilho.current} aoFechar={() => setModal(null)} />
    </>
  );
}
