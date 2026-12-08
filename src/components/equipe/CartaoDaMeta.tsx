import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { nomeDoMes, reais } from '@/lib/dashboard';
import { diasQueFaltamNoMes, progressoDaMeta } from '@/lib/equipe';
import type { Carga, MetaDoMes } from '@/hooks/useEquipe';

// docs/03-FLUXO.md §13 (D19b) · cartão da meta (referência v15, `section "Meta do mês"`): o
// anel com a porcentagem, "Meta de {mês}", "R$ {faturado} de R$ {meta}", quanto falta, em
// quantos dias e quanto por dia (dias no fuso da empresa). Faturado e meta pela
// `dashboard_resumo` (a mesma leitura da main). O agent vê só o valor da meta: o faturado
// dele é o da carteira, não o da empresa. "Alterar meta" / "Definir meta" (owner e admin)
// abre o MESMO modal do Dashboard.
export function CartaoDaMeta({
  carga,
  hoje,
  soOValor,
  largo,
  podeAlterar,
  aoAlterar,
  tentarDeNovo,
}: {
  carga: Carga<MetaDoMes>;
  /** 'AAAA-MM-DD' no fuso da empresa; sem fuso, sem o mês e sem os dias. */
  hoje: string | null;
  soOValor: boolean;
  /** Sem os convites ao lado (agent e viewer): a linha inteira. */
  largo?: boolean;
  podeAlterar: boolean;
  aoAlterar: (botao: HTMLElement) => void;
  tentarDeNovo: () => void;
}) {
  const titulo = hoje ? `Meta de ${nomeDoMes(hoje).toLowerCase()}` : 'Meta do mês';
  const botao = (texto: string) =>
    podeAlterar && (
      <button
        type="button"
        onClick={(e) => aoAlterar(e.currentTarget)}
        className="self-start rounded-sm text-body-strong text-primary-text underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch"
      >
        {texto}
      </button>
    );
  return (
    <section aria-label="Meta do mês" className={cn('flex min-w-0 flex-wrap items-center gap-6 rounded-panel border border-border bg-surface p-5 shadow-card', largo ? 'md:col-span-3' : 'md:col-span-2')}>
      {carga.st === 'carregando' ? (
        // F114: o esqueleto tem a forma do cartão pronto (anel de 132 px e o texto ao lado, no
        // mesmo `flex-wrap`): no celular o texto desce para baixo do anel nos dois, e o cartão
        // não dobra de altura quando a meta chega.
        <div aria-busy="true" aria-label="Carregando a meta" className="contents">
          <div className="size-[132px] flex-none animate-pulse rounded-full bg-field" />
          <div className="flex min-w-[240px] flex-1 flex-col gap-1.5">
            <span className="h-4 w-28 animate-pulse rounded-sm bg-field" />
            <span className="h-[38px] w-56 max-w-full animate-pulse rounded-sm bg-field" />
            <span className="h-10 w-full max-w-[420px] animate-pulse rounded-sm bg-field md:h-5" />
            {podeAlterar && <span className="h-5 w-24 animate-pulse rounded-sm bg-field [@media(pointer:coarse)]:h-touch" />}
          </div>
        </div>
      ) : carga.st === 'erro' ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p className="text-body text-text-muted">Não carregou a meta.</p>
          <Button type="button" size="sm" variant="secondary" onClick={tentarDeNovo}>
            Tentar de novo
          </Button>
        </div>
      ) : carga.valor.meta === null ? (
        <div className="flex flex-col gap-1.5">
          <p className="text-label uppercase tracking-[.06em] text-text-muted">{titulo}</p>
          <p className="text-title tabular-nums text-text">—</p>
          {botao('Definir meta')}
        </div>
      ) : soOValor ? (
        <div className="flex flex-col gap-1.5">
          <p className="text-label uppercase tracking-[.06em] text-text-muted">{titulo}</p>
          <p className="text-[28px] font-extrabold leading-[34px] tabular-nums text-text">{reais(carga.valor.meta)}</p>
        </div>
      ) : (
        <ComAnel meta={carga.valor.meta} receita={carga.valor.receitaMes} hoje={hoje} titulo={titulo} botao={botao('Alterar meta')} />
      )}
    </section>
  );
}

function ComAnel({ meta, receita, hoje, titulo, botao }: { meta: number; receita: number; hoje: string | null; titulo: string; botao: React.ReactNode }) {
  const dias = hoje ? diasQueFaltamNoMes(hoje) : null;
  const p = progressoDaMeta(receita, meta, dias);
  const R = 56;
  const volta = 2 * Math.PI * R;
  const pct = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(p.pct);
  return (
    <>
      <div className="relative size-[132px] flex-none">
        <svg viewBox="0 0 132 132" className="size-full -rotate-90" aria-hidden="true">
          <circle cx="66" cy="66" r={R} fill="none" strokeWidth="12" className="stroke-field" />
          <circle cx="66" cy="66" r={R} fill="none" strokeWidth="12" strokeLinecap="round" className="stroke-primary" strokeDasharray={`${(Math.min(p.pct, 100) / 100) * volta} ${volta}`} />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <b className="text-[22px] tabular-nums text-text">{pct}%</b>
          <span className="text-[11px] text-text-faint">da meta</span>
        </div>
      </div>
      <div className="flex min-w-[240px] flex-1 flex-col gap-1.5">
        <p className="text-label uppercase tracking-[.06em] text-text-muted">{titulo}</p>
        <p className="text-[28px] font-extrabold leading-[34px] tabular-nums text-text">
          {reais(receita)} <span className="text-[16px] font-bold text-text-faint">de {reais(meta)}</span>
        </p>
        <p className="text-body text-text-muted">
          {p.faltam > 0 ? (
            <>
              Faltam <b className="text-text">{reais(p.faltam)}</b>
              {dias !== null && (
                <>
                  {' '}
                  em <b className="text-text">{dias === 1 ? '1 dia' : `${dias} dias`}</b>
                  {p.porDia !== null && ` · cerca de ${reais(p.porDia)} por dia`}
                </>
              )}
            </>
          ) : (
            'Meta batida.'
          )}
        </p>
        {botao}
      </div>
    </>
  );
}
