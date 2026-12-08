import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { numero, pct1, reais } from '@/lib/dashboard';
import { cn } from '@/lib/utils';
import { ErroDoBloco, Esqueleto } from './Bloco';

// docs/03-FLUXO.md §5 (D26.1): os 4 indicadores. Meta do mês (sempre o mês), leads no
// período com a comparação, conversão da coorte e "Precisam de atenção" (conversas ativas
// sem responsável agora: contrato do backend item 3; não segue o período).

type Estado<T> = { st: 'carregando' } | { st: 'sem-fuso' } | { st: 'erro'; tentarDeNovo: () => void } | ({ st: 'pronto' } & T);

// Altura mínima igual no esqueleto e no pronto (sem pulo de layout): cabe o cartão da
// meta (com a barra) e o texto de duas linhas dos cartões em 2 colunas do celular.
function Cartao({ rotulo, estado, largo, acao, children }: { rotulo: string; estado: { st: string; tentarDeNovo?: () => void }; largo?: boolean; acao?: ReactNode; children: ReactNode }) {
  return (
    <div className={cn('vidro flex min-h-[136px] min-w-0 flex-col gap-1.5 px-5 py-[18px] max-sm:px-4', largo && 'max-sm:col-span-2')}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] font-bold uppercase leading-4 tracking-[0.07em] text-text-muted">{rotulo}</span>
        {estado.st === 'pronto' && acao}
      </div>
      {estado.st === 'pronto' ? (
        children
      ) : estado.st === 'erro' ? (
        <ErroDoBloco tentarDeNovo={estado.tentarDeNovo!} className="flex-1" />
      ) : estado.st === 'sem-fuso' ? (
        <span className="text-[28px] font-bold leading-[34px] text-text-faint">—</span>
      ) : (
        <>
          <Esqueleto className="h-[34px] w-32" />
          <Esqueleto className="h-4 w-40" />
        </>
      )}
    </div>
  );
}

const Valor = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span className={cn('text-[28px] font-bold leading-[34px] tracking-[-0.02em] tabular-nums text-text', className)}>{children}</span>
);
const Sub = ({ children }: { children: ReactNode }) => <span className="text-small text-text-muted">{children}</span>;

const BOTAO_LINK = 'rounded-sm font-bold text-primary-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:py-2';

export interface DadosDaMeta {
  faturado: number;
  meta: number | null;
  pct: number | null;
  diasRestantes: number;
}

function prazo(dias: number) {
  if (dias === 0) return 'último dia do mês';
  return dias === 1 ? 'falta 1 dia' : `faltam ${dias} dias`;
}

export function Indicadores({
  meta,
  leads,
  conversao,
  atencao,
  podeDefinirMeta,
  aoDefinirMeta,
}: {
  meta: Estado<DadosDaMeta>;
  leads: Estado<{ n: number; variacao: number | null; compara: boolean }>;
  conversao: Estado<{ taxa: number; vendas: number; leads: number }>;
  atencao: Estado<{ n: number }>;
  podeDefinirMeta: boolean;
  aoDefinirMeta: (botao: HTMLButtonElement) => void;
}) {
  return (
    <section aria-label="Indicadores" className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
      <Cartao
        rotulo="Meta do mês"
        estado={meta}
        largo
        acao={
          meta.st === 'pronto' && podeDefinirMeta ? (
            <button type="button" className={cn(BOTAO_LINK, 'text-small [@media(pointer:coarse)]:-my-2')} onClick={(e) => aoDefinirMeta(e.currentTarget)}>
              {meta.meta === null ? 'Definir meta' : 'Ajustar meta'}
            </button>
          ) : undefined
        }
      >
        {meta.st === 'pronto' && (
          <>
            <Valor>{reais(meta.faturado)}</Valor>
            {meta.meta !== null ? (
              <>
                <div className="my-[3px] h-2 overflow-hidden rounded-full bg-divisor" role="progressbar" aria-label="Meta do mês" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(100, meta.pct ?? 0))}>
                  <i className={cn('block h-full rounded-full', (meta.pct ?? 0) >= 100 ? 'bg-success' : 'bg-primary')} style={{ width: `${Math.min(100, meta.pct ?? 0)}%` }} />
                </div>
                <Sub>
                  de {reais(meta.meta)} · {prazo(meta.diasRestantes)}
                </Sub>
              </>
            ) : (
              <Sub>Sem meta definida</Sub>
            )}
          </>
        )}
      </Cartao>

      <Cartao rotulo="Leads no período" estado={leads}>
        {leads.st === 'pronto' && (
          <>
            <Valor>{numero(leads.n)}</Valor>
            <Sub>
              {!leads.compara ? (
                'Sem comparação neste período.'
              ) : leads.variacao === null ? (
                '— vs. período anterior'
              ) : (
                <>
                  <span className={cn('font-bold', leads.variacao > 0 ? 'text-success' : leads.variacao < 0 ? 'text-danger' : 'text-text-muted')}>
                    {leads.variacao > 0 ? '↑' : leads.variacao < 0 ? '↓' : '='} {Math.abs(leads.variacao)}%
                  </span>{' '}
                  vs. período anterior
                </>
              )}
            </Sub>
          </>
        )}
      </Cartao>

      <Cartao rotulo="Conversão" estado={conversao}>
        {conversao.st === 'pronto' && (
          <>
            <Valor>{pct1(conversao.taxa)}</Valor>
            <Sub>
              {numero(conversao.vendas)} {conversao.vendas === 1 ? 'venda' : 'vendas'} de {numero(conversao.leads)} {conversao.leads === 1 ? 'lead' : 'leads'}
            </Sub>
          </>
        )}
      </Cartao>

      <Cartao rotulo="Precisam de atenção" estado={atencao} largo>
        {atencao.st === 'pronto' && (
          <>
            <Valor className={atencao.n > 0 ? 'text-warning' : undefined}>{numero(atencao.n)}</Valor>
            <Sub>
              {atencao.n === 0 ? (
                'Nenhuma conversa sem responsável'
              ) : (
                <>
                  {atencao.n === 1 ? 'conversa sem responsável agora' : 'conversas sem responsável agora'} ·{' '}
                  <Link to="/atendimento" className={BOTAO_LINK}>
                    ver
                  </Link>
                </>
              )}
            </Sub>
          </>
        )}
      </Cartao>
    </section>
  );
}
