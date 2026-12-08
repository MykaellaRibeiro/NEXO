import { lazy, Suspense, useCallback, useState } from 'react';
import { Bell } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useAuth } from '@/hooks/useAuth';
import type { Sino as SinoDaLateral } from '@/hooks/useSino';
import { selo } from '@/lib/seloDoSino';
import { cn } from '@/lib/utils';

const PainelDoSino = lazy(() => import('@/components/notificacoes/PainelDoSino'));

// O sino (F105; src/components/notifications/NotificationsBell.tsx da origin/main). Na lateral, que
// toda rota baixa, fica só o botão, o selo e o título da aba ("(3) Pipeline · Nexo"); o painel, os
// avisos no canto e o bipe baixam sob demanda (decisão de 14/11). O selo é o total de não lidas da
// pessoa em todas as empresas dela, como na main. A leitura (useSino) vem do AppLayout, uma só para
// a lateral e a gaveta do celular.
export function Sino({ s, recolhida, classeDoBotao }: { s: SinoDaLateral; recolhida: boolean; classeDoBotao: string }) {
  const { session, tenant } = useAuth();
  const [aberto, setAberto] = useState(false);
  const nomeDaEmpresa = useCallback((id: string) => tenant?.empresas.find((e) => e.tenantId === id)?.nome ?? null, [tenant]);

  const rotulo = s.naoLidas > 0 ? `Notificações: ${s.naoLidas} não ${s.naoLidas === 1 ? 'lida' : 'lidas'}` : 'Notificações';
  return (
    <Popover open={aberto} onOpenChange={setAberto}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={rotulo} className={cn(classeDoBotao, 'relative size-8')}>
          <Bell className="size-4" aria-hidden="true" />
          {s.naoLidas > 0 && (
            <span aria-hidden="true" className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold leading-none text-primary-foreground">
              {selo(s.naoLidas)}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent side={recolhida ? 'right' : 'top'} align="start" className="w-[min(340px,calc(100vw-32px))] overflow-hidden p-0">
        <Suspense fallback={<div aria-busy="true" aria-label="Carregando as notificações" className="h-40 animate-pulse bg-field" />}>
          <PainelDoSino
            itens={s.itens}
            erro={s.erro}
            usuario={session?.user.id ?? null}
            contexto={s.contexto}
            nomeDaEmpresa={nomeDaEmpresa}
            aoMarcarTodas={() => void s.marcar()}
            aoNaoLidas={s.definirNaoLidas}
            aoFechar={() => setAberto(false)}
          />
        </Suspense>
      </PopoverContent>
    </Popover>
  );
}
