import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { getActiveTenantId } from '@/lib/activeTenant';
import { CARDS_POR_VEZ, ehRecusaDePermissao, FRASES_DO_NOVO, janelaDoPeriodo, type NovoNegocio, type Periodo } from '@/lib/pipeline';
import { api, assinarPipeline, diaNoFuso, lerPaginasDoQuadro, lerQuadroInicial, lerResumoDoQuadro, moverNegocio, somaDias, type FiltrosDoQuadro, type ResumoDoQuadro } from '@/services/api';
import type { ItemDaVenda } from '@/lib/vendaComProdutos';
import { criarContatoDoNegocio, criarNegocioDoContato, editarNegocio, fecharNegocio, lerNegocioDoContato, telefoneJaExiste, transferirResponsavel, type CamposDoNegocio, type NegocioGravado } from '@/services/frente/pipeline';
import type { Deal, KanbanColumn, TeamMember } from '@/types';

export type Falha = { ok: false; permissao: boolean; erro: unknown };
/** Recusa de uma RPC (move_deal_stage, close_deal): a tela mostra a frase fixa do código
 *  (`codigoDaRecusa`), nunca o texto. */
export type FalhaDaRpc = { ok: false; permissao: boolean; erro: { code?: string; message?: string } };
export type Resultado = { ok: true } | Falha;
/** F183 e F184 · Edição do painel: o que o banco aceitou, a resposta descartada (troca de
 *  empresa) ou a falha. */
export type Edicao = { ok: true; gravado: NegocioGravado } | { ok: false; descartada: true } | Falha;
/** F185 · Novo negócio: criado; nada salvo (o modal fica aberto); salvo pela metade (o modal
 *  fecha e o funil é relido); ou a resposta de outra empresa, descartada. */
export type ResultadoDoNovo = { ok: true } | { ok: false; salvo: boolean; frase: string } | { ok: false; descartada: true };

const falhou = (erro: unknown): Resultado => ({ ok: false, permissao: ehRecusaDePermissao(erro), erro });

// Filtro de responsável igual ao do Kanban.tsx da origin/main: 'all', 'none' ou o id de
// um team_member, salvo POR EMPRESA (mesma chave da main: quem já tinha escolhido no
// antigo continua com a escolha). Não é controle de acesso: quem o agent vê é a RLS
// repetida na `pipeline_filtrados`.
export const RESPONSAVEL_TODOS = 'all';
export const RESPONSAVEL_SEM = 'none';
const chaveDoResponsavel = (empresa: string) => `nexo.kanban.owner_filter:${empresa}`;

type Estado = 'carregando' | 'erro' | 'pronto';

/** Move um negócio de etapa nos totais do resumo (otimista; desfaz trocando de/para). */
function moverNoResumo(r: ResumoDoQuadro | null, de: string, para: string, valor: number): ResumoDoQuadro | null {
  if (!r || de === para) return r;
  const etapas = { ...r.etapas };
  const a = etapas[de] ?? { negocios: 0, valor: 0 };
  const b = etapas[para] ?? { negocios: 0, valor: 0 };
  etapas[de] = { negocios: Math.max(0, a.negocios - 1), valor: a.valor - valor };
  etapas[para] = { negocios: b.negocios + 1, valor: b.valor + valor };
  return { ...r, etapas };
}

// docs/03-FLUXO.md §7 (D24.1, D24.2a e D24.2b): etapas, fuso e equipe numa carga; o
// quadro lê PAGINADO no banco (F58): totais pela `pipeline_resumo` e cards pela
// `pipeline_lista`, 30 por etapa e "Ver mais", com busca, responsável e período como
// parâmetro (os dois usam a mesma regra no banco, então a contagem da etapa é a dos
// cards). Resposta de uma carga antiga (outros filtros, outra empresa) é descartada pela
// geração. Mover e renomear são otimistas (voltam se o banco recusar).
export function usePipeline(pedido: { busca: string; periodo: Periodo }) {
  const { tenant } = useAuth();
  const empresa = tenant?.tenantId ?? null;
  const [base, setBase] = useState<Estado>('carregando');
  const [quadro, setQuadro] = useState<Estado>('carregando');
  const [tentativa, setTentativa] = useState(0);
  const [etapas, setEtapas] = useState<KanbanColumn[]>([]);
  const [equipe, setEquipe] = useState<TeamMember[]>([]);
  // Fuso da config da empresa (nunca o do navegador). F54 (D23.2b): sem ele (`null`) ou com
  // a leitura falhando (`fusoFalhou`), nenhuma data é calculada e o período fica "todo".
  const [fuso, setFuso] = useState<string | null>(null);
  const [fusoFalhou, setFusoFalhou] = useState(false);
  const [negocios, setNegocios] = useState<Deal[]>([]);
  const [resumo, setResumo] = useState<ResumoDoQuadro | null>(null);
  const [maisEm, setMaisEm] = useState<string | null>(null);
  const [responsavelSalvo, setResponsavelSalvo] = useState<string>(RESPONSAVEL_TODOS);
  // #35 (PORT-A2, e89): filtro por anúncio (opaco). Não fica salvo: F5 volta a "Todos".
  const [anuncio, setAnuncio] = useState<string | null>(null);
  const negociosRef = useRef(negocios);
  negociosRef.current = negocios;

  useEffect(() => {
    let vivo = true;
    setBase('carregando');
    setQuadro('carregando');
    if (!empresa) return;
    // R1: o fuso pelo `fetchTenantTimezone` da main (só `nina_settings_public`). A equipe
    // é a do `fetchTeam` (já filtrada por `tenant_id`), só para as opções do filtro.
    Promise.all([
      api.fetchPipelineStages().then((c) => c, () => null),
      api.fetchTenantTimezone(empresa).then((t) => ({ tz: t || null }), () => 'erro' as const),
      api.fetchTeam().then((t) => t, () => [] as TeamMember[]),
    ]).then(([colunas, tz, time]) => {
      if (!vivo) return;
      if (!colunas) return setBase('erro');
      setEtapas(colunas);
      setEquipe(time);
      setFuso(tz === 'erro' ? null : tz.tz);
      setFusoFalhou(tz === 'erro');
      setBase('pronto');
    });
    return () => {
      vivo = false;
    };
  }, [empresa, tentativa]);

  // O filtro salvo é relido a cada troca de empresa (Kanban.tsx da main).
  useEffect(() => {
    let salvo: string | null = null;
    try {
      if (empresa) salvo = localStorage.getItem(chaveDoResponsavel(empresa));
    } catch {
      /* armazenamento bloqueado: "Todos" */
    }
    setResponsavelSalvo(salvo ?? RESPONSAVEL_TODOS);
  }, [empresa]);
  const escolherResponsavel = useCallback(
    (valor: string) => {
      setResponsavelSalvo(valor);
      try {
        if (empresa) localStorage.setItem(chaveDoResponsavel(empresa), valor);
      } catch {
        /* fica só nesta visita */
      }
    },
    [empresa],
  );
  // Quem não tem nome fica fora das opções (os negócios dele continuam em "Todos"). Filtro
  // salvo de quem saiu da equipe vale como "Todos", sem reescrever o salvo (como a main).
  const opcoesDeResponsavel = useMemo(() => equipe.filter((m) => !!m.name?.trim()), [equipe]);
  // #15 (PORT-A2, passo 1 "responsavel"): o seletor que ESCOLHE o responsável do negócio
  // (gaveta e Novo negócio) só com ativos — igual a `soAtivos` da main, sem ler a equipe de
  // novo. `opcoesDeResponsavel` segue servindo o filtro "ver por responsável" (que pode
  // filtrar por quem já saiu). O dono atual desativado continua pelo "Fora da equipe"
  // já existente em DrawerDoNegocio.tsx (negocio.ownerId fora da lista).
  const responsaveisAtivos = useMemo(() => opcoesDeResponsavel.filter((m) => m.status === 'active'), [opcoesDeResponsavel]);
  const responsavel =
    responsavelSalvo === RESPONSAVEL_TODOS || responsavelSalvo === RESPONSAVEL_SEM || opcoesDeResponsavel.some((m) => m.id === responsavelSalvo)
      ? responsavelSalvo
      : RESPONSAVEL_TODOS;

  // #35 (PORT-A2, e89): janela do período, separada da `chave` porque o `FiltroDeAnuncio`
  // também precisa dela (as opções são do mesmo período do quadro).
  const janela = useMemo(
    () => (base !== 'pronto' ? { from: null, to: null } : janelaDoPeriodo(pedido.periodo, fuso ? diaNoFuso(fuso) : null, somaDias)),
    [base, fuso, pedido.periodo],
  );
  const chave = useMemo(() => {
    if (base !== 'pronto') return null;
    const f: FiltrosDoQuadro = {
      busca: pedido.busca.trim() || null,
      ownerId: responsavel === RESPONSAVEL_TODOS || responsavel === RESPONSAVEL_SEM ? null : responsavel,
      semDono: responsavel === RESPONSAVEL_SEM,
      from: janela.from,
      to: janela.to,
      anuncio,
    };
    return JSON.stringify(f);
  }, [base, janela, pedido.busca, responsavel, anuncio]);
  const idsDasEtapas = etapas.map((e) => e.id).join(',');

  const geracao = useRef(0);
  /** Lê resumo e cards. `manter`: relê o tanto que já estava aberto em cada etapa, sem
   *  trocar a tela pelo carregando (depois de ganho, perdido ou reabrir). */
  const carregarQuadro = useCallback(
    async (manter: boolean): Promise<boolean> => {
      if (!chave) return false;
      const f = JSON.parse(chave) as FiltrosDoQuadro;
      const g = ++geracao.current;
      const abertos = (id: string) => negociosRef.current.filter((n) => n.stageId === id).length;
      const pedidos = idsDasEtapas
        .split(',')
        .filter(Boolean)
        .map((id) => ({ stageId: id, offset: 0, limit: Math.min(200, Math.max(CARDS_POR_VEZ, manter ? abertos(id) : 0)) }));
      if (!manter) setQuadro('carregando');
      // #4 (PORT-A2, e51 rodada 3): carga FRESCA (abertura/troca de filtro) tenta a
      // `pipeline_inicial` numa chamada; "manter" (reabrir com o tanto que já estava aberto)
      // segue pelo caminho de sempre, porque a inicial só traz a 1ª página de cada etapa.
      if (!manter) {
        const inicial = await lerQuadroInicial(f);
        if (g !== geracao.current) return false;
        if (inicial.ok) {
          setResumo(inicial.resumo);
          setNegocios(inicial.negocios);
          setQuadro('pronto');
          return true;
        }
      }
      const [r, l] = await Promise.all([lerResumoDoQuadro(f), lerPaginasDoQuadro(f, pedidos)]);
      if (g !== geracao.current) return false;
      if (!r.ok || !l.ok) {
        // Releitura que falhou deixa o quadro como estava (a ação já deu certo).
        if (!manter) setQuadro('erro');
        return false;
      }
      setResumo(r.resumo);
      setNegocios(l.negocios);
      setQuadro('pronto');
      return true;
    },
    [chave, idsDasEtapas],
  );

  useEffect(() => {
    void carregarQuadro(false);
  }, [carregarQuadro]);

  // #27 · igual ao canal de `deals` do Kanban.tsx da origin/main (e65): rajada de eventos
  // debounçada e, se o canal cair e voltar, UMA releitura (sem polling de reserva — o
  // quadro não tem conversa aberta para justificar o polling do Atendimento).
  const carregarQuadroRef = useRef(carregarQuadro);
  carregarQuadroRef.current = carregarQuadro;
  useEffect(() => {
    if (!empresa) return;
    let cancelado = false;
    let recarregar: ReturnType<typeof setTimeout> | undefined;
    const assinatura = assinarPipeline({
      aoMudar: () => {
        if (cancelado) return;
        clearTimeout(recarregar);
        recarregar = setTimeout(() => {
          if (!cancelado) void carregarQuadroRef.current(true);
        }, 1500);
      },
      aoCanal: (estado) => {
        if (estado === 'conectado' && !cancelado) void carregarQuadroRef.current(true);
      },
    });
    return () => {
      cancelado = true;
      clearTimeout(recarregar);
      if (assinatura.ok) assinatura.cancelar();
    };
  }, [empresa]);

  /** Próxima página de uma etapa (30), do ponto em que a etapa está. */
  const verMais = useCallback(
    async (stageId: string): Promise<boolean> => {
      if (!chave) return false;
      const g = geracao.current;
      const ja = negociosRef.current.filter((n) => n.stageId === stageId).length;
      setMaisEm(stageId);
      const r = await lerPaginasDoQuadro(JSON.parse(chave) as FiltrosDoQuadro, [{ stageId, offset: ja, limit: CARDS_POR_VEZ }]);
      setMaisEm((m) => (m === stageId ? null : m));
      if (g !== geracao.current) return true;
      if (!r.ok) return false;
      setNegocios((lista) => {
        const ids = new Set(lista.map((d) => d.id));
        return [...lista, ...r.negocios.filter((d) => !ids.has(d.id))];
      });
      return true;
    },
    [chave],
  );

  /** Só os totais, sem mexer nos cards (depois de mudar o valor de um negócio). */
  const relerResumo = useCallback(async () => {
    if (!chave) return;
    const g = geracao.current;
    const r = await lerResumoDoQuadro(JSON.parse(chave) as FiltrosDoQuadro);
    if (r.ok && g === geracao.current) setResumo(r.resumo);
  }, [chave]);

  const mover = useCallback(async (dealId: string, stageId: string): Promise<Resultado> => {
    const antes = negociosRef.current.find((d) => d.id === dealId);
    if (!antes) return { ok: true };
    const de = antes.stageId ?? '';
    setNegocios((lista) => lista.map((d) => (d.id === dealId ? { ...d, stageId, stageEnteredAt: new Date().toISOString() } : d)));
    setResumo((r) => moverNoResumo(r, de, stageId, antes.value));
    const r = await moverNegocio(dealId, stageId);
    if ('error' in r) {
      setNegocios((lista) => lista.map((d) => (d.id === dealId ? antes : d)));
      setResumo((x) => moverNoResumo(x, stageId, de, antes.value));
      return { ok: false, permissao: r.error === 'forbidden', erro: { code: r.error === 'forbidden' ? '42501' : undefined, message: r.message } } as FalhaDaRpc;
    }
    if (r.entrouEm) setNegocios((lista) => lista.map((d) => (d.id === dealId ? { ...d, stageEnteredAt: r.entrouEm ?? d.stageEnteredAt } : d)));
    return { ok: true };
  }, []);

  const renomear = useCallback(async (stageId: string, titulo: string): Promise<Resultado> => {
    let antes = '';
    setEtapas((lista) =>
      lista.map((e) => {
        if (e.id !== stageId) return e;
        antes = e.title;
        return { ...e, title: titulo };
      }),
    );
    try {
      await api.updatePipelineStage(stageId, { title: titulo });
      return { ok: true };
    } catch (e) {
      setEtapas((lista) => lista.map((x) => (x.id === stageId ? { ...x, title: antes } : x)));
      return falhou(e);
    }
  }, []);

  // F129 · Ganho (valor + produtos vendidos) e Perdido (motivo) pela `fecharNegocio`, o envelope
  // da `close_deal`. Sem otimismo: o card só muda quando o banco confirmar (o quadro é relido).
  const fechar = useCallback(
    async (dealId: string, fechamento: { ganho: true; valor: number; itens: ItemDaVenda[] } | { ganho: false; motivoId: string }): Promise<Resultado> => {
      const r = await fecharNegocio(empresa ?? '', dealId, fechamento);
      if ('codigo' in r) return { ok: false, permissao: r.codigo === 'papel_negado', erro: { codigo: r.codigo } };
      // O negócio aparece onde o banco o pôs, com os totais de novo.
      await carregarQuadro(true);
      return { ok: true };
    },
    [carregarQuadro, empresa],
  );

  /** D24.2b · reabrir negócio de Ganho ou Perdido: a `move_deal_stage` limpa ganho, perda e
   *  motivo (contrato §4.3). Sem otimismo: o card muda de coluna e os totais mudam, então
   *  o quadro é relido como depois de ganhar ou perder. */
  const reabrir = useCallback(
    async (dealId: string, stageId: string): Promise<Resultado> => {
      const r = await moverNegocio(dealId, stageId);
      if ('error' in r) {
        return { ok: false, permissao: r.error === 'forbidden', erro: { code: r.error === 'forbidden' ? '42501' : undefined, message: r.message } } as FalhaDaRpc;
      }
      await carregarQuadro(true);
      return { ok: true };
    },
    [carregarQuadro],
  );

  /** Valor editado no drawer, pelo `updateDeal` (o mesmo do antigo). Recusa: o valor volta. */
  const mudarValor = useCallback(
    async (dealId: string, valor: number | null): Promise<Resultado> => {
      const antes = negociosRef.current.find((d) => d.id === dealId);
      setNegocios((lista) => lista.map((d) => (d.id === dealId ? { ...d, value: valor ?? 0 } : d)));
      try {
        // A coluna aceita nulo ("sem valor"); a assinatura do updateDeal diz number.
        const gravado = await api.updateDeal(dealId, { value: valor as number });
        setNegocios((lista) => lista.map((d) => (d.id === dealId ? { ...d, value: Number(gravado.value) || 0 } : d)));
        void relerResumo();
        return { ok: true };
      } catch (e) {
        if (antes) setNegocios((lista) => lista.map((d) => (d.id === dealId ? antes : d)));
        return falhou(e);
      }
    },
    [relerResumo],
  );

  /** F183 e F184 · Campos editados no painel, pelo `updateDeal` (`editarNegocio`). Sem
   *  otimismo: o card fica com o que o banco aceitou. A resposta que chega depois da troca de
   *  empresa é descartada (CX1511), pela empresa ATIVA, não pela deste componente: para owner e
   *  admin a troca remonta a área logada (GuardaOnboarding), e a instância antiga nunca vê a
   *  empresa nova. Mudou o responsável: o quadro é relido (o filtro de
   *  responsável e o "sem responsável" do resumo dependem dele). */
  const editar = useCallback(
    async (dealId: string, campos: CamposDoNegocio): Promise<Edicao> => {
      const deQuem = empresa ?? '';
      const r = await editarNegocio(deQuem, dealId, campos);
      if (getActiveTenantId() !== deQuem) return { ok: false, descartada: true };
      if ('codigo' in r) return { ok: false, permissao: r.codigo === 'papel_negado', erro: { codigo: r.codigo } };
      const g = r.gravado;
      setNegocios((lista) =>
        lista.map((d) =>
          d.id !== dealId
            ? d
            : {
                ...d,
                title: g.title,
                // Como o quadro monta a "empresa" (api.ts:1078): sem empresa, o nome do contato.
                company: g.company || d.contactName || 'Sem empresa',
                priority: g.priority,
                tags: g.tags,
                ownerId: g.ownerId,
                ownerName: g.ownerId === d.ownerId ? d.ownerName : g.ownerId ? equipe.find((m) => m.id === g.ownerId)?.name : undefined,
              },
        ),
      );
      if ('owner_id' in campos) void carregarQuadro(true);
      return r;
    },
    [empresa, equipe, carregarQuadro],
  );

  /** F184 · Trocar o responsável, como o EditDealModal.tsx:100-112 da origin/main: com conversa,
   *  pela `transfer_conversation` (conversa e negócios do contato juntos), e o quadro é relido;
   *  sem conversa, pelo `updateDeal`. */
  const trocarResponsavel = useCallback(
    async (deal: Deal, memberId: string | null): Promise<Edicao | { ok: true; transferido: true }> => {
      if (!deal.conversationId) return editar(deal.id, { owner_id: memberId });
      const deQuem = empresa ?? '';
      const r = await transferirResponsavel(deQuem, deal.conversationId, memberId);
      if (getActiveTenantId() !== deQuem) return { ok: false, descartada: true };
      if ('codigo' in r) return { ok: false, permissao: r.codigo === 'papel_negado', erro: { codigo: r.codigo } };
      await carregarQuadro(true);
      return { ok: true, transferido: true };
    },
    [editar, empresa, carregarQuadro],
  );

  /** F185 · "Novo negócio" (CreateDealModal.tsx da origin/main), sem apagar negócio: confere o
   *  telefone na empresa, cria o contato, completa o negócio que o gatilho
   *  `auto_create_deal_on_contact` criou (dados e, se preciso, a primeira etapa aberta pela
   *  `move_deal_stage`) e só cria o negócio se o gatilho não criou nenhum. Falha no meio: a frase
   *  diz o que ficou salvo. Depois de salvar qualquer coisa, o funil é relido (o card aparece na
   *  coluna sem recarregar a página). */
  const criar = useCallback(
    async (novo: NovoNegocio, etapa: { id: string; title: string }, userId: string | null): Promise<ResultadoDoNovo> => {
      const deQuem = empresa ?? '';
      const outra = () => getActiveTenantId() !== deQuem;
      const descartada = { ok: false, descartada: true } as const;
      const nadaSalvo = (codigo: string) => ({
        ok: false as const,
        salvo: false,
        frase: codigo === 'telefone_repetido' ? FRASES_DO_NOVO.telefoneRepetido : codigo === 'papel_negado' ? FRASES_DO_NOVO.semPermissao : FRASES_DO_NOVO.nadaSalvo,
      });

      const tel = await telefoneJaExiste(deQuem, novo.telefone);
      if (outra()) return descartada;
      if ('codigo' in tel) return nadaSalvo(tel.codigo);
      if (tel.existe) return nadaSalvo('telefone_repetido');
      const contato = await criarContatoDoNegocio(deQuem, { nome: novo.nome, telefone: novo.telefone, email: novo.email, userId });
      if (outra()) return descartada;
      if ('codigo' in contato) return nadaSalvo(contato.codigo);

      // Daqui em diante o contato existe: nunca se apaga nada; a frase diz o que ficou.
      let frase: string | null = null;
      const lido = await lerNegocioDoContato(deQuem, contato.contactId);
      if ('codigo' in lido) frase = FRASES_DO_NOVO.semConferir(novo.nome);
      else if (lido.negocio) {
        const campos: CamposDoNegocio = { title: novo.titulo, company: novo.empresa, value: novo.valor, priority: novo.prioridade, tags: novo.tags, owner_id: novo.responsavelId };
        const editado = await editarNegocio(deQuem, lido.negocio.id, campos);
        if ('codigo' in editado) frase = FRASES_DO_NOVO.incompleto(novo.nome);
        else if (lido.negocio.stageId !== etapa.id) {
          const movido = await moverNegocio(lido.negocio.id, etapa.id);
          if ('error' in movido) frase = FRASES_DO_NOVO.foraDaEtapa(novo.nome, etapas.find((e) => e.id === lido.negocio?.stageId)?.title ?? 'outra etapa');
        }
      } else {
        const criado = await criarNegocioDoContato(deQuem, {
          contactId: contato.contactId,
          stageId: etapa.id,
          titulo: novo.titulo,
          empresa: novo.empresa,
          valor: novo.valor,
          prioridade: novo.prioridade,
          responsavelId: novo.responsavelId,
          tags: novo.tags,
        });
        if ('codigo' in criado) frase = FRASES_DO_NOVO.semNegocio(novo.nome);
      }
      if (outra()) return descartada;
      await carregarQuadro(true);
      return frase ? { ok: false, salvo: true, frase } : { ok: true };
    },
    [empresa, etapas, carregarQuadro],
  );

  const carga: Estado = base === 'erro' || quadro === 'erro' ? 'erro' : base === 'pronto' && quadro === 'pronto' ? 'pronto' : 'carregando';
  return {
    carga,
    tentarDeNovo: () => setTentativa((n) => n + 1),
    etapas,
    negocios,
    resumo,
    fuso,
    fusoFalhou,
    responsavel,
    opcoesDeResponsavel,
    responsaveisAtivos,
    escolherResponsavel,
    anuncio,
    escolherAnuncio: setAnuncio,
    janela,
    verMais,
    maisEm,
    mover,
    renomear,
    fechar,
    reabrir,
    mudarValor,
    editar,
    trocarResponsavel,
    criar,
    recarregar: () => carregarQuadro(true),
  };
}
