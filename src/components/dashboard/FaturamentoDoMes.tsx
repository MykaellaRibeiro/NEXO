import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { useCelular } from '@/hooks/useCelular';
import { curto, diaCurto, nomeDoMes, reais, tetoDoEixo, type MesAtual, type Ritmo } from '@/lib/dashboard';
import { Bloco, ErroDoBloco, Esqueleto } from './Bloco';

// docs/03-FLUXO.md §5 · Faturamento × meta (D26.1): sempre o mês atual no fuso da empresa,
// qualquer que seja o período do topo. Geometria da referência v15 (viewBox 1100 × 260,
// área de 50 a 1090 × 234 a 30,9); no celular, um desenho de 400 × 240 com letra maior
// (o de 1100 só escalado deixaria o texto com 3 px). Sem meta: só o faturado e
// "Definir meta" (owner/admin).

const DESENHO = {
  desktop: { w: 1100, h: 260, x0: 50, x1: 1090, y0: 234, y1: 30.9, rotuloX: 42, eixoY: 254, letra: 10, letraMeta: 10.5, caixa: { w: 116, h: 38, l1: 10, l2: 13 } },
  celular: { w: 400, h: 240, x0: 54, x1: 392, y0: 200, y1: 28, rotuloX: 48, eixoY: 222, letra: 12, letraMeta: 12, caixa: { w: 132, h: 46, l1: 12, l2: 15.5 } },
};

function Legenda({ cor, texto }: { cor: string; texto: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-small font-bold text-text-muted">
      <i aria-hidden="true" className="inline-block h-[3px] w-3.5 rounded-sm" style={{ background: cor }} />
      {texto}
    </span>
  );
}

export type EstadoDoFaturamento =
  | { st: 'carregando' }
  | { st: 'erro'; tentarDeNovo: () => void }
  | { st: 'sem-fuso' }
  | { st: 'pronto'; hoje: string; mes: MesAtual; acumulado: number[]; meta: number | null; ritmo: Ritmo };

function frase(e: Extract<EstadoDoFaturamento, { st: 'pronto' }>): string {
  const { ritmo, meta, hoje } = e;
  const fecha = `No ritmo de hoje, o mês fecha em R$ ${curto(ritmo.projecao)}.`;
  const prazo = ritmo.diasRestantes === 0 ? 'hoje' : ritmo.diasRestantes === 1 ? 'em 1 dia' : `em ${ritmo.diasRestantes} dias`;
  const porDia = ritmo.diasRestantes === 0 ? '' : `: ${reais(ritmo.porDia ?? 0)} por dia`;
  if (ritmo.faturado === 0) {
    const nada = `Nenhuma venda em ${nomeDoMes(hoje)} ainda.`;
    return meta !== null && (ritmo.falta ?? 0) > 0 ? `${nada} Pra bater a meta, faltam ${reais(ritmo.falta!)} ${prazo}${porDia}.` : nada;
  }
  if (meta === null) return fecha;
  if ((ritmo.falta ?? 0) <= 0) return `Meta batida. ${fecha}`;
  return `Pra bater a meta, faltam ${reais(ritmo.falta!)} ${prazo}${porDia}. ${fecha}`;
}

/** A frase com os valores em negrito, como na referência. */
function FraseComDestaque({ texto }: { texto: string }) {
  const partes = texto.split(/(R\$ [\d.,]+(?: mil| mi)?(?: por dia)?)/);
  return (
    <>
      {partes.map((p, i) => (i % 2 ? <b key={i} className="font-bold text-text">{p}</b> : <span key={i}>{p}</span>))}
    </>
  );
}

function Grafico({ e }: { e: Extract<EstadoDoFaturamento, { st: 'pronto' }> }) {
  const gid = useId().replace(/:/g, '');
  const g = DESENHO[useCelular() ? 'celular' : 'desktop'];
  const { x0: X0, x1: X1, y0: Y0, y1: Y1, caixa: cx } = g;
  const { mes, acumulado, meta, hoje } = e;
  const faturado = acumulado[acumulado.length - 1] ?? 0;
  const teto = tetoDoEixo(Math.max(meta ?? 0, faturado));
  const x = (dia: number) => X0 + ((dia - 1) * (X1 - X0)) / Math.max(1, mes.diasNoMes - 1);
  const y = (v: number) => Y0 - (v / teto) * (Y0 - Y1);
  const pontos = acumulado.map((v, i) => `${x(i + 1).toFixed(1)},${y(v).toFixed(1)}`);
  const xHoje = x(mes.hoje);
  const yHoje = y(faturado);
  const caixaX = Math.min(X1 - cx.w, Math.max(X0, xHoje - cx.w / 2));
  const caixaY = yHoje - cx.h - 12 < 4 ? yHoje + 14 : yHoje - cx.h - 12;
  const mesAno = hoje.slice(0, 8);
  const marcas = [1, 7, 14, 21, 28].filter((d) => d <= mes.diasNoMes);
  const rotulo = `Faturamento acumulado de ${nomeDoMes(hoje)}: ${reais(faturado)} até o dia ${mes.hoje}${meta !== null ? `, meta de ${reais(meta)}` : ''}`;

  return (
    <svg viewBox={`0 0 ${g.w} ${g.h}`} role="img" aria-label={rotulo} className="block h-auto w-full">
      <defs>
        <linearGradient id={`area-${gid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--primary)', stopOpacity: 0.32 }} />
          <stop offset="1" style={{ stopColor: 'var(--primary)', stopOpacity: 0 }} />
        </linearGradient>
      </defs>
      {[0, 1, 2, 3].map((k) => {
        const v = (teto * k) / 3;
        return (
          <g key={k}>
            <line x1={X0} x2={X1} y1={y(v)} y2={y(v)} style={{ stroke: 'var(--divider)' }} />
            <text x={g.rotuloX} y={y(v) + 4} textAnchor="end" fontSize={g.letra} style={{ fill: 'var(--text-faint)' }}>
              {curto(v)}
            </text>
          </g>
        );
      })}
      {meta !== null && (
        <>
          <line x1={X0} x2={X1} y1={y(meta)} y2={y(meta)} strokeWidth="1.5" strokeDasharray="5 4" style={{ stroke: 'var(--success)' }} />
          <text x={X1} y={y(meta) - 6} textAnchor="end" fontSize={g.letraMeta} fontWeight="700" style={{ fill: 'var(--success)' }}>
            Meta R$ {curto(meta)}
          </text>
          <polyline points={`${X0},${Y0} ${X1},${y(meta).toFixed(1)}`} fill="none" strokeWidth="1.2" strokeDasharray="3 4" style={{ stroke: 'var(--text-faint)' }} />
        </>
      )}
      <path d={`M${X0},${Y0} L${pontos.join(' L')} L${xHoje.toFixed(1)},${Y0} Z`} fill={`url(#area-${gid})`} />
      <polyline points={pontos.join(' ')} fill="none" strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round" style={{ stroke: 'var(--primary)' }} />
      <line x1={xHoje} x2={xHoje} y1={yHoje} y2={Y0} strokeOpacity=".35" strokeDasharray="2 3" style={{ stroke: 'var(--primary)' }} />
      <circle cx={xHoje} cy={yHoje} r="5.5" strokeWidth="2.6" style={{ fill: 'var(--surface)', stroke: 'var(--primary)' }} />
      <g transform={`translate(${caixaX.toFixed(1)},${caixaY.toFixed(1)})`}>
        <rect width={cx.w} height={cx.h} rx="9" style={{ fill: 'var(--surface)', stroke: 'var(--border)' }} />
        <text x="10" y={cx.l1 + 5} fontSize={cx.l1} style={{ fill: 'var(--text-muted)' }}>
          {diaCurto(hoje)} · hoje
        </text>
        <text x="10" y={cx.h - 8} fontSize={cx.l2} fontWeight="700" style={{ fill: 'var(--text)' }}>
          {reais(faturado)}
        </text>
      </g>
      {marcas.map((d) => (
        <text key={d} x={x(d)} y={g.eixoY} textAnchor="middle" fontSize={g.letra} style={{ fill: 'var(--text-faint)' }}>
          {diaCurto(`${mesAno}${String(d).padStart(2, '0')}`)}
        </text>
      ))}
    </svg>
  );
}

export function FaturamentoDoMes({ estado, mesNome, podeDefinirMeta, aoDefinirMeta }: { estado: EstadoDoFaturamento; mesNome: string | null; podeDefinirMeta: boolean; aoDefinirMeta: () => void }) {
  const comMeta = estado.st === 'pronto' && estado.meta !== null;
  return (
    <Bloco
      rotulo="Faturamento do mês"
      titulo="Faturamento × meta"
      sub={mesNome ? `acumulado em ${mesNome}` : 'acumulado no mês'}
      extra={
        <>
          <Legenda cor="var(--primary)" texto="Faturado" />
          {comMeta && <Legenda cor="var(--success)" texto="Meta" />}
          {comMeta && <Legenda cor="var(--text-faint)" texto="Ritmo pra bater" />}
        </>
      }
    >
      {estado.st === 'pronto' ? (
        <>
          <div className="-mt-1 mb-2 flex flex-wrap items-baseline gap-x-2.5">
            <span className="text-[28px] font-bold leading-[34px] tracking-[-0.02em] tabular-nums text-text">{reais(estado.ritmo.faturado)}</span>
            {estado.ritmo.pct !== null && <span className="text-body font-bold text-success">{Math.round(estado.ritmo.pct)}% da meta</span>}
            <span className="text-body text-text-muted">· {reais(estado.ritmo.mediaPorDia)} por dia em média</span>
          </div>
          <Grafico e={estado} />
          <div className="mt-2.5 flex flex-wrap items-center gap-3 rounded-tile bg-primary-soft px-3.5 py-2.5 text-body text-text-muted">
            <p className="min-w-0 flex-1">
              <FraseComDestaque texto={frase(estado)} />
            </p>
            {estado.meta === null && podeDefinirMeta && (
              <Button type="button" size="sm" variant="primary" onClick={aoDefinirMeta}>
                Definir meta
              </Button>
            )}
          </div>
        </>
      ) : estado.st === 'erro' ? (
        <ErroDoBloco tentarDeNovo={estado.tentarDeNovo} className="aspect-[1100/330]" />
      ) : (
        <div aria-busy={estado.st === 'carregando' || undefined} className="flex flex-col gap-2">
          <Esqueleto className={estado.st === 'carregando' ? 'h-[34px] w-56' : 'h-[34px] w-56 animate-none'} />
          <Esqueleto className={estado.st === 'carregando' ? 'aspect-[1100/260] w-full max-sm:aspect-[400/240]' : 'aspect-[1100/260] w-full animate-none max-sm:aspect-[400/240]'} />
          <Esqueleto className={estado.st === 'carregando' ? 'h-10 w-full' : 'h-10 w-full animate-none'} />
        </div>
      )}
    </Bloco>
  );
}
