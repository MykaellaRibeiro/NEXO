import { numero, reais, tempoDeFechamento } from '@/lib/dashboard';
import { Bloco, ErroDoBloco, Esqueleto } from './Bloco';

// docs/03-FLUXO.md §5 (D26.1): Números do período e Motivos de perda, empilhados ao lado
// do funil. Os dois seguem o período do topo.

type Estado<T> = { st: 'carregando' } | { st: 'sem-fuso' } | { st: 'erro'; tentarDeNovo: () => void } | ({ st: 'pronto' } & T);

/** Uma linha dos números: cada uma com o seu estado (o recuperados é outra leitura). */
type Linha = { rotulo: string; valor: string | null; erro?: () => void };

export function NumerosDoPeriodo({ estado }: { estado: Estado<{ emAberto: number; diasMedios: number | null; ticket: number | null; recuperados: Estado<{ n: number }> }> }) {
  const linhas: Linha[] =
    estado.st === 'pronto'
      ? [
          { rotulo: 'Em aberto', valor: numero(estado.emAberto) },
          { rotulo: 'Tempo médio de fechamento', valor: tempoDeFechamento(estado.diasMedios) },
          { rotulo: 'Ticket médio', valor: estado.ticket === null ? '—' : reais(estado.ticket) },
          {
            rotulo: 'Leads recuperados',
            valor: estado.recuperados.st === 'pronto' ? numero(estado.recuperados.n) : null,
            erro: estado.recuperados.st === 'erro' ? estado.recuperados.tentarDeNovo : undefined,
          },
        ]
      : ['Em aberto', 'Tempo médio de fechamento', 'Ticket médio', 'Leads recuperados'].map((rotulo) => ({ rotulo, valor: null }));
  return (
    <Bloco rotulo="Números do período" titulo="Números do período" sub="o que sustenta os indicadores">
      {estado.st === 'erro' ? (
        <ErroDoBloco tentarDeNovo={estado.tentarDeNovo} className="min-h-[204px]" />
      ) : (
        <dl>
          {linhas.map((l) => (
            <div key={l.rotulo} className="flex min-h-[51px] items-center justify-between gap-3 border-t border-divisor py-3">
              <dt className="text-body text-text">{l.rotulo}</dt>
              <dd className="text-[17px] font-bold tabular-nums text-text">
                {l.erro ? (
                  <button type="button" onClick={l.erro} className="text-body font-bold text-primary-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text">
                    Não carregou. Tentar de novo
                  </button>
                ) : l.valor !== null ? (
                  l.valor
                ) : estado.st === 'sem-fuso' ? (
                  '—'
                ) : (
                  <Esqueleto className="h-5 w-14" />
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </Bloco>
  );
}

export function MotivosDePerda({ estado }: { estado: Estado<{ total: number; motivos: { rotulo: string; n: number }[] }> }) {
  const maior = estado.st === 'pronto' ? Math.max(1, ...estado.motivos.map((m) => m.n)) : 1;
  return (
    <Bloco rotulo="Motivos de perda" titulo="Motivos de perda" sub={estado.st === 'pronto' ? `${numero(estado.total)} no período` : undefined}>
      {estado.st === 'pronto' ? (
        estado.motivos.length === 0 ? (
          <p className="py-2 text-body text-text-muted">Nenhuma perda no período.</p>
        ) : (
          <ul>
            {estado.motivos.map((m) => (
              <li key={m.rotulo} className="py-2">
                <div className="mb-1.5 flex justify-between gap-3 text-body">
                  <span className="min-w-0 truncate text-text">{m.rotulo}</span>
                  <b className="font-bold tabular-nums text-text">{numero(m.n)}</b>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-divisor">
                  <i className="block h-full rounded-full bg-primary" style={{ width: `${(m.n / maior) * 100}%` }} />
                </div>
              </li>
            ))}
          </ul>
        )
      ) : estado.st === 'erro' ? (
        <ErroDoBloco tentarDeNovo={estado.tentarDeNovo} className="min-h-[120px]" />
      ) : (
        <div className="flex flex-col gap-3 py-2">
          {[0, 1, 2].map((k) => (
            <Esqueleto key={k} className={`h-[30px] w-full ${estado.st === 'sem-fuso' ? 'animate-none' : ''}`} />
          ))}
        </div>
      )}
    </Bloco>
  );
}
