import { useCallback, useEffect, useRef, useState } from 'react';
import { getActiveTenantId } from '@/lib/activeTenant';
import type { EtapaDoFunil } from '@/lib/pipeline';
import type { RespostaDoGanho } from '@/lib/valorDoDeal';
import { moverNegocio } from '@/services/api';
import { lerEtapasDaEmpresa, lerNegocioDaConversa, lerTarefasDoNegocio, salvarValorDoNegocio, type NegocioDaConversa } from '@/services/frente/atendimento';
import type { DealActivity } from '@/types';

// A regra da fase, as frases das recusas e o fechamento (com `lib/pipeline` e o histórico que
// ele traz, ~3 KB) só baixam quando a pessoa mexe no negócio: a rota não carrega isso na entrada.
const regraDaFase = () => import('@/lib/faseDoNegocio');
const frasesDoPipeline = () => import('@/lib/pipeline');
const fechamento = () => import('@/services/frente/negocio');

// F155 · O negócio da conversa aberta no painel do contato, como o painel do lead da main
// (ChatInterface.tsx:133-217): o negócio ABERTO mais recente do contato, as etapas da empresa, as
// tarefas dele e o valor. Mudar a etapa segue a MESMA regra do Pipeline (`lib/faseDoNegocio.ts`):
// Ganho abre o modal do valor (com os produtos, se houver catálogo), Perdido abre o motivo,
// nada otimista; depois de mover, ganhar ou perder, o negócio aberto do contato é relido (pode
// ser outro, ou nenhum). Cada leitura guarda a empresa e o contato de quando começou: resposta
// que chega depois de trocar de empresa ou de conversa é descartada.

const NAO_DEU_CERTO = 'Não deu certo. Tente de novo; se continuar, avise a Wolf.';
const SEM_PERMISSAO = 'Você não tem permissão para mexer neste negócio.';

type Carga = 'carregando' | 'pronto' | 'erro';

export function useNegocioDaConversa(empresa: string, contatoId: string | null) {
  const [etapas, setEtapas] = useState<{ empresa: string; lista: EtapaDoFunil[] } | null>(null);
  const [lido, setLido] = useState<{ empresa: string; contato: string; carga: Carga; negocio: NegocioDaConversa | null } | null>(null);
  const [tarefas, setTarefas] = useState<{ negocio: string; lista: DealActivity[] } | null>(null);
  const [catalogo, setCatalogo] = useState<{ empresa: string; tem: boolean } | null>(null);
  const [ganhando, setGanhando] = useState(false);
  const [perdendo, setPerdendo] = useState(false);
  const atual = useRef({ empresa, contatoId });
  atual.current = { empresa, contatoId };
  const vale = (e: string, c: string | null) => atual.current.empresa === e && atual.current.contatoId === c && getActiveTenantId() === e;

  // Troca de empresa ou de conversa: nenhum modal fica aberto para o negócio de antes.
  const [chave, setChave] = useState(`${empresa}|${contatoId}`);
  if (chave !== `${empresa}|${contatoId}`) {
    setChave(`${empresa}|${contatoId}`);
    setGanhando(false);
    setPerdendo(false);
  }

  // As etapas: uma vez por empresa.
  useEffect(() => {
    if (!empresa || !contatoId || etapas?.empresa === empresa) return;
    void lerEtapasDaEmpresa(empresa).then((r) => {
      if (atual.current.empresa === empresa && r.ok) setEtapas({ empresa, lista: r.etapas });
    });
  }, [empresa, contatoId, etapas]);

  const lerNegocio = useCallback((e: string, c: string) => {
    setLido((x) => (x && x.empresa === e && x.contato === c ? { ...x, carga: x.carga === 'pronto' ? 'pronto' : 'carregando' } : { empresa: e, contato: c, carga: 'carregando', negocio: null }));
    void lerNegocioDaConversa(e, c).then((r) => {
      if (!vale(e, c)) return;
      setLido({ empresa: e, contato: c, carga: r.ok ? 'pronto' : 'erro', negocio: r.ok ? r.negocio : null });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!empresa || !contatoId) return;
    lerNegocio(empresa, contatoId);
  }, [empresa, contatoId, lerNegocio]);

  const doContato = lido && lido.empresa === empresa && lido.contato === contatoId ? lido : null;
  // Linha sem id não é negócio (nunca acontece com o banco; com dado torto, a tela não cai).
  const negocio = doContato?.negocio?.id ? doContato.negocio : null;

  const lerTarefas = useCallback((e: string, c: string | null, dealId: string) => {
    void lerTarefasDoNegocio(e, dealId).then((r) => {
      if (vale(e, c) && r.ok) setTarefas({ negocio: dealId, lista: r.tarefas });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const negocioId = negocio?.id ?? null;
  useEffect(() => {
    if (!negocioId) return;
    lerTarefas(empresa, contatoId, negocioId);
  }, [empresa, contatoId, negocioId, lerTarefas]);

  // Produto ativo no catálogo (o Ganho oferece os produtos): uma vez por empresa, quando há negócio.
  useEffect(() => {
    if (!empresa || !negocioId || catalogo?.empresa === empresa) return;
    void fechamento().then(({ temProdutoAtivo }) => temProdutoAtivo(empresa)).then((r) => {
      if (atual.current.empresa === empresa) setCatalogo({ empresa, tem: r.ok && r.tem });
    });
  }, [empresa, negocioId, catalogo]);

  const listaDeEtapas = etapas && etapas.empresa === empresa ? etapas.lista : [];
  const etapaPorId = new Map(listaDeEtapas.map((x) => [x.id, x]));

  const reler = () => {
    if (contatoId) lerNegocio(empresa, contatoId);
  };

  /** O seletor de etapa: Ganho e Perdido abrem o modal; a etapa aberta move pela move_deal_stage
   *  e só depois que o banco confirmar o negócio é relido (nada otimista). */
  const mudarEtapa = async (stageId: string): Promise<string | null> => {
    const destino = etapaPorId.get(stageId);
    if (!negocio || !destino) return null;
    const { destinoDaEtapa, passoDaFase } = await regraDaFase();
    const passo = passoDaFase(etapaPorId.get(negocio.stageId), destinoDaEtapa(destino), etapaPorId);
    if (!passo) return null;
    if ('abrir' in passo) {
      if (passo.abrir === 'ganho') setGanhando(true);
      else setPerdendo(true);
      return null;
    }
    const [e, c] = [empresa, contatoId];
    if (getActiveTenantId() !== e) return NAO_DEU_CERTO;
    const r = await moverNegocio(negocio.id, passo.mover.id);
    if (!vale(e, c)) return null;
    if ('error' in r) {
      const { codigoDaRecusa, fraseDoPipeline } = await frasesDoPipeline();
      return fraseDoPipeline(codigoDaRecusa({ code: r.error === 'forbidden' ? '42501' : undefined, message: r.message }), 'Não deu para mover. Tentar de novo.');
    }
    reler();
    return null;
  };

  /** Ganho (valor + produtos) e Perdido (motivo) pela close_deal; a frase do erro volta ao modal. */
  const fechar = async (pedido: { ganho: true; valor: number; itens: RespostaDoGanho['itens'] } | { ganho: false; motivoId: string }): Promise<string | null> => {
    if (!negocio) return null;
    const [e, c] = [empresa, contatoId];
    const [{ fecharNegocio }, { fraseDoPipeline }] = await Promise.all([fechamento(), frasesDoPipeline()]);
    const r = await fecharNegocio(e, negocio.id, pedido);
    if (!vale(e, c)) return null;
    if ('codigo' in r) return fraseDoPipeline(r.codigo, NAO_DEU_CERTO);
    setGanhando(false);
    setPerdendo(false);
    reler();
    return null;
  };

  /** O valor: só depois que o banco confirmou a linha gravada; recusa como frase fixa. */
  const salvarValor = async (valor: number | null): Promise<{ ok: true; valor: number | null } | { ok: false; frase: string }> => {
    if (!negocio) return { ok: false, frase: NAO_DEU_CERTO };
    const [e, c, dealId] = [empresa, contatoId, negocio.id];
    const r = await salvarValorDoNegocio(e, dealId, valor);
    if ('codigo' in r) return { ok: false, frase: r.codigo === 'sem_permissao' ? SEM_PERMISSAO : 'Não deu para salvar o valor. Tentar de novo.' };
    if (vale(e, c)) setLido((x) => (x && x.negocio?.id === dealId ? { ...x, negocio: { ...x.negocio, value: r.valor } } : x));
    return { ok: true, valor: r.valor };
  };

  return {
    carga: doContato?.carga ?? (contatoId ? 'carregando' : 'pronto'),
    negocio,
    etapas: listaDeEtapas,
    tarefas: negocio?.id && tarefas && tarefas.negocio === negocio.id ? tarefas.lista : [],
    comCatalogo: !!catalogo && catalogo.empresa === empresa && catalogo.tem,
    ganhando: ganhando && !!negocio,
    perdendo: perdendo && !!negocio,
    cancelarGanho: () => setGanhando(false),
    cancelarPerda: () => setPerdendo(false),
    mudarEtapa,
    ganhar: (resposta: RespostaDoGanho) => fechar({ ganho: true, valor: resposta.valor, itens: resposta.itens }),
    perder: (motivoId: string) => fechar({ ganho: false, motivoId }),
    salvarValor,
    relerTarefas: () => negocio && lerTarefas(empresa, contatoId, negocio.id),
    tentarDeNovo: reler,
  };
}
