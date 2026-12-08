import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from '@/lib/avisos';
import { useAuth } from '@/hooks/useAuth';
import {
  casarProvisorias,
  comMaisConversas,
  comPaginaAnterior,
  comPaginaNova,
  comRefrescoDaLista,
  falhaDoEnvio,
  juntarConversas,
  juntarMensagens,
  leituraAindaVale,
  paraAJanela,
  provisoriasPendentes,
  type ChaveDaLeitura,
  type Midia,
  type MensagemNaTela,
  type Pasta,
  type Provisoria,
} from '@/lib/atendimento';
import { useCitacoes } from './useCitacoes';
import { foraDaJanela } from '@/lib/apiOficialNaTela';
import { formatoDoAudio, LIMITE_AUDIO_BYTES, type AnexoValido } from '@/lib/chatMedia';
import { mensagemDaRpc } from '@/lib/mensagemDaRpc';
import { ehRecusaDePermissao } from '@/lib/recusa';
import {
  api,
  assinarAtendimento,
  buscarConversas,
  contarConversasSemResponsavel,
  CONVERSAS_POR_PAGINA,
  fetchConversaPorId,
  fetchOrigemDoContato,
  fetchSemResponsavel,
  MESSAGES_PAGE_SIZE,
  type CanalDoAtendimento,
  type ModeloParaEnviar,
  type OrigemDoContatoLida,
} from '@/services/api';
import { lerApiOficial } from '@/services/frente/atendimento';
import type { DBMessage, TeamMember, UIConversation } from '@/types';

// Igual ao antigo (useConversations.ts:19): consulta de reserva só com o canal caído.
const RESERVA_MS = 120_000;
// Vários eventos seguidos (a mensagem e a conversa mudam juntas) viram uma leitura.
const ESPERA_MS = 400;

type Carga = 'carregando' | 'erro' | 'pronto';
/** A conversa aberta: na tela, ainda lendo, erro de leitura ou sem acesso (não existe ou
 *  a RLS não deixa ver). */
export type CargaDaAberta = 'pronto' | 'carregando' | 'erro' | 'sem-acesso';
const SEM_CONVERSAS: UIConversation[] = [];
const SEM_EQUIPE: TeamMember[] = [];
const SEM_MENSAGENS: DBMessage[] = [];
const SEM_PERMISSAO = 'Você não tem permissão para isso nesta conversa.';
// 42501 da RPC traz o motivo ("papel_negado: …"): `mensagemDaRpc` mostra o texto dela. A
// escrita sem linha (RLS que não deixa ver) não diz nada: vai a frase de permissão.
const textoDaRecusa = (e: unknown, padrao: string) =>
  ehRecusaDePermissao(e) && (e as { code?: string })?.code !== '42501' ? SEM_PERMISSAO : mensagemDaRpc(e, padrao);

/** Uma chamada que espera `ms` e junta as que chegarem nesse meio. */
function useAdiado(fn: () => void, ms: number) {
  const ref = useRef(fn);
  ref.current = fn;
  const t = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(t.current), []);
  return useCallback(() => {
    window.clearTimeout(t.current);
    t.current = window.setTimeout(() => ref.current(), ms);
  }, [ms]);
}

// docs/03-FLUXO.md §6 (D23.1): a lista (as 50 do `fetchConversations`), a equipe (de
// onde sai o próprio id de membro), o nome da IA e o fuso; a conversa aberta com a
// página mais nova de mensagens e as anteriores pelo cursor; tempo real pelo
// `assinarAtendimento` (cada evento só pede uma nova leitura) e consulta a cada 120 s
// enquanto o canal estiver caído. Envio otimista; Assumir igual ao antigo
// (useConversations.ts:539-575). D23.2: a conversa aberta pelo id fora das 50
// (`fetchConversaPorId`), a contagem e a lista própria da pasta "Sem responsável"
// (contrato item 3) e o contato da conversa aberta (apagado e origem, itens 5 e 6).
export function useAtendimento(conversaId: string | null, pasta: Pasta) {
  const { session, tenant } = useAuth();
  const tenantId = tenant?.tenantId ?? null;
  // A empresa de agora, lida depois de cada `await` (D23.1c): resposta que começou em
  // outra empresa é descartada.
  const tenantRef = useRef(tenantId);
  tenantRef.current = tenantId;
  const abertaRef = useRef(conversaId);
  abertaRef.current = conversaId;
  const pastaRef = useRef(pasta);
  pastaRef.current = pasta;
  const agoraEmpresa = (): ChaveDaLeitura => ({ tenant: tenantRef.current });
  const agoraConversa = (): ChaveDaLeitura => ({ tenant: tenantRef.current, conversa: abertaRef.current });

  const [carga, setCarga] = useState<Carga>('carregando');
  const [tentativa, setTentativa] = useState(0);
  // Cada dado guarda a empresa de onde veio: com outra empresa ativa, a tela não mostra
  // nada dele nem por um render (a troca limpa na hora).
  // #10 (PORT-A2, e48): `pagina` é a última carregada (0 = só a primeira, do lerLista
  // normal); `ultimaPaginaCheia` diz se "Carregar mais" ainda pode trazer coisa.
  const [lista, setLista] = useState<{ tenant: string | null; itens: UIConversation[]; pagina: number; ultimaPaginaCheia: boolean }>({
    tenant: null,
    itens: [],
    pagina: 0,
    ultimaPaginaCheia: false,
  });
  const [carregandoMais, setCarregandoMais] = useState(false);
  // #10 (PORT-A2, e48): busca no servidor (`buscarConversas`, 300 ms), separada da lista
  // paginada — sem termo a tela volta pra lista; não fecha a conversa aberta.
  const [resultadoBusca, setResultadoBusca] = useState<{ tenant: string | null; termo: string; carga: Carga; itens: UIConversation[] }>({
    tenant: null,
    termo: '',
    carga: 'pronto',
    itens: [],
  });
  const buscaTimer = useRef<number | undefined>(undefined);
  // F54 (D23.2b): `fuso` é o da config da empresa; sem ele (`null`) ou com a leitura
  // falhando (`fusoFalhou`), nenhuma hora é calculada — nunca um fuso padrão.
  const [doTime, setDoTime] = useState<{ tenant: string | null; equipe: TeamMember[]; nomeDaIa: string; fuso: string | null; fusoFalhou: boolean; apiOficial: boolean }>({
    tenant: null,
    equipe: [],
    nomeDaIa: '',
    fuso: null,
    fusoFalhou: false,
    apiOficial: false,
  });
  const [canal, setCanal] = useState<CanalDoAtendimento>('conectado');
  // D23.2: a conversa aberta pelo id (fora das 50) e a pasta "Sem responsável".
  const [porId, setPorId] = useState<{ tenant: string | null; id: string | null; carga: Carga; conversa: UIConversation | null }>({
    tenant: null,
    id: null,
    carga: 'carregando',
    conversa: null,
  });
  const [contagem, setContagem] = useState<{ tenant: string | null; total: number | null }>({ tenant: null, total: null });
  const [daPasta, setDaPasta] = useState<{ tenant: string | null; carga: Carga; itens: UIConversation[] }>({ tenant: null, carga: 'carregando', itens: [] });
  const porIdRef = useRef(porId);
  porIdRef.current = porId;
  const time = doTime.tenant === tenantId ? doTime : { equipe: SEM_EQUIPE, nomeDaIa: '', fuso: null, fusoFalhou: false, apiOficial: false };
  const { equipe, nomeDaIa, fuso, fusoFalhou, apiOficial } = time;
  const fusoLido = doTime.tenant === tenantId;
  // Mudança otimista (assumir, devolver, transferir, prévia do envio) vale para a
  // conversa onde ela estiver: na lista, na pasta ou aberta pelo id.
  const setConversas = useCallback((f: (l: UIConversation[]) => UIConversation[]) => {
    setLista((x) => ({ ...x, itens: f(x.itens) }));
    setDaPasta((x) => ({ ...x, itens: f(x.itens) }));
    setPorId((x) => (x.conversa ? { ...x, conversa: f([x.conversa])[0] ?? x.conversa } : x));
    setResultadoBusca((x) => ({ ...x, itens: f(x.itens) }));
  }, []);

  // ---------- lista ----------
  // #10 (PORT-A2, e48): sempre a página 0. Silenciosa (realtime, queda do canal, ação
  // própria) SOMA no que o "Carregar mais" já tinha trazido (comRefrescoDaLista), sem
  // perder as páginas carregadas; a inicial/"Tentar de novo" substitui a lista inteira.
  const lerLista = useCallback(async (silenciosa: boolean) => {
    const inicio: ChaveDaLeitura = { tenant: tenantRef.current };
    if (!silenciosa) setCarga('carregando');
    try {
      const itens = await api.fetchConversations(0);
      if (!leituraAindaVale(inicio, { tenant: tenantRef.current })) return;
      setLista((x) =>
        silenciosa && x.tenant === inicio.tenant
          ? { ...x, itens: comRefrescoDaLista(x.itens, itens) }
          : { tenant: inicio.tenant, itens, pagina: 0, ultimaPaginaCheia: itens.length === CONVERSAS_POR_PAGINA },
      );
      setCarga('pronto');
    } catch (e) {
      console.error('[Atendimento] lista não carregou', { code: (e as { code?: string } | null)?.code });
      if (!silenciosa && leituraAindaVale(inicio, { tenant: tenantRef.current })) setCarga('erro');
    }
  }, []);

  /** #10 (PORT-A2, e48): "Carregar mais conversas" (botão e rolagem até o fim) — soma
   *  páginas sem repetir (comMaisConversas). */
  const carregarMaisConversas = useCallback(async () => {
    if (lista.tenant !== tenantRef.current || carregandoMais || !lista.ultimaPaginaCheia) return;
    const prox = lista.pagina + 1;
    const inicio: ChaveDaLeitura = { tenant: tenantRef.current };
    setCarregandoMais(true);
    try {
      const mais = await api.fetchConversations(prox);
      if (!leituraAindaVale(inicio, { tenant: tenantRef.current })) return;
      setLista((x) => (x.tenant !== inicio.tenant ? x : { tenant: x.tenant, itens: comMaisConversas(x.itens, mais), pagina: prox, ultimaPaginaCheia: mais.length === CONVERSAS_POR_PAGINA }));
    } catch (e) {
      console.error('[Atendimento] mais conversas não carregou', { code: (e as { code?: string } | null)?.code });
    } finally {
      setCarregandoMais(false);
    }
  }, [lista.tenant, lista.pagina, lista.ultimaPaginaCheia, carregandoMais]);

  /** #10 (PORT-A2, e48): busca no servidor, debounçada 300 ms; termo vazio limpa (a tela
   *  volta pra lista paginada). */
  const buscarNaLista = useCallback((termo: string) => {
    window.clearTimeout(buscaTimer.current);
    const inicio: ChaveDaLeitura = { tenant: tenantRef.current };
    if (!termo.trim()) {
      setResultadoBusca({ tenant: inicio.tenant, termo: '', carga: 'pronto', itens: [] });
      return;
    }
    setResultadoBusca((x) => ({ tenant: inicio.tenant, termo, carga: 'carregando', itens: x.tenant === inicio.tenant && x.termo === termo ? x.itens : [] }));
    buscaTimer.current = window.setTimeout(() => {
      void buscarConversas(termo).then((r) => {
        if (!leituraAindaVale(inicio, { tenant: tenantRef.current })) return;
        setResultadoBusca({ tenant: inicio.tenant, termo, carga: r.ok ? 'pronto' : 'erro', itens: r.ok ? r.conversas : [] });
      });
    }, 300);
  }, []);
  useEffect(() => () => window.clearTimeout(buscaTimer.current), []);

  // Contrato item 3: o `count` exato, nunca o das 50 carregadas.
  const lerContagem = useCallback(async () => {
    const inicio: ChaveDaLeitura = { tenant: tenantRef.current };
    const r = await contarConversasSemResponsavel();
    if (!leituraAindaVale(inicio, { tenant: tenantRef.current })) return;
    setContagem({ tenant: inicio.tenant, total: 'error' in r ? null : r.total });
  }, []);

  const lerPasta = useCallback(async (silenciosa: boolean) => {
    const inicio: ChaveDaLeitura = { tenant: tenantRef.current };
    if (!silenciosa) setDaPasta((x) => ({ tenant: inicio.tenant, carga: 'carregando', itens: x.tenant === inicio.tenant ? x.itens : [] }));
    const r = await fetchSemResponsavel();
    if (!leituraAindaVale(inicio, { tenant: tenantRef.current })) return;
    if ('error' in r) {
      if (!silenciosa) setDaPasta((x) => ({ ...x, tenant: inicio.tenant, carga: 'erro' }));
      return;
    }
    setDaPasta({ tenant: inicio.tenant, carga: 'pronto', itens: r.conversas });
  }, []);

  const lerPorId = useCallback(async (id: string, silenciosa: boolean) => {
    const inicio: ChaveDaLeitura = { tenant: tenantRef.current, conversa: id };
    if (!silenciosa) setPorId({ tenant: inicio.tenant, id, carga: 'carregando', conversa: null });
    const r = await fetchConversaPorId(id);
    if (!leituraAindaVale(inicio, { tenant: tenantRef.current, conversa: abertaRef.current })) return;
    if ('error' in r) {
      if (!silenciosa) setPorId({ tenant: inicio.tenant, id, carga: 'erro', conversa: null });
      return;
    }
    setPorId({ tenant: inicio.tenant, id, carga: 'pronto', conversa: r.conversa });
  }, []);

  useEffect(() => {
    if (!tenantId) return;
    const inicio: ChaveDaLeitura = { tenant: tenantId };
    const vale = () => leituraAindaVale(inicio, { tenant: tenantRef.current });
    void lerLista(false);
    void lerContagem();
    Promise.all([
      api.fetchTeam(),
      api.fetchAgentStep().then((r) => ('error' in r ? '' : r.form.aiName.trim()), () => ''),
      // R1: o fuso pelo `fetchTenantTimezone` da main (só `nina_settings_public`).
      api.fetchTenantTimezone(tenantId).then((tz) => ({ fuso: tz || null, fusoFalhou: false }), () => ({ fuso: null, fusoFalhou: true })),
      // F103: a empresa é API oficial (`whatsapp_api_oficial`); a leitura que falha não trava nada.
      lerApiOficial(tenantId).then((r) => r.ok && r.apiOficial),
    ]).then(([equipe, nomeDaIa, f, apiOficial]) => vale() && setDoTime({ tenant: tenantId, equipe, nomeDaIa, ...f, apiOficial }));
  }, [tenantId, tentativa, lerLista, lerContagem]);

  // A pasta "Sem responsável" lê a própria lista quando abre (e de novo em "Tentar de novo").
  const [tentativaDaPasta, setTentativaDaPasta] = useState(0);
  useEffect(() => {
    if (tenantId && pasta === 'sem-responsavel') void lerPasta(false);
  }, [tenantId, pasta, tentativaDaPasta, lerPasta]);

  const conversas = lista.tenant === tenantId ? lista.itens : SEM_CONVERSAS;
  const naPastaSR = daPasta.tenant === tenantId ? daPasta.itens : SEM_CONVERSAS;
  const porIdDaAberta = porId.tenant === tenantId && porId.id === conversaId ? porId : null;
  const naLista = !!conversaId && (conversas.some((c) => c.id === conversaId) || naPastaSR.some((c) => c.id === conversaId));
  const listaLendo = carga === 'carregando';

  // Aberta pelo endereço e fora das listas: lê a conversa pelo id (D23.2). A conversa
  // que depois sai da lista não é relida: `naLista` só decide a primeira leitura.
  const [tentativaDaAberta, setTentativaDaAberta] = useState(0);
  const naListaRef = useRef(naLista);
  naListaRef.current = naLista;
  useEffect(() => {
    if (!tenantId || !conversaId || listaLendo || naListaRef.current) return;
    void lerPorId(conversaId, false);
  }, [tenantId, conversaId, listaLendo, tentativaDaAberta, lerPorId]);

  // A conversa aberta pelo id entra na lista (no começo, como o antigo), sem repetir
  // quando a mesma chega pela lista.
  const todas = useMemo(() => juntarConversas(conversas, [porIdDaAberta?.conversa ?? null]), [conversas, porIdDaAberta]);
  const todasRef = useRef(todas);
  todasRef.current = todas;
  const aberta = conversaId ? (todas.find((c) => c.id === conversaId) ?? naPastaSR.find((c) => c.id === conversaId) ?? null) : null;
  const cargaDaAberta: CargaDaAberta | null = !conversaId
    ? null
    : aberta
      ? 'pronto'
      : porIdDaAberta?.carga === 'erro'
        ? 'erro'
        : porIdDaAberta?.carga === 'pronto'
          ? 'sem-acesso'
          : 'carregando';

  // Contato da conversa aberta: apagado e origem (contrato itens 5, 6 e 12).
  const contatoId = aberta?.contactId ?? null;
  const [contato, setContato] = useState<{ tenant: string | null; id: string | null; dados: OrigemDoContatoLida | null }>({ tenant: null, id: null, dados: null });
  useEffect(() => {
    if (!tenantId || !contatoId) return;
    const inicio: ChaveDaLeitura = { tenant: tenantId };
    let vivo = true;
    void fetchOrigemDoContato(contatoId).then((r) => {
      if (!vivo || !leituraAindaVale(inicio, { tenant: tenantRef.current })) return;
      setContato({ tenant: tenantId, id: contatoId, dados: 'error' in r ? null : r.contato });
    });
    return () => {
      vivo = false;
    };
  }, [tenantId, contatoId]);
  const contatoDaAberta = contato.tenant === tenantId && contato.id === contatoId ? contato.dados : null;

  // Pelo `user_id` do vínculo e, na falta, pelo e-mail (useConversations.ts:558-560).
  const meuId = useMemo(() => {
    const user = session?.user;
    if (!user) return null;
    const email = (user.email ?? '').toLowerCase();
    return (
      equipe.find((m) => m.userId === user.id)?.id ??
      (email ? equipe.find((m) => (m.email ?? '').toLowerCase() === email)?.id : undefined) ??
      null
    );
  }, [equipe, session]);

  const nomeDoMembro = useCallback((id: string) => equipe.find((m) => m.id === id)?.name ?? null, [equipe]);

  // ---------- conversa aberta ----------
  const [cargaConversa, setCargaConversa] = useState<Carga>('carregando');
  const [pagina, setPagina] = useState<{ tenant: string | null; conversa: string | null; itens: DBMessage[] }>({ tenant: null, conversa: null, itens: [] });
  const [temAnteriores, setTemAnteriores] = useState(false);
  const [carregandoAnteriores, setCarregandoAnteriores] = useState(false);
  const [provisorias, setProvisorias] = useState<Record<string, Provisoria[]>>({});
  const banco = pagina.tenant === tenantId && pagina.conversa === conversaId ? pagina.itens : SEM_MENSAGENS;
  /** Grava as mensagens da conversa da chave; se a tela guardava outra, começa do zero.
   *  Quem chama confere antes que a conversa da chave é a aberta. */
  const mudarPagina = useCallback((chave: ChaveDaLeitura, f: (atual: DBMessage[]) => DBMessage[]) => {
    setPagina((x) => {
      const mesma = x.tenant === chave.tenant && x.conversa === chave.conversa;
      return { tenant: chave.tenant, conversa: chave.conversa ?? null, itens: f(mesma ? x.itens : []) };
    });
  }, []);

  // Troca de empresa: lista, conversa aberta e provisórias saem na hora.
  useEffect(() => {
    setLista({ tenant: null, itens: [], pagina: 0, ultimaPaginaCheia: false });
    setResultadoBusca({ tenant: null, termo: '', carga: 'pronto', itens: [] });
    setPorId({ tenant: null, id: null, carga: 'carregando', conversa: null });
    setContagem({ tenant: null, total: null });
    setDaPasta({ tenant: null, carga: 'carregando', itens: [] });
    setPagina({ tenant: null, conversa: null, itens: [] });
    setProvisorias({});
    setCarga('carregando');
    setCargaConversa('carregando');
    setCanal('conectado');
  }, [tenantId]);

  const marcarLidas = useCallback((id: string) => {
    setConversas((l) => l.map((c) => (c.id === id ? { ...c, unreadCount: 0 } : c)));
    api.markMessagesAsRead(id).catch((e) => console.error('[Atendimento] marcar como lida falhou', { code: (e as { code?: string } | null)?.code }));
  }, [setConversas]);

  /** e70: grava `marcada_nao_lida_em` pela RPC (escrita só por ela). Recusa (42501 de quem
   *  só lê) desfaz o otimismo. */
  const marcarNaoLida = useCallback(
    async (id: string, marcar: boolean) => {
      setConversas((l) => l.map((c) => (c.id === id ? { ...c, naoLidaManual: marcar } : c)));
      const r = await api.marcarConversaNaoLida(id, marcar);
      if ('permissao' in r) {
        setConversas((l) => l.map((c) => (c.id === id ? { ...c, naoLidaManual: !marcar } : c)));
        toast.error(r.permissao ? 'Você não pode marcar esta conversa.' : 'Não deu para marcar. Tente de novo.');
      }
    },
    [setConversas],
  );

  /** e70: igual ao `alternarNaoLida` do ChatInterface.tsx da main (menu da lista). "Não
   *  lida" (unreadCount>0 ou marca manual) → "Marcar como lida": tira as duas coisas (igual a
   *  abrir a conversa). "Lida" → "Marcar como não lida": só a marca manual. */
  const alternarNaoLida = useCallback(
    (id: string) => {
      const c = todasRef.current.find((x) => x.id === id);
      if (!c) return;
      if (c.unreadCount > 0 || c.naoLidaManual) {
        marcarLidas(id);
        if (c.naoLidaManual) void marcarNaoLida(id, false);
      } else {
        void marcarNaoLida(id, true);
      }
    },
    [marcarLidas, marcarNaoLida],
  );

  const lerMensagens = useCallback(
    async (id: string, silenciosa: boolean) => {
      const inicio: ChaveDaLeitura = { tenant: tenantRef.current, conversa: id };
      if (!silenciosa) setCargaConversa('carregando');
      try {
        const nova = await api.fetchMessagesPage(id);
        if (!leituraAindaVale(inicio, agoraConversa())) return;
        mudarPagina(inicio, (atual) => (silenciosa ? comPaginaNova(atual, nova) : nova));
        if (!silenciosa) setTemAnteriores(nova.length >= MESSAGES_PAGE_SIZE);
        setProvisorias((p) => (p[id] ? { ...p, [id]: provisoriasPendentes(nova, p[id]) } : p));
        setCargaConversa('pronto');
        if (nova.some((m) => m.from_type === 'user' && (m.status === 'sent' || m.status === 'delivered'))) marcarLidas(id);
        // e70: abrir a conversa sempre limpa a marca manual, mesmo sem mensagem nova.
        if (!silenciosa && todasRef.current.find((c) => c.id === id)?.naoLidaManual) void marcarNaoLida(id, false);
      } catch (e) {
        console.error('[Atendimento] mensagens não carregaram', { code: (e as { code?: string } | null)?.code });
        if (!silenciosa && leituraAindaVale(inicio, agoraConversa())) setCargaConversa('erro');
      }
    },
    [marcarLidas, marcarNaoLida, mudarPagina],
  );

  useEffect(() => {
    setTemAnteriores(false);
    if (conversaId && tenantId) void lerMensagens(conversaId, false);
  }, [conversaId, tenantId, lerMensagens]);

  const carregarAnteriores = useCallback(async () => {
    const id = conversaId;
    const maisAntiga = banco[0];
    if (!id || !maisAntiga || carregandoAnteriores) return;
    const inicio: ChaveDaLeitura = { tenant: tenantRef.current, conversa: id };
    setCarregandoAnteriores(true);
    try {
      const anteriores = await api.fetchMessagesPage(id, maisAntiga.id);
      if (!leituraAindaVale(inicio, agoraConversa())) return;
      mudarPagina(inicio, (atual) => comPaginaAnterior(atual, anteriores));
      setTemAnteriores(anteriores.length >= MESSAGES_PAGE_SIZE);
    } catch (e) {
      console.error('[Atendimento] mensagens anteriores não carregaram', { code: (e as { code?: string } | null)?.code });
      if (leituraAindaVale(inicio, agoraConversa())) toast.error('Não carregou as mensagens anteriores. Tente de novo.');
    } finally {
      setCarregandoAnteriores(false);
    }
  }, [conversaId, banco, carregandoAnteriores, mudarPagina]);

  // ---------- tempo real ----------
  const relerLista = useAdiado(() => {
    void lerLista(true);
    void lerContagem();
    if (pastaRef.current === 'sem-responsavel') void lerPasta(true);
    const id = abertaRef.current;
    if (id && porIdRef.current.id === id) void lerPorId(id, true);
  }, ESPERA_MS);
  const relerMensagens = useAdiado(() => {
    if (abertaRef.current) void lerMensagens(abertaRef.current, true);
  }, ESPERA_MS);
  // A leitura de 2 s depois da queda: uma por vez, cancelada no cleanup e na troca de
  // conversa ou de empresa (D23.1c).
  const quedaRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!tenantId) return;
    let reserva: number | undefined;
    let caiu = false;
    const releTudo = () => {
      relerLista();
      relerMensagens();
    };
    const aoCanal = (estado: CanalDoAtendimento) => {
      setCanal(estado);
      if (estado === 'caiu') {
        if (reserva === undefined) reserva = window.setInterval(releTudo, RESERVA_MS);
        // Uma leitura logo depois da queda (o antigo esperava 2 s).
        if (!caiu && quedaRef.current === undefined)
          quedaRef.current = window.setTimeout(() => {
            quedaRef.current = undefined;
            releTudo();
          }, 2000);
        caiu = true;
      } else {
        window.clearInterval(reserva);
        reserva = undefined;
        window.clearTimeout(quedaRef.current);
        quedaRef.current = undefined;
        // Voltou de uma queda: uma leitura cobre o que chegou nesse meio.
        if (caiu) releTudo();
        caiu = false;
      }
    };
    const assinatura = assinarAtendimento({
      conversaAberta: conversaId,
      aoMudar: (oQue) => (oQue === 'conversas' ? relerLista() : relerMensagens()),
      aoCanal,
    });
    // Sem canal: a mesma consulta de reserva de quando ele cai.
    if ('error' in assinatura) aoCanal('caiu');
    return () => {
      if (!('error' in assinatura)) assinatura.cancelar();
      window.clearInterval(reserva);
      window.clearTimeout(quedaRef.current);
      quedaRef.current = undefined;
    };
  }, [tenantId, conversaId, relerLista, relerMensagens]);

  // ---------- envio ----------
  const trocarProvisoria = useCallback((conv: string, id: string, f: (p: Provisoria) => Provisoria | null) => {
    setProvisorias((todas) => {
      const lista = (todas[conv] ?? []).flatMap((p) => {
        if (p.id !== id) return [p];
        const nova = f(p);
        return nova ? [nova] : [];
      });
      return { ...todas, [conv]: lista };
    });
  }, []);

  const enviar = useCallback(
    async (conteudo: string, midia: Midia | null = null, modelo?: ModeloParaEnviar) => {
      const conv = conversaId;
      if (!conv || (!conteudo.trim() && !midia)) return;
      const chave: ChaveDaLeitura = { tenant: tenantRef.current, conversa: conv };
      const provisoria: Provisoria = { id: `temp-${crypto.randomUUID()}`, conteudo, midia, criadaEm: new Date().toISOString(), idReal: null, falha: null };
      setProvisorias((todas) => ({ ...todas, [conv]: [...(todas[conv] ?? []), provisoria] }));
      setConversas((l) => l.map((c) => (c.id === conv ? { ...c, lastMessage: conteudo, lastMessageTime: 'Agora', lastMessageAt: provisoria.criadaEm } : c)));
      try {
        // F103: com modelo, `conteudo` é a prévia; o sender monta o texto final no servidor.
        const idReal = await api.sendMessage(conv, conteudo, midia ?? undefined, modelo);
        trocarProvisoria(conv, provisoria.id, (p) => ({ ...p, idReal }));
        if (abertaRef.current === conv) relerMensagens();
      } catch (e) {
        const falha = falhaDoEnvio(e);
        // D23.1c: o erro pode vir depois de gravar. Relê a página mais nova: achou a
        // mensagem (minha, mesmo conteúdo, depois do início do envio), a provisória dá
        // lugar a ela, com o status dela; não achou, a provisória fica com "Não enviada".
        const nova = await api.fetchMessagesPage(conv).catch(() => null);
        if (!leituraAindaVale({ tenant: chave.tenant }, agoraEmpresa())) return;
        const real = nova ? casarProvisorias(nova, [provisoria]).get(provisoria.id) : undefined;
        if (nova && abertaRef.current === conv) mudarPagina(chave, (atual) => comPaginaNova(atual, nova));
        if (real) {
          trocarProvisoria(conv, provisoria.id, (p) => ({ ...p, idReal: real }));
          toast.error(falha.texto);
        } else {
          trocarProvisoria(conv, provisoria.id, (p) => ({ ...p, falha: falha.texto }));
        }
      }
    },
    [conversaId, trocarProvisoria, relerMensagens, setConversas, mudarPagina],
  );

  /** "Enviar de novo": o mesmo texto e a mesma mídia, numa mensagem nova. A do banco
   *  que falhou fica no histórico; a provisória (nunca gravada) sai. */
  const reenviar = useCallback(
    (m: MensagemNaTela) => {
      if (!m.reenvio || !conversaId) return;
      if (m.provisoria) trocarProvisoria(conversaId, m.id, () => null);
      void enviar(m.reenvio.conteudo, m.reenvio.midia);
    },
    [conversaId, enviar, trocarProvisoria],
  );

  /** Igual a ChatInterface.tsx:331-347: sobe no chat-media e envia com o caminho. Foto
   *  sem legenda vai com conteúdo vazio; documento sem legenda leva o nome do arquivo. */
  const enviarAnexo = useCallback(
    async (file: File, valido: AnexoValido, legenda: string): Promise<boolean> => {
      if (!conversaId) return false;
      try {
        const path = await api.uploadChatMedia(conversaId, file, valido.ext, valido.mime);
        void enviar(legenda.trim() || (valido.tipo === 'document' ? file.name : ''), { type: valido.tipo, path });
        return true;
      } catch (e) {
        console.error('[Atendimento] anexo não subiu', { code: (e as { code?: string } | null)?.code });
        toast.error(e instanceof Error && e.message ? e.message : 'Não foi possível enviar o anexo.');
        return false;
      }
    },
    [conversaId, enviar],
  );

  /** Igual a ChatInterface.tsx:353-372: formato nativo do navegador, até 16 MB. Lança
   *  para o gravador manter a prévia. */
  const enviarAudio = useCallback(
    async (blob: Blob, mimeGravado: string) => {
      if (!conversaId) return;
      const formato = formatoDoAudio(mimeGravado);
      if (!formato) {
        toast.error(`O navegador gravou num formato que o WhatsApp não aceita (${mimeGravado || 'desconhecido'}).`);
        throw new Error('formato_de_audio');
      }
      if (blob.size > LIMITE_AUDIO_BYTES) {
        toast.error('Áudio acima de 16 MB. O WhatsApp não aceita.');
        throw new Error('audio_grande');
      }
      try {
        const file = new File([blob], `audio.${formato.ext}`, { type: formato.mime });
        const path = await api.uploadChatMedia(conversaId, file, formato.ext, formato.mime);
        void enviar('', { type: 'audio', path });
      } catch (e) {
        console.error('[Atendimento] áudio não subiu', { code: (e as { code?: string } | null)?.code });
        toast.error(e instanceof Error && e.message ? e.message : 'Não foi possível enviar o áudio.');
        throw e;
      }
    },
    [conversaId, enviar],
  );

  // ---------- assumir, devolver, transferir ----------
  const mudarNaLista = (id: string, mudanca: Partial<UIConversation>) =>
    setConversas((l) => l.map((c) => (c.id === id ? { ...c, ...mudanca } : c)));

  /** Igual a useConversations.ts:539-575: transfere para o próprio membro e põe `human`. */
  const assumir = useCallback(async () => {
    const id = conversaId;
    if (!id) return;
    if (!meuId) return void toast.error('Seu usuário não está cadastrado como membro da equipe');
    const antes = todas.find((c) => c.id === id) ?? naPastaSR.find((c) => c.id === id);
    mudarNaLista(id, { assignedUserId: meuId, status: 'human' });
    try {
      const r = await api.transferConversation(id, meuId);
      await api.updateConversationStatus(id, 'human');
      const cards = Array.isArray(r?.deal_ids) ? r.deal_ids.length : 0;
      toast.success(cards > 0 ? 'Conversa e card agora são seus' : 'Conversa agora é sua');
    } catch (e) {
      if (antes) mudarNaLista(id, { assignedUserId: antes.assignedUserId, status: antes.status });
      toast.error(textoDaRecusa(e, 'Não foi possível assumir a conversa.'));
    }
    relerLista();
  }, [conversaId, meuId, todas, naPastaSR, relerLista, setConversas]);

  const devolver = useCallback(async () => {
    const id = conversaId;
    if (!id) return;
    const antes = todas.find((c) => c.id === id) ?? naPastaSR.find((c) => c.id === id);
    mudarNaLista(id, { status: 'nina' });
    try {
      await api.updateConversationStatus(id, 'nina');
      toast.success(`${nomeDaIa ? `A ${nomeDaIa}` : 'A IA'} voltou a atender.`);
    } catch (e) {
      if (antes) mudarNaLista(id, { status: antes.status });
      toast.error(textoDaRecusa(e, 'Não foi possível devolver a conversa.'));
    }
    relerLista();
  }, [conversaId, todas, naPastaSR, nomeDaIa, relerLista]);

  const transferir = useCallback(
    async (membroId: string) => {
      const id = conversaId;
      if (!id) return;
      const antes = todas.find((c) => c.id === id) ?? naPastaSR.find((c) => c.id === id);
      mudarNaLista(id, { assignedUserId: membroId });
      try {
        const r = await api.transferConversation(id, membroId);
        toast.success(`Conversa passada para ${r?.to_member_name || nomeDoMembro(membroId) || 'o atendente'}.`);
      } catch (e) {
        if (antes) mudarNaLista(id, { assignedUserId: antes.assignedUserId });
        toast.error(textoDaRecusa(e, 'Não foi possível transferir a conversa.'));
      }
      relerLista();
    },
    [conversaId, todas, naPastaSR, nomeDoMembro, relerLista],
  );

  const citacoes = useCitacoes(banco);
  const mensagens = useMemo(
    () =>
      conversaId
        ? juntarMensagens(banco, provisorias[conversaId] ?? []).map((m) => (citacoes.has(m.id) ? { ...m, citacao: citacoes.get(m.id) } : m))
        : [],
    [banco, provisorias, conversaId, citacoes],
  );

  // F103: API oficial e a última mensagem do contato pelo WhatsApp há mais de 24h (regra
  // da main, `foraDaJanela`): só modelo aprovado. Só com a conversa lida (sem mensagens, a
  // regra diz "fora" e travaria durante a carga).
  const foraDaJanelaAgora = apiOficial && cargaConversa === 'pronto' && foraDaJanela(paraAJanela(mensagens), new Date());

  return {
    carga,
    tentarDeNovo: () => setTentativa((n) => n + 1),
    conversas: todas,
    // #10 (PORT-A2, e48): "Carregar mais" (fim da lista paginada) e a busca no servidor
    // (separada; sem termo a tela usa `conversas`).
    carregarMaisConversas,
    carregandoMaisConversas: carregandoMais,
    temMaisConversas: lista.tenant === tenantId && lista.ultimaPaginaCheia,
    buscar: buscarNaLista,
    buscaCarga: resultadoBusca.tenant === tenantId ? resultadoBusca.carga : 'pronto',
    buscaItens: resultadoBusca.tenant === tenantId ? resultadoBusca.itens : SEM_CONVERSAS,
    aberta,
    cargaDaAberta,
    tentarAbertaDeNovo: () => setTentativaDaAberta((n) => n + 1),
    contatoDaAberta,
    semResponsavel: {
      total: contagem.tenant === tenantId ? contagem.total : null,
      carga: daPasta.tenant === tenantId ? daPasta.carga : ('carregando' as Carga),
      itens: naPastaSR,
    },
    tentarPastaDeNovo: () => setTentativaDaPasta((n) => n + 1),
    equipe,
    meuId,
    nomeDoMembro,
    nomeDaIa,
    fuso,
    fusoFalhou,
    fusoLido,
    apiOficial,
    foraDaJanela: foraDaJanelaAgora,
    canal,
    cargaConversa,
    tentarConversaDeNovo: () => conversaId && void lerMensagens(conversaId, false),
    mensagens,
    temAnteriores,
    carregandoAnteriores,
    carregarAnteriores,
    marcarLidas,
    alternarNaoLida,
    enviar,
    reenviar,
    enviarAnexo,
    enviarAudio,
    assumir,
    devolver,
    transferir,
  };
}
