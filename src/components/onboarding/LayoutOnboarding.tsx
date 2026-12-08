import { lazy, Suspense, type ReactNode } from 'react';
import { Check, ChevronsUpDown, LogOut } from 'lucide-react';
import { LogoPrincipal } from '@/components/marca/LogoPrincipal';
import { useAuth } from '@/hooks/useAuth';
import { useTitulo } from '@/hooks/useTitulo';
import { toast } from '@/lib/avisos';
import { iniciais } from '@/lib/iniciais';
import { cn } from '@/lib/utils';

// F203 · o seletor da lateral baixa à parte (o padrão da F149): importado direto, ele trazia o
// pedaço da lateral e os passos do onboarding subiam de 23 a 41 KB. Até chegar, um botão igual
// ao gatilho dele fica no lugar (mesmas classes e nome; sem pulo na carga).
const SeletorDeEmpresa = lazy(() => import('@/components/layout/SeletorDeEmpresa').then((m) => ({ default: m.SeletorDeEmpresa })));
function GatilhoAteChegar({ nome }: { nome: string }) {
  return (
    <button
      type="button"
      aria-label={`Empresa: ${nome}. Trocar de empresa`}
      aria-haspopup="dialog"
      aria-expanded={false}
      className="flex w-full min-w-0 items-center gap-2.5 rounded-tile bg-field px-2.5 py-2 text-left"
    >
      <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-[9px] bg-primary-soft text-[11px] font-bold text-primary-text">
        {iniciais(nome)}
      </span>
      <span className="min-w-0 flex-1 truncate text-body-strong text-text">{nome}</span>
      <ChevronsUpDown className="size-4 shrink-0 text-text-faint" aria-hidden="true" />
    </button>
  );
}

// docs/03-FLUXO.md §4: os 3 nomes, na ordem. F156: o WhatsApp saiu (conecta depois, em
// Configurações → WhatsApp) e o último passo só testa.
export const PASSOS = ['Sua IA', 'Atendimento', 'Testar'] as const;
export type NumeroDoPasso = 1 | 2 | 3;

// docs/04-DESIGN.md §8 "Onboarding" e docs/design/v15/onboarding1-*.html: sem
// lateral, sobre o fundo de luz (PaginaSolta); topo com logo, "Passo {n} de 3" e os
// 3 nomes em círculos (feito com check); conteúdo num bloco de vidro; rodapé com
// "Voltar" (a partir do passo 2) e a ação principal à direita.
export function LayoutOnboarding({
  passo,
  titulo,
  subtitulo,
  rodape,
  semBloco,
  children,
}: {
  passo: NumeroDoPasso;
  titulo: string;
  subtitulo?: string;
  rodape: ReactNode;
  // Passo 3, Testar (docs/design/v15/onboarding4-*): título solto e dois blocos de vidro
  // (chat e painel) no lugar de um bloco só.
  semBloco?: boolean;
  children?: ReactNode;
}) {
  useTitulo('Onboarding');
  const { sair, tenant } = useAuth();
  // F203 · as saídas do onboarding: trocar de empresa (a outra, já pronta, abre o Dashboard; a
  // regra do redirecionamento é a mesma) e sair da conta. Nenhuma das duas conclui o onboarding
  // nem grava nada (diferente da main, onde fechar o assistente o dá por concluído).
  const sairOuAvisar = async () => {
    const r = await sair();
    if (!r.ok) toast.error('Não deu pra sair. Tente de novo.');
  };
  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-1 flex-col gap-7 px-2 pb-6 pt-3 max-md:px-0">
      <header className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <LogoPrincipal className="h-5" />
        <span className="flex-1" />
        <span className="text-body-strong font-bold text-text-muted">Passo {passo} de {PASSOS.length}</span>
        <ol className="flex flex-wrap items-center gap-2.5" aria-label="Passos">
          {PASSOS.map((nome, i) => {
            const n = i + 1;
            const atual = n === passo;
            const feito = n < passo;
            return (
              <li key={nome} className="flex items-center gap-2.5" aria-current={atual ? 'step' : undefined}>
                {i > 0 && <span className="h-0.5 w-10 rounded-full bg-divisor max-sm:w-4" aria-hidden="true" />}
                <span className={cn('flex items-center gap-2 text-body', atual ? 'font-bold text-text' : 'font-semibold text-text-faint')}>
                  <span
                    className={cn(
                      'flex size-[26px] shrink-0 items-center justify-center rounded-full text-small font-bold',
                      atual && 'bg-primary text-primary-foreground',
                      feito && 'bg-primary-soft text-primary-text',
                      !atual && !feito && 'border border-border-strong',
                    )}
                  >
                    {feito ? <Check className="size-3.5" aria-hidden="true" /> : n}
                  </span>
                  {nome}
                </span>
              </li>
            );
          })}
        </ol>
        <div className="flex items-center gap-2">
          {/* O gatilho do seletor da lateral, sem a margem de cima que ele tem lá. */}
          <div className="w-[220px] max-sm:w-[180px] [&>button]:mt-0">
            {tenant && (
              <Suspense fallback={<GatilhoAteChegar nome={tenant.tenantName} />}>
                <SeletorDeEmpresa recolhida={false} />
              </Suspense>
            )}
          </div>
          <button
            type="button"
            onClick={() => void sairOuAvisar()}
            aria-label="Sair"
            title="Sair"
            className="flex size-9 shrink-0 items-center justify-center rounded-control text-text-muted transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch [@media(pointer:coarse)]:min-w-touch"
          >
            <LogOut className="size-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      <main className={semBloco ? 'flex flex-col gap-6' : 'vidro flex flex-col gap-7 px-10 py-9 max-md:px-5 max-md:py-6'}>
        <div className="flex flex-col gap-1.5">
          <h1 className="text-onboarding text-text">{titulo}</h1>
          {subtitulo && <p className="text-h2 font-normal text-text-muted">{subtitulo}</p>}
        </div>
        {children}
      </main>

      <footer className="flex items-center gap-3">{rodape}</footer>
    </div>
  );
}
