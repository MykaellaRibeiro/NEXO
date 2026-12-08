import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { Periodo } from '@/lib/dashboard';
import { cn } from '@/lib/utils';

// docs/03-FLUXO.md §5 (D26.1): Hoje · 7 dias · 30 dias · Este mês · Tudo · Personalizado
// (o filtro do antigo, src/components/PeriodFilter.tsx da origin/main, mais "Este mês").
// Os dias fecham no fuso da empresa (quem chama passa `hoje`).

const OPCOES: { valor: Exclude<Periodo, object>; rotulo: string }[] = [
  { valor: 'hoje', rotulo: 'Hoje' },
  { valor: '7', rotulo: '7 dias' },
  { valor: '30', rotulo: '30 dias' },
  { valor: 'mes', rotulo: 'Este mês' },
  { valor: 'tudo', rotulo: 'Tudo' },
];

const BOTAO =
  'h-[30px] shrink-0 rounded-[8px] px-3 text-body-strong font-bold text-text-muted transition-colors duration-150 ease-out hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:h-touch';
const LIGADO = 'bg-surface text-text shadow-card';

export function FiltroDePeriodo({ valor, aoMudar, hoje }: { valor: Periodo; aoMudar: (p: Periodo) => void; hoje: string | null }) {
  const personalizado = typeof valor === 'object';
  const [aberto, setAberto] = useState(false);
  const [de, setDe] = useState(personalizado ? valor.de : '');
  const [ate, setAte] = useState(personalizado ? valor.ate : '');
  const valido = de !== '' && ate !== '' && de <= ate;

  return (
    <div role="group" aria-label="Período" className="vidro-controle flex max-w-full flex-wrap items-center gap-0.5 p-[3px] max-md:order-last max-md:w-full">
      {OPCOES.map((o) => (
        <button key={o.valor} type="button" aria-pressed={valor === o.valor} onClick={() => aoMudar(o.valor)} className={cn(BOTAO, valor === o.valor && LIGADO)}>
          {o.rotulo}
        </button>
      ))}
      <Popover open={aberto} onOpenChange={setAberto}>
        <PopoverTrigger asChild>
          <button type="button" aria-pressed={personalizado} className={cn(BOTAO, personalizado && LIGADO)}>
            Personalizado
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[min(18rem,calc(100vw-32px))]">
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!valido) return;
              aoMudar({ de, ate });
              setAberto(false);
            }}
          >
            <label className="flex flex-col gap-1 text-label text-text-muted">
              De
              <input type="date" value={de} max={ate || hoje || undefined} onChange={(e) => setDe(e.target.value)} className="h-11 rounded-control border border-border bg-field px-3 text-body text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]" />
            </label>
            <label className="flex flex-col gap-1 text-label text-text-muted">
              Até
              <input type="date" value={ate} min={de || undefined} max={hoje || undefined} onChange={(e) => setAte(e.target.value)} className="h-11 rounded-control border border-border bg-field px-3 text-body text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]" />
            </label>
            <Button type="submit" variant="primary" disabled={!valido}>
              Aplicar
            </Button>
          </form>
        </PopoverContent>
      </Popover>
    </div>
  );
}
