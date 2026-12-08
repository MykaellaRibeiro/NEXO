import { useId } from 'react';
import { Link } from 'react-router-dom';
import { Filter } from 'lucide-react';
import {
  bandejasDoFunil,
  destaquesDoFunil,
  ehFunil,
  fraseDaMelhor,
  fraseDaQueda,
  nomeNaTela,
  numero,
  pct1,
  perdidosDoFunil,
  PASSO_VERTICAL,
  quebrarLinhas,
  recuoPorBandeja,
  taxasDoFunil,
  type EtapaDoPainel,
} from '@/lib/dashboard';
import { useCelular } from '@/hooks/useCelular';
import { Bloco, ErroDoBloco, Esqueleto } from './Bloco';

// docs/03-FLUXO.md §5 · Funil de conversão (D26.1): bandejas de vidro num SVG só, que
// escala inteiro. Geometria da referência v15 (viewBox 664 de largura, 86 de passo, cada
// bandeja 23 mais estreita de cada lado); de 2 a 8 bandejas pelo `recuoPorBandeja`. A
// largura NÃO é proporcional ao número, que vai escrito. Cores em tokens (--bandeja-*,
// src/index.css). Sobem ao abrir e flutuam; com prefers-reduced-motion, tudo parado.

export type EstadoDoFunil =
  | { st: 'carregando' }
  | { st: 'erro'; tentarDeNovo: () => void }
  | { st: 'sem-fuso' }
  | { st: 'pronto'; etapas: EtapaDoPainel[] };

const MOVIMENTO = `
.funil-sobe{animation:funil-sobe .8s cubic-bezier(.2,.8,.2,1) both;transform-box:fill-box;transform-origin:center}
.funil-flutua{animation:funil-flutua 6s ease-in-out infinite;transform-box:fill-box;transform-origin:center}
.funil-chamada{animation:funil-aparece .6s ease-out both}
.funil-pulso{animation:funil-pulsa 2.4s ease-out 1.6s infinite;transform-box:fill-box;transform-origin:center}
@keyframes funil-sobe{from{opacity:0;transform:translateY(22px) scale(.96)}to{opacity:1;transform:none}}
@keyframes funil-flutua{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}
@keyframes funil-aparece{from{opacity:0;transform:translateX(-8px)}to{opacity:1;transform:none}}
@keyframes funil-pulsa{0%{opacity:1;transform:scale(1)}60%{opacity:.35;transform:scale(1.8)}100%{opacity:1;transform:scale(1)}}
@media (prefers-reduced-motion:reduce){.funil-sobe,.funil-flutua,.funil-chamada,.funil-pulso{animation:none!important}}
`;

const f = (n: number) => n.toFixed(1);
const corpo = (o: number, y: number) =>
  `M${f(69 + o)},${f(25.5 + y)} Q${f(66 + o)},${f(16 + y)} ${f(76 + o)},${f(16 + y)} L${f(460 - o)},${f(16 + y)} Q${f(470 - o)},${f(16 + y)} ${f(467 - o)},${f(25.5 + y)} L${f(453 - o)},${f(70.5 + y)} Q${f(450 - o)},${f(80 + y)} ${f(440 - o)},${f(80 + y)} L${f(96 + o)},${f(80 + y)} Q${f(86 + o)},${f(80 + y)} ${f(83 + o)},${f(70.5 + y)} Z`;
const tampa = (o: number, y: number) =>
  `M${f(70.5 + o)},${f(12 + y)} Q${f(66 + o)},${f(16 + y)} ${f(72 + o)},${f(16 + y)} L${f(464 - o)},${f(16 + y)} Q${f(470 - o)},${f(16 + y)} ${f(465.5 - o)},${f(12 + y)} L${f(458.5 - o)},${f(6 + y)} Q${f(454 - o)},${f(2 + y)} ${f(448 - o)},${f(2 + y)} L${f(88 + o)},${f(2 + y)} Q${f(82 + o)},${f(2 + y)} ${f(77.5 + o)},${f(6 + y)} Z`;
const oco = (o: number, y: number) =>
  `M${f(83.1 + o)},${f(10.5 + y)} Q${f(80 + o)},${f(13 + y)} ${f(84 + o)},${f(13 + y)} L${f(452 - o)},${f(13 + y)} Q${f(456 - o)},${f(13 + y)} ${f(452.9 - o)},${f(10.5 + y)} L${f(449.1 - o)},${f(7.5 + y)} Q${f(446 - o)},${f(5 + y)} ${f(442 - o)},${f(5 + y)} L${f(94 + o)},${f(5 + y)} Q${f(90 + o)},${f(5 + y)} ${f(86.9 + o)},${f(7.5 + y)} Z`;

/** Cor da bandeja i de n: as 5 da referência, da mais clara à mais escura. */
const tom = (i: number, n: number) => (n <= 1 ? 4 : Math.round((i * 4) / (n - 1)));
const cortar = (t: string, max: number) => (t.length > max ? `${t.slice(0, Math.max(1, max - 1)).trimEnd()}…` : t);

interface Chamada {
  i: number;
  titulo: string;
  linhas: string[];
}

function Bandejas({ etapas }: { etapas: EtapaDoPainel[] }) {
  const id = useId().replace(/:/g, '');
  const compacto = useCelular();
  // F204: o nome com a primeira letra maiúscula; % e destaques só quando os números formam
  // funil (sem isso, são só as entradas por etapa: nenhuma % e nenhum destaque).
  const b = bandejasDoFunil(etapas).map((e) => ({ ...e, nome: nomeNaTela(e.nome) }));
  const n = b.length;
  const passo = recuoPorBandeja(n);
  const funil = ehFunil(b);
  const taxas = funil ? taxasDoFunil(b) : b.map(() => null);
  const { maiorQueda, melhorEtapa } = funil ? destaquesDoFunil(b) : { maiorQueda: null, melhorEtapa: null };
  const altura = PASSO_VERTICAL * n;

  const chamadas: Chamada[] = [];
  if (maiorQueda !== null)
    chamadas.push({ i: maiorQueda, titulo: 'Maior queda', linhas: quebrarLinhas(fraseDaQueda(taxas[maiorQueda]!, b[maiorQueda - 1].nome, b[maiorQueda].nome), 24) });
  if (melhorEtapa !== null)
    chamadas.push({ i: melhorEtapa, titulo: 'Melhor etapa', linhas: quebrarLinhas(fraseDaMelhor(taxas[melhorEtapa]!, b[melhorEtapa - 1].nome, b[melhorEtapa].nome), 24) });
  chamadas.sort((a, c) => a.i - c.i);
  // Caixas das chamadas: centradas na bandeja; a segunda desce se encostar na primeira.
  let fimAnterior = -Infinity;
  const caixas = chamadas.map((c) => {
    const linhas = c.linhas.slice(0, 4);
    const h = 30 + 15 * linhas.length;
    const cy = 50 + PASSO_VERTICAL * c.i;
    let y = Math.min(cy - h / 2, altura - h - 2);
    y = Math.max(y, fimAnterior + 6, 0);
    fimAnterior = y + h;
    return { ...c, linhas, h, cy, y, x1: 470 - passo * c.i };
  });

  const descricao = [
    ...b.map((e, i) => (i === 0 ? `${e.nome} ${e.entrou}` : `${e.nome} ${e.entrou}${taxas[i] !== null ? `, ${pct1(taxas[i]!)} da etapa anterior` : ''}`)),
    ...caixas.map((c) => `${c.titulo}: ${c.linhas.join(' ')}`),
  ].join('; ');

  // Celular: sem os rótulos "Etapa n" e com as chamadas abaixo, em texto; letra maior.
  const vb = compacto ? `56 0 424 ${altura}` : `0 0 664 ${altura}`;
  const fRotulo = compacto ? 15 : 12.5;
  const fNumero = compacto ? 24 : 21;
  const fPct = compacto ? 15 : 13;

  return (
    <div className={compacto ? 'flex w-full flex-col' : 'contents'}>
      <svg viewBox={vb} preserveAspectRatio="xMidYMid meet" role="img" aria-label={`${funil ? 'Funil de conversão do período' : 'Entradas por etapa no período'}: ${descricao}.`} className={compacto ? 'block h-auto w-full overflow-visible' : 'block h-full w-full overflow-visible'}>
        <style>{MOVIMENTO}</style>
        <defs>
          <linearGradient id={`brilho-${id}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" style={{ stopColor: 'var(--bandeja-brilho)', stopOpacity: 0.35 }} />
            <stop offset=".55" style={{ stopColor: 'var(--bandeja-brilho)', stopOpacity: 0 }} />
          </linearGradient>
          <filter id={`sombra-${id}`} x="-20%" y="-20%" width="140%" height="160%">
            <feDropShadow dx="0" dy="12" stdDeviation="9" style={{ floodColor: 'var(--bandeja-sombra-cor)', floodOpacity: 'var(--bandeja-sombra-opacidade)' }} />
          </filter>
          <filter id={`sombra-chamada-${id}`} x="-20%" y="-30%" width="140%" height="180%">
            <feDropShadow dx="0" dy="6" stdDeviation="7" style={{ floodColor: 'var(--bandeja-chamada-sombra)', floodOpacity: 0.12 }} />
          </filter>
        </defs>
        <g filter={`url(#sombra-${id})`}>
          {b.map((e, i) => {
            const o = passo * i;
            const y = PASSO_VERTICAL * i;
            const t = tom(i, n);
            const largura = 470 - 66 - 2 * o;
            const maxChars = Math.floor((largura - 40) / (compacto ? 8.6 : 7.2));
            const taxa = taxas[i];
            return (
              <g key={e.id} className="funil-sobe" style={{ animationDelay: `${(0.09 * i).toFixed(2)}s` }}>
                <g className="funil-flutua" style={{ animationDelay: `${(1.1 + 0.35 * i).toFixed(2)}s` }}>
                  <path d={corpo(o, y)} strokeWidth="1.2" style={{ fill: `var(--bandeja-${t}-frente)`, stroke: `var(--bandeja-${t}-borda)` }} />
                  <path d={corpo(o, y)} fill={`url(#brilho-${id})`} />
                  <path d={tampa(o, y)} strokeWidth="1.2" style={{ fill: `var(--bandeja-${t}-tampa)`, stroke: `var(--bandeja-${t}-borda)` }} />
                  <path d={oco(o, y)} style={{ fill: `var(--bandeja-${t}-oco)` }} />
                  <text x={f(100 + o)} y={compacto ? 41 + y : 42 + y} fontSize={fRotulo} fontWeight="700" opacity=".85" style={{ fill: `var(--bandeja-${t}-texto)` }}>
                    {cortar(e.nome, maxChars)}
                  </text>
                  <text x={f(100 + o)} y={compacto ? 69 + y : 66 + y} fontSize={fNumero} fontWeight="700" style={{ fill: `var(--bandeja-${t}-texto)` }} className="tabular-nums">
                    {numero(e.entrou)}
                    {i > 0 && taxa !== null && (
                      <tspan fontSize={fPct} fontWeight="700" opacity=".8">
                        {' '}({pct1(taxa)})
                      </tspan>
                    )}
                  </text>
                </g>
              </g>
            );
          })}
        </g>
        {!compacto &&
          b.map((_, i) => (
            <text key={i} x="40" y={54 + PASSO_VERTICAL * i} textAnchor="end" fontSize="12" fontWeight="700" style={{ fill: 'var(--text-muted)' }}>
              Etapa {i + 1}
            </text>
          ))}
        {!compacto &&
          caixas.map((c, k) => (
            <g key={c.titulo} className="funil-chamada" style={{ animationDelay: `${(1.16 + 0.16 * k).toFixed(2)}s` }}>
              <line x1={f(c.x1)} x2="496" y1={c.cy} y2={c.cy} strokeDasharray="2 3" style={{ stroke: 'var(--text-faint)' }} />
              <circle className="funil-pulso" cx={f(c.x1)} cy={c.cy} r="4" style={{ fill: 'var(--primary)' }} />
              <rect x="500" y={f(c.y)} width="162" height={c.h} rx="12" filter={`url(#sombra-chamada-${id})`} style={{ fill: 'var(--surface)', stroke: 'var(--glass-border)' }} />
              <text x="512" y={f(c.y + 20)} fontSize="12.5" fontWeight="700" style={{ fill: 'var(--text)' }}>
                {c.titulo}
              </text>
              {c.linhas.map((l, j) => (
                <text key={j} x="512" y={f(c.y + 35 + 15 * j)} fontSize="11.5" style={{ fill: 'var(--text-muted)' }}>
                  {l}
                </text>
              ))}
            </g>
          ))}
      </svg>
      {compacto && caixas.length > 0 && (
        <ul className="mt-3 flex flex-col gap-2">
          {caixas.map((c) => (
            <li key={c.titulo} className="flex items-start gap-2.5 rounded-tile border border-[color:var(--glass-border)] bg-surface px-3 py-2.5 text-small">
              <span aria-hidden="true" className="mt-1 size-2 shrink-0 rounded-full bg-primary" />
              <span>
                <b className="block text-body-strong font-bold text-text">{c.titulo}</b>
                <span className="text-text-muted">{c.linhas.join(' ')}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function FunilDeConversao({ estado, conversao, empresaToda }: { estado: EstadoDoFunil; conversao: string | null; empresaToda: boolean }) {
  const corpoFixo = 'min-h-[300px] sm:h-[430px]';
  const vazio =
    estado.st === 'pronto' && (bandejasDoFunil(estado.etapas).length === 0 || bandejasDoFunil(estado.etapas).every((e) => e.entrou === 0));
  // F204: sem funil (alguma etapa com mais entradas que a anterior), o subtítulo diz o que é.
  const soEntradas = estado.st === 'pronto' && !vazio && !ehFunil(bandejasDoFunil(estado.etapas));
  return (
    <Bloco
      rotulo="Funil de conversão"
      className="h-full"
      titulo={
        <span className="inline-flex items-center gap-2.5">
          <span aria-hidden="true" className="flex size-[30px] items-center justify-center rounded-[9px] bg-primary-soft text-primary-text">
            <Filter className="size-4" />
          </span>
          Funil de conversão
        </span>
      }
      sub={
        <span className="inline-flex flex-wrap items-center gap-2">
          {soEntradas ? 'entradas por etapa no período' : 'quem entrou no período'}
          {empresaToda && <span className="inline-flex h-5 items-center rounded-full bg-primary-soft px-2 text-small font-bold text-primary-text">Empresa toda</span>}
        </span>
      }
      extra={
        <Link to="/pipeline" className="rounded-sm text-body font-bold text-primary-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:py-2.5">
          Abrir pipeline →
        </Link>
      }
    >
      <div className="mt-3.5 flex flex-1 flex-col">
        {estado.st === 'pronto' && !vazio ? (
          <div className="flex min-h-[300px] flex-1 items-center justify-center sm:h-[430px] sm:flex-none">
            <Bandejas etapas={estado.etapas} />
          </div>
        ) : estado.st === 'pronto' ? (
          <p className={`flex items-center justify-center text-center text-body text-text-muted ${corpoFixo}`}>Ninguém entrou no funil neste período.</p>
        ) : estado.st === 'erro' ? (
          <ErroDoBloco tentarDeNovo={estado.tentarDeNovo} className={corpoFixo} />
        ) : (
          <Esqueleto className={`${corpoFixo} w-full ${estado.st === 'sem-fuso' ? 'animate-none' : ''}`} />
        )}
      </div>
      {estado.st === 'pronto' && (
        <div className="mt-3.5 flex flex-wrap gap-[18px] border-t border-divisor pt-3 text-body text-text-muted">
          {conversao !== null && (
            <span>
              Conversão total <b className="font-bold tabular-nums text-text">{conversao}</b>
            </span>
          )}
          <span>
            Perdidos no período <b className="font-bold tabular-nums text-danger">{numero(perdidosDoFunil(estado.etapas))}</b>
          </span>
        </div>
      )}
    </Bloco>
  );
}
