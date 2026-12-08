import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { useNaoSalvo } from '@/hooks/useNaoSalvo';
import type { ContextoDeAbrir } from '@/lib/notificacoes';
import { novosDaLeitura, tituloComContagem } from '@/lib/seloDoSino';
import { lerNotificacoes, marcarComoLidas, type ItemDoSino } from '@/services/frente/notificacoes';

const A_CADA_MS = 60_000;
/** Troca de tela relê só se a última leitura passou disto (useNotifications.tsx:52-53 da main). */
const RELEITURA_POR_ROTA_MS = 30_000;

// O sino da lateral (F105) · o que src/hooks/useNotifications.tsx da origin/main faz com a lista:
// lê ao montar, a cada 60 s e na troca de tela (se passou de 30 s); o selo e o título vêm dela.
// Diferente da main: com a aba escondida o intervalo não lê (decisão de 14/11), e ao voltar lê se
// passou de 60 s. "Novos" (para os avisos no canto) são só os não lidos que chegaram nesta sessão,
// nunca na primeira leitura. Troca de usuário zera tudo no mesmo render; resposta de outro
// usuário não entra.
// UMA instância só, no AppLayout: no celular a gaveta monta uma segunda Lateral, e dois sinos
// liam em dobro e brigavam pelo título da aba (um punha "(3) ", o outro tirava, sem fim).
export type Sino = ReturnType<typeof useSino>;

/** CX1511: o contexto de abrir do render mais novo do sino, FORA do componente. O aviso no canto
 *  vive mais que o render (e que a instância) em que chegou: na troca de empresa da dona, o
 *  AppLayout desmonta e monta de novo (a GuardaOnboarding relê o onboarding da nova empresa), e
 *  uma ref dentro do hook ficaria presa na empresa anterior. O clique lê daqui a empresa ATUAL e o
 *  `trocarEmpresa` atual; com a área logada carregando (sem sino montado), é `null`. */
let contextoDoSino: ContextoDeAbrir | null = null;

export function useSino() {
  const { session, tenant, trocarEmpresa } = useAuth();
  const { trocar } = useNaoSalvo();
  const navigate = useNavigate();
  const usuario = session?.user.id ?? null;
  const location = useLocation();
  const [itens, setItens] = useState<ItemDoSino[] | null>(null);
  const [naoLidas, setNaoLidas] = useState(0);
  const [erro, setErro] = useState(false);
  const [novos, setNovos] = useState<ItemDoSino[]>([]);
  const vistos = useRef<Set<string>>(new Set());
  const primeira = useRef(true);
  const ultima = useRef(0);
  const dono = useRef(usuario);
  dono.current = usuario;

  const [doUsuario, setDoUsuario] = useState(usuario);
  if (doUsuario !== usuario) {
    setDoUsuario(usuario);
    setItens(null);
    setNaoLidas(0);
    setErro(false);
    setNovos([]);
    vistos.current = new Set();
    primeira.current = true;
    ultima.current = 0;
  }

  const ler = useCallback(async () => {
    if (!usuario) return;
    const quem = usuario;
    ultima.current = Date.now();
    const r = await lerNotificacoes();
    if (dono.current !== quem) return;
    if ('error' in r) return setErro(true);
    setErro(false);
    setItens(r.itens);
    if (r.naoLidas !== null) setNaoLidas(r.naoLidas);
    const chegaram = novosDaLeitura(r.itens, vistos.current, primeira.current);
    primeira.current = false;
    if (chegaram.length > 0) setNovos(chegaram);
  }, [usuario]);

  useEffect(() => {
    void ler();
  }, [ler]);
  useEffect(() => {
    if (!usuario || Date.now() - ultima.current < RELEITURA_POR_ROTA_MS) return;
    void ler();
  }, [usuario, location.pathname, ler]);
  useEffect(() => {
    if (!usuario) return;
    const id = window.setInterval(() => {
      if (!document.hidden) void ler();
    }, A_CADA_MS);
    const aoVoltar = () => {
      if (!document.hidden && Date.now() - ultima.current >= A_CADA_MS) void ler();
    };
    document.addEventListener('visibilitychange', aoVoltar);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', aoVoltar);
    };
  }, [usuario, ler]);

  /** Marca como lidas (todas, sem ids): some o destaque na hora; falhou, volta. */
  const marcar = useCallback(
    async (ids?: string[]) => {
      if (!usuario) return;
      const quem = usuario;
      const antes = itens;
      setItens((atual) => (atual ? atual.map((n) => (!ids || ids.includes(n.id) ? { ...n, read_at: n.read_at ?? new Date().toISOString() } : n)) : atual));
      const r = await marcarComoLidas(ids);
      if (dono.current !== quem) return;
      if ('error' in r) return setItens(antes);
      if (r.naoLidas !== null) setNaoLidas(r.naoLidas);
    },
    [usuario, itens],
  );

  // O que abrir uma notificação precisa (painel e avisos no canto).
  const contexto = useMemo(
    () => ({
      empresaAtual: tenant?.tenantId ?? null,
      empresas: (tenant?.empresas ?? []).map((e) => e.tenantId),
      trocarEmpresa,
      antesDeSair: trocar,
      navegar: (rota: string) => navigate(rota),
      marcar: (ids: string[]) => void marcar(ids),
    }),
    [tenant, trocarEmpresa, trocar, navigate, marcar],
  );
  // CX1511: o contexto do render mais novo fica no módulo (`contextoDoSino`); some quando a
  // instância desmonta.
  useLayoutEffect(() => {
    contextoDoSino = contexto;
    return () => {
      if (contextoDoSino === contexto) contextoDoSino = null;
    };
  }, [contexto]);

  // Avisos no canto: só baixam quando chega uma nova. O clique lê o contexto de AGORA.
  useEffect(() => {
    if (novos.length === 0) return;
    const lote = novos;
    setNovos([]);
    void import('@/components/notificacoes/avisosDoSino').then((m) => m.avisar(lote, () => contextoDoSino)).catch(() => undefined);
  }, [novos]);

  // "(n) " no título da aba; o título de cada tela (useTitulo) é posto de novo a cada troca, então
  // o prefixo volta sempre que o título muda.
  useEffect(() => {
    const aplicar = () => {
      const novo = tituloComContagem(document.title, naoLidas);
      if (novo !== document.title) document.title = novo;
    };
    aplicar();
    const el = document.querySelector('title');
    if (!el) return;
    const obs = new MutationObserver(aplicar);
    obs.observe(el, { childList: true, characterData: true, subtree: true });
    return () => {
      obs.disconnect();
      document.title = tituloComContagem(document.title, 0);
    };
  }, [naoLidas]);

  return { itens, naoLidas, erro, contexto, marcar, definirNaoLidas: setNaoLidas };
}
