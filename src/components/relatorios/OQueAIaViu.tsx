import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { MessageSquare, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { DIAS_INSIGHTS, type DiasInsights, type InsightCard, type RelatorioInsights } from '@/lib/insights';
import { avisoDoRelatorio, dataCurta, mensagemDoGerar, momentoNoFuso, ROTULO_CONFIANCA, ROTULO_PERGUNTA, textoBase } from '@/lib/relatoriosNaTela';
import { guardarDaEmpresa, lerDaEmpresa, type DaEmpresa } from '@/lib/porEmpresa';
import { gerarAnaliseDaIa, lerAnalisesDaIa, lerConversasDaAnalise } from '@/services/frente/relatorios';
import type { ConversaDoInsight } from '@/services/api';

const CARTAO = 'flex flex-col gap-3 rounded-panel border border-border bg-surface p-4 shadow-card';
const LINK = 'self-start rounded-sm text-small font-bold text-primary-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:py-2';

// "O que a IA viu" (src/pages/Relatorios.tsx:96-237 da origin/main), só para owner e admin
// (`ai_insights` tem RLS só deles; a tela só esconde o bloco dos outros). O último relatório, o
// período da análise (7, 30 ou 90 dias) e "Gerar agora" (Edge `insights-generate`), que só roda
// no clique — nunca ao abrir a tela. Enquanto gera, "Gerando…"; a falha diz o motivo pelas
// frases da main (`mensagemDoGerar`). Cada achado: título e ação; "Ver mais" com a pergunta, o
// achado, a confiança e "Ver conversas" (que abre a conversa no Atendimento).
export default function OQueAIaViu({ fuso }: { fuso: string }) {
  const { tenant } = useAuth();
  const empresa = tenant?.tenantId ?? '';
  const ativa = useRef(empresa);
  ativa.current = empresa;
  const [lido, setLido] = useState<DaEmpresa<{ st: 'carregando' } | { st: 'erro' } | { st: 'pronto'; relatorio: RelatorioInsights | null }> | null>(null);
  const [dias, setDias] = useState<DiasInsights>(30);
  const [gerando, setGerando] = useState<DaEmpresa<true> | null>(null);
  const [aviso, setAviso] = useState<DaEmpresa<string> | null>(null);
  const [recarga, setRecarga] = useState(0);

  useEffect(() => {
    const deQuem = empresa;
    let vivo = true;
    setLido((g) => (g?.empresa === deQuem && g.valor.st === 'pronto' ? g : { empresa: deQuem, valor: { st: 'carregando' } }));
    void lerAnalisesDaIa().then((r) => {
      if (!vivo) return;
      setLido((g) => guardarDaEmpresa(g, { empresa: deQuem, valor: 'error' in r ? { st: 'erro' } : { st: 'pronto', relatorio: r.relatorios[0] ?? null } }, ativa.current));
    });
    return () => {
      vivo = false;
    };
  }, [empresa, recarga]);

  const gerar = useCallback(async () => {
    const deQuem = ativa.current;
    setGerando({ empresa: deQuem, valor: true });
    setAviso(null);
    const r = await gerarAnaliseDaIa(dias);
    setGerando(null);
    if (deQuem !== ativa.current) return;
    if ('codigo' in r) {
      setAviso({ empresa: deQuem, valor: mensagemDoGerar(r.codigo) });
      if (r.codigo === 'timeout') setRecarga((n) => n + 1);
      return;
    }
    setRecarga((n) => n + 1);
  }, [dias]);

  const carga = lerDaEmpresa(lido, empresa, { st: 'carregando' } as const);
  const emGeracao = lerDaEmpresa(gerando, empresa, null) === true;
  const mensagem = lerDaEmpresa<string | null>(aviso, empresa, null);
  const atual = carga.st === 'pronto' ? carga.relatorio : null;
  const avisoAtual = atual ? avisoDoRelatorio(atual) : null;

  return (
    <section aria-labelledby="rel-ia-titulo" className={CARTAO}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="rel-ia-titulo" className="flex-1 text-body-strong text-text">
          O que a IA viu
        </h2>
        <select
          aria-label="Período da análise"
          value={dias}
          onChange={(e) => setDias(Number(e.target.value) as DiasInsights)}
          className="h-9 rounded-control border border-border bg-field px-2 text-small text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
        >
          {DIAS_INSIGHTS.map((d) => (
            <option key={d} value={d}>
              {d} dias
            </option>
          ))}
        </select>
        <Button type="button" size="sm" variant="secondary" carregando={emGeracao} onClick={() => void gerar()}>
          {!emGeracao && <Sparkles aria-hidden="true" />}
          {emGeracao ? 'Gerando…' : 'Gerar agora'}
        </Button>
      </div>
      <div aria-live="polite" className="empty:hidden">
        {mensagem && (
          <p role="alert" className="text-small text-text">
            {mensagem}
          </p>
        )}
      </div>
      {carga.st === 'carregando' ? (
        <div aria-busy="true" aria-label="Carregando o que a IA viu" className="h-16 animate-pulse rounded-tile bg-field" />
      ) : carga.st === 'erro' ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p className="flex-1 text-body text-text-muted">Não foi possível carregar o que a IA viu.</p>
          <Button type="button" size="sm" variant="secondary" onClick={() => setRecarga((n) => n + 1)}>
            Tentar de novo
          </Button>
        </div>
      ) : !atual ? (
        <p className="text-body text-text-muted">Ainda não há análise. Ela sai toda segunda; use "Gerar agora" para ver antes.</p>
      ) : (
        <>
          <p className="text-small text-text-faint">
            {dataCurta(atual.de)} a {dataCurta(atual.ate)} · gerado em {momentoNoFuso(atual.geradoEm, fuso)}
          </p>
          {avisoAtual ? (
            <p className="text-body text-text-muted">{avisoAtual}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {atual.cards.map((c) => (
                <Achado key={`${atual.id}-${c.pergunta}`} card={c} />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function Achado({ card }: { card: InsightCard }) {
  const { tenant } = useAuth();
  const empresa = tenant?.tenantId ?? '';
  const [completo, setCompleto] = useState(false);
  const [conversas, setConversas] = useState<DaEmpresa<{ st: 'carregando' } | { st: 'erro' } | { st: 'pronto'; lista: ConversaDoInsight[] }> | null>(null);
  const lista = lerDaEmpresa(conversas, empresa, null);
  const verConversas = async () => {
    if (lista && lista.st !== 'erro') return;
    const deQuem = empresa;
    setConversas({ empresa: deQuem, valor: { st: 'carregando' } });
    const r = await lerConversasDaAnalise(card.conversas);
    setConversas((g) => guardarDaEmpresa(g, { empresa: deQuem, valor: 'error' in r ? { st: 'erro' } : { st: 'pronto', lista: r.conversas } }, deQuem));
  };
  return (
    <li className="flex flex-col gap-1.5 py-3">
      <p className="line-clamp-3 text-body text-text">
        <span className="font-bold">{card.titulo}.</span> {card.acao}
      </p>
      {completo && (
        <div className="flex flex-col gap-1.5 pt-1">
          <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-text-faint">{ROTULO_PERGUNTA[card.pergunta]}</span>
          <p className="text-body text-text-muted">{card.achado}</p>
          <p className="text-small text-text-faint">
            {ROTULO_CONFIANCA[card.confianca]} · {textoBase(card.base)}
          </p>
          {card.conversas.length > 0 && (!lista || lista.st !== 'pronto') && (
            <button type="button" onClick={() => void verConversas()} className={LINK}>
              {lista?.st === 'carregando' ? 'Carregando…' : 'Ver conversas'}
            </button>
          )}
          {lista?.st === 'erro' && <p className="text-small text-text-faint">Não foi possível carregar as conversas.</p>}
          {lista?.st === 'pronto' && (
            <ul aria-label="Conversas do achado" className="flex flex-col">
              {lista.lista.length === 0 && <li className="text-small text-text-faint">Essas conversas não estão mais disponíveis.</li>}
              {lista.lista.map((c) => (
                <li key={c.conversationId}>
                  <Link to={`/atendimento/${c.conversationId}`} className="flex items-center gap-2 rounded-control px-1 py-1 text-body text-text hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text">
                    <MessageSquare className="size-3.5 shrink-0 text-text-faint" aria-hidden="true" />
                    <span className="truncate">{c.nome}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <button type="button" onClick={() => setCompleto((v) => !v)} aria-expanded={completo} className={LINK}>
        {completo ? 'Ver menos' : 'Ver mais'}
      </button>
    </li>
  );
}
