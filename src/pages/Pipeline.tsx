import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Calendar, ChevronLeft, ChevronRight, Plus, Search, Settings2, UserRound } from 'lucide-react';
import { AvisoSemFuso } from '@/components/layout/AvisoSemFuso';
import { CabecalhoTela } from '@/components/layout/CabecalhoTela';
import { FiltroDeAnuncio } from '@/components/FiltroDeAnuncio';
import { CardDoNegocio } from '@/components/pipeline/CardDoNegocio';
import { ColunaDoFunil } from '@/components/pipeline/ColunaDoFunil';
import { Button } from '@/components/ui/button';
import { SelectItem } from '@/components/ui/select';
import { SelectSobDemanda } from '@/components/ui/select-sob-demanda';
import { useAnunciosDosNegocios } from '@/hooks/useAnunciosDosNegocios';
import { useAuth } from '@/hooks/useAuth';
import { useQuadroDoFunil } from '@/hooks/useQuadroDoFunil';
import { RESPONSAVEL_SEM, RESPONSAVEL_TODOS, usePipeline, type Falha } from '@/hooks/usePipeline';
import { useTitulo } from '@/hooks/useTitulo';
import { podeConfigurar, podeEditarNegocio, podeRenomearEtapa } from '@/lib/acesso';
import { toast } from '@/lib/avisos';
import { kindDaEtapa } from '@/lib/kindDaEtapa';
import { passoDaFase } from '@/lib/faseDoNegocio';
import { agrupar, codigoDaRecusa, ehTerminal, FRASES_DA_EDICAO, FRASES_DO_NOVO, fraseDoPipeline, nomeDoNegocio, type CampoDoNegocio, type EtapaDoFunil, type NovoNegocio as Novo, type Periodo } from '@/lib/pipeline';
import type { RespostaDoGanho } from '@/lib/valorDoDeal';
import { cn } from '@/lib/utils';
import { lerNegocioDoLink, temProdutoAtivo, type CamposDoNegocio } from '@/services/frente/pipeline';
import type { Deal } from '@/types';

// F112 (folga do Pipeline, como o F110 no Atendimento): o painel do negócio e os dois modais
// (Perdido, Valor da venda) baixam no primeiro uso e ficam montados depois (o fechar continua
// animado); os três ocupam a tela por cima, nada da página se mexe quando chegam. Os avisos
// (sonner) baixam no primeiro aviso (`lib/avisos`).
const DrawerDoNegocio = lazy(() => import('@/components/pipeline/DrawerDoNegocio').then((m) => ({ default: m.DrawerDoNegocio })));
const ModalPerdido = lazy(() => import('@/components/pipeline/ModalPerdido').then((m) => ({ default: m.ModalPerdido })));
// F185: o "Novo negócio" baixa no primeiro clique.
const NovoNegocio = lazy(() => import('@/components/pipeline/NovoNegocio').then((m) => ({ default: m.NovoNegocio })));
const ModalValorDaVenda = lazy(() => import('@/components/pipeline/ModalValorDaVenda').then((m) => ({ default: m.ModalValorDaVenda })));

const PERIODOS: { valor: Periodo; rotulo: string }[] = [
  { valor: 'hoje', rotulo: 'Hoje' },
  { valor: 7, rotulo: 'Últimos 7 dias' },
  { valor: 30, rotulo: 'Últimos 30 dias' },
  { valor: 60, rotulo: 'Últimos 60 dias' },
  { valor: 90, rotulo: 'Últimos 90 dias' },
  { valor: 'tudo', rotulo: 'Todo o período' },
];
const SEM_PERMISSAO = 'Você não tem permissão para mexer neste negócio.';
const NAO_DEU_CERTO = 'Não deu certo. Tente de novo; se continuar, avise a Wolf.';
// docs/04-DESIGN.md §8 "Filtros em pílula".
const PILULA =
  'vidro-controle flex h-[34px] w-auto items-center gap-1.5 rounded-[10px] px-3 text-body-strong font-semibold text-text [&>svg:last-child]:text-text-faint';
// O gatilho do Select traz borda e fundo de campo: a pílula volta ao vidro de controle.
const PILULA_SELECT = `${PILULA} justify-start border-[color:var(--glass-control-border)] bg-[var(--glass-control-bg)]`;
// F154 · o atalho para as etapas: o mesmo vidro da busca; no celular, só o ícone (nome para leitor de tela).
const CONFIGURAR_ETAPAS =
  'vidro-controle flex h-control shrink-0 items-center gap-2 px-3 text-body-strong text-text transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:w-control max-md:justify-center max-md:px-0';
// F153 · o quadro: ocupa o resto da altura (mínimo 360 px em tela baixa) e as colunas não
// esticam (cada uma vai até a altura dela, no máximo a do quadro).
const QUADRO = '-mx-1 flex min-h-[360px] flex-1 basis-0 items-start gap-3 scroll-px-1 px-1 pb-3';
// F153 · as setas do quadro: o mesmo vidro das pílulas, quadradas, alvo de toque no celular.
const SETA =
  'vidro-controle flex size-[34px] items-center justify-center rounded-[10px] text-text transition-opacity duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text disabled:pointer-events-none disabled:opacity-40 [@media(pointer:coarse)]:min-h-touch [@media(pointer:coarse)]:min-w-touch';

// F129 · Para onde um negócio vai: Ganho, Perdido ou outra etapa (todas pelo `mudarDeFase`).
type Destino = { fase: 'ganho' } | { fase: 'perdido' } | { fase: 'etapa'; stageId: string };
/** A coluna onde o card foi solto, como destino: Ganho e Perdido pelo `kind` (F59). */
const destinoDaColuna = (etapa: EtapaDoFunil): Destino => {
  const kind = kindDaEtapa(etapa.kind);
  return kind === 'won' ? { fase: 'ganho' } : kind === 'lost' ? { fase: 'perdido' } : { fase: 'etapa', stageId: etapa.id };
};

// docs/03-FLUXO.md §7 · Pipeline (D24.1, D24.2a e D24.2b): colunas, cards, arrastar e
// "Mover para…" pela RPC `move_deal_stage`, ganho (com o valor, se o negócio está sem) e
// perdido como ações do negócio, renomear coluna (owner e admin), drawer com valor, score
// e histórico. D24.2b: o quadro lê paginado no banco (F58) com busca, período e
// responsável; Ganho e Perdido pelo `kind` (F59). "Origem" e "Só parados" saíram até
// haver contrato (F100).
export default function Pipeline() {
  useTitulo('Pipeline');
  const { tenant, session } = useAuth();
  const [busca, setBusca] = useState('');
  const [periodo, setPeriodo] = useState<Periodo>(30);
  // A busca vai ao banco 300 ms depois da última tecla (como o Kanban.tsx da main).
  const [buscaAplicada, setBuscaAplicada] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => setBuscaAplicada(busca.trim()), 300);
    return () => window.clearTimeout(t);
  }, [busca]);
  const {
    carga,
    tentarDeNovo,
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
    escolherAnuncio,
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
  } = usePipeline({ busca: buscaAplicada, periodo });
  const [arrastado, setArrastado] = useState<string | null>(null);
  const [aberto, setAberto] = useState<string | null>(null);
  const [perdendo, setPerdendo] = useState<string | null>(null);
  const [ganhando, setGanhando] = useState<string | null>(null);
  const [aviso, setAviso] = useState('');
  const [painelUsado, setPainelUsado] = useState(false);
  const [perdidoUsado, setPerdidoUsado] = useState(false);
  const [valorUsado, setValorUsado] = useState(false);
  if (aberto && !painelUsado) setPainelUsado(true);
  if (perdendo && !perdidoUsado) setPerdidoUsado(true);
  if (ganhando && !valorUsado) setValorUsado(true);
  // F185 · "Novo negócio".
  const [criandoNovo, setCriandoNovo] = useState(false);
  const [novoUsado, setNovoUsado] = useState(false);
  if (criandoNovo && !novoUsado) setNovoUsado(true);
  const botaoDoNovo = useRef<HTMLButtonElement>(null);
  const [agora, setAgora] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setAgora(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  const etapaPorId = useMemo(() => new Map(etapas.map((e) => [e.id, e])), [etapas]);
  const nomeDaEtapaPorId = useMemo(() => new Map(etapas.map((e) => [e.id, e.title])), [etapas]);
  // F54: o período é por dia no fuso da empresa (o hook manda as datas ao banco); sem
  // fuso, todo o período (o filtro trava).
  const colunas = useMemo(() => agrupar(negocios, etapas), [negocios, etapas]);
  const emAberto = resumo?.emAberto ?? 0;
  const destinosAbertos = useMemo(() => [...etapas].filter((e) => !ehTerminal(e)).sort((a, b) => a.position - b.position), [etapas]);
  const nomeDoResponsavel =
    responsavel === RESPONSAVEL_TODOS
      ? 'Todos os responsáveis'
      : responsavel === RESPONSAVEL_SEM
        ? 'Sem responsável'
        : (opcoesDeResponsavel.find((m) => m.id === responsavel)?.name ?? 'Todos os responsáveis');
  // F108 · `/pipeline?deal=<id>` (Kanban.tsx:244-255 da origin/main): com o quadro carregado, o
  // parâmetro é consumido uma vez (sai da URL, o painel não reabre sozinho). Negócio nas páginas
  // carregadas: abre. Fora delas: lê só ele e o guarda marcado com a empresa (trocar de empresa
  // o descarta). Sem acesso ou apagado: nada abre, como na main.
  const [params, setParams] = useSearchParams();
  const dealDoLink = params.get('deal');
  const empresa = tenant?.tenantId ?? '';
  const [doLink, setDoLink] = useState<{ empresa: string; negocio: Deal } | null>(null);
  const negocioDoLink = doLink?.empresa === empresa ? doLink.negocio : null;
  const empresaAtual = useRef(empresa);
  empresaAtual.current = empresa;
  // F129 · Troca de empresa: nada aberto, nada a meio caminho (painel, modais, arrasto, aviso).
  const [empresaDosEstados, setEmpresaDosEstados] = useState(empresa);
  if (empresaDosEstados !== empresa) {
    setEmpresaDosEstados(empresa);
    setAberto(null);
    setPerdendo(null);
    setGanhando(null);
    setArrastado(null);
    setAviso('');
    setCriandoNovo(false);
  }
  // F129 · Tem produto ativo? (Kanban.tsx:211-221 da origin/main): lido uma vez por empresa,
  // marcado com ela; falha = sem catálogo (o Ganho pede só o valor).
  const [catalogo, setCatalogo] = useState<{ empresa: string; tem: boolean } | null>(null);
  useEffect(() => {
    if (!empresa || carga !== 'pronto') return;
    if (catalogo?.empresa === empresa) return;
    void temProdutoAtivo(empresa).then((r) => {
      if (empresaAtual.current === empresa) setCatalogo({ empresa, tem: r.ok && r.tem });
    });
  }, [empresa, carga, catalogo]);
  const comCatalogo = catalogo?.empresa === empresa && catalogo.tem;
  useEffect(() => {
    if (!dealDoLink || carga !== 'pronto' || !empresa) return;
    setParams(
      (p) => {
        p.delete('deal');
        return p;
      },
      { replace: true },
    );
    if (negocios.some((n) => n.id === dealDoLink)) return setAberto(dealDoLink);
    // Tirar o parâmetro da URL re-roda este efeito: a resposta não pode depender dele. Vale
    // enquanto a empresa for a mesma (troca no meio: descartada).
    void lerNegocioDoLink(empresa, dealDoLink).then((r) => {
      if (empresaAtual.current !== empresa || !r.ok || !r.negocio) return;
      setDoLink({ empresa, negocio: r.negocio });
      setAberto(r.negocio.id);
    });
    // Só quando o parâmetro chega ou o quadro fica pronto (a lista é lida ali, não acompanhada).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dealDoLink, carga, empresa]);
  const negocioAberto = negocios.find((n) => n.id === aberto) ?? (negocioDoLink?.id === aberto ? negocioDoLink : null);
  // #5 (PORT-A2, e60): anúncio dos cards carregados + o negócio aberto, em lote (cada negócio
  // pedido 1 vez); tem prioridade sobre o `contactSource` no ícone do card e na gaveta.
  const anuncios = useAnunciosDosNegocios([...negocios.map((n) => n.id), negocioAberto?.id]);
  // F108/F129: o negócio do link (fora das páginas carregadas) também ganha e perde pelo painel.
  const doQuadroOuDoLink = (id: string | null) => (id ? (negocios.find((n) => n.id === id) ?? (negocioDoLink?.id === id ? negocioDoLink : null)) : null);
  const negocioPerdendo = doQuadroOuDoLink(perdendo);
  const negocioGanhando = doQuadroOuDoLink(ganhando);

  // F129 · Recusa: só a frase fixa do código, nunca o texto do servidor. Sem código conhecido,
  // a recusa de permissão (escrita sem linha) ou a frase padrão de quem chama.
  const textoDoErro = (r: Falha, padrao: string) => {
    const codigo = codigoDaRecusa(r.erro);
    return codigo === 'desconhecido' && r.permissao ? SEM_PERMISSAO : fraseDoPipeline(codigo, padrao);
  };

  const moverPara = async (deal: Deal, destino: EtapaDoFunil) => {
    setAviso(`${nomeDoNegocio(deal)} movido para ${destino.title}.`);
    const r = await mover(deal.id, destino.id);
    if ('erro' in r) {
      const texto = textoDoErro(r, 'Não deu para mover. Tentar de novo.');
      setAviso(texto);
      toast.error(texto);
    }
  };

  // F129 · O ÚNICO caminho para mudar um negócio de fase: o menu ⋯ ("Mover para…", "Marcar
  // como ganho/perdido"), arrastar para qualquer coluna e os botões do painel. Ganho SEMPRE abre
  // o modal do valor (com os produtos, se a empresa tiver catálogo) e Perdido SEMPRE abre o
  // motivo: os dois só fecham pela `close_deal`, e nada no quadro muda antes de ela confirmar
  // (cancelar deixa o card onde estava). As outras etapas vão pela `move_deal_stage`.
  const mudarDeFase = (deal: Deal, destino: Destino) => {
    // F155: a decisão é a mesma do painel da conversa (`lib/faseDoNegocio.ts`).
    const passo = passoDaFase(etapaPorId.get(deal.stageId ?? ''), destino, etapaPorId);
    if (!passo) return; // Ganho e Perdido só saem por "Reabrir", no painel
    if ('abrir' in passo) return passo.abrir === 'ganho' ? setGanhando(deal.id) : setPerdendo(deal.id);
    void moverPara(deal, passo.mover);
  };

  // Devolve a frase do erro para o modal, ou null quando fechou.
  const concluirGanho = async (deal: Deal, resposta: RespostaDoGanho): Promise<string | null> => {
    const r = await fechar(deal.id, { ganho: true, valor: resposta.valor, itens: resposta.itens });
    if ('erro' in r) return textoDoErro(r, NAO_DEU_CERTO);
    setGanhando(null);
    setAberto(null);
    toast.success(`${nomeDoNegocio(deal)} marcado como ganho.`);
    return null;
  };

  const mudarValorDoAberto = async (valor: number | null): Promise<string | null> => {
    if (!negocioAberto) return null;
    const r = await mudarValor(negocioAberto.id, valor);
    if ('erro' in r) return textoDoErro(r, 'Não deu para salvar o valor. Tentar de novo.');
    // F108: o negócio do link fora das páginas carregadas guarda o valor novo também.
    if (negocioDoLink?.id === negocioAberto.id) setDoLink({ empresa, negocio: { ...negocioDoLink, value: valor ?? 0 } });
    toast.success('Valor salvo.');
    return null;
  };

  // F183 e F184: um campo do painel por vez (`editarNegocio`; o responsável com conversa pela
  // `transfer_conversation`); resposta de outra empresa não entra. A frase é a do campo.
  const editarAberto = async (campos: CamposDoNegocio): Promise<string | null> => {
    if (!negocioAberto) return null;
    const campo = Object.keys(campos)[0] as CampoDoNegocio;
    const r = campo === 'owner_id' ? await trocarResponsavel(negocioAberto, campos.owner_id ?? null) : await editar(negocioAberto.id, campos);
    if ('descartada' in r) return null;
    if ('erro' in r) return textoDoErro(r, FRASES_DA_EDICAO[campo].falhou);
    // F108: o negócio do link fora das páginas carregadas é relido.
    if (negocioDoLink?.id === negocioAberto.id)
      void lerNegocioDoLink(empresa, negocioAberto.id).then((x) => x.ok && x.negocio && setDoLink({ empresa, negocio: x.negocio }));
    toast.success(FRASES_DA_EDICAO[campo].salvo);
    return null;
  };

  // F185: o negócio entra na primeira etapa aberta. Nada salvo: a frase fica no modal; criado ou
  // salvo pela metade: o modal fecha (o funil já foi relido) e o aviso diz o que ficou.
  const criarNovo = async (novo: Novo): Promise<string | null> => {
    const primeira = destinosAbertos[0];
    if (!primeira) return FRASES_DO_NOVO.semEtapa;
    const r = await criar(novo, primeira, session?.user.id ?? null);
    if ('descartada' in r) return null;
    if (!('frase' in r)) {
      setCriandoNovo(false);
      toast.success(FRASES_DO_NOVO.criado(primeira.title));
      return null;
    }
    if (!r.salvo) return r.frase;
    setCriandoNovo(false);
    toast.error(r.frase);
    return null;
  };

  // D24.2b: reabrir pela `move_deal_stage`; a recusa volta como frase para o drawer.
  const reabrirAberto = async (stageId: string): Promise<string | null> => {
    if (!negocioAberto) return null;
    const r = await reabrir(negocioAberto.id, stageId);
    if ('erro' in r) return textoDoErro(r, 'Não deu para reabrir. Tentar de novo.');
    // F108: o negócio do link fora das páginas carregadas é relido (etapa nova no painel).
    if (negocioDoLink?.id === negocioAberto.id)
      void lerNegocioDoLink(empresa, negocioAberto.id).then((x) => x.ok && x.negocio && setDoLink({ empresa, negocio: x.negocio }));
    const destino = etapaPorId.get(stageId)?.title ?? '';
    setAviso(`${nomeDoNegocio(negocioAberto)} reaberto em ${destino}.`);
    toast.success(`${nomeDoNegocio(negocioAberto)} reaberto em ${destino}.`);
    return null;
  };

  const perder = async (motivoId: string): Promise<string | null> => {
    if (!negocioPerdendo) return null;
    const r = await fechar(negocioPerdendo.id, { ganho: false, motivoId });
    if ('erro' in r) return textoDoErro(r, NAO_DEU_CERTO);
    toast.success(`${nomeDoNegocio(negocioPerdendo)} marcado como perdido.`);
    setPerdendo(null);
    setAberto(null);
    return null;
  };

  const renomearColuna = async (stageId: string, titulo: string) => {
    const r = await renomear(stageId, titulo);
    if ('erro' in r) toast.error(r.permissao ? 'Você não tem permissão para renomear esta etapa.' : 'Não deu para renomear. Tentar de novo.');
  };

  const deArrasto = arrastado ? negocios.find((n) => n.id === arrastado) : undefined;
  const origemDoArrasto = deArrasto ? etapaPorId.get(deArrasto.stageId ?? '') : undefined;
  const quadro = useQuadroDoFunil(carga === 'pronto');

  return (
    <>
      {/* F153: a tela tem a altura da janela; o quadro fica com o que sobra abaixo do cabeçalho e
          dos filtros, rola para o lado e cada coluna rola a própria lista. Os filhos não
          encolhem; o quadro (base 0) é que se ajusta, com um mínimo para telas baixas. */}
      <div className="flex h-[calc(100dvh-2*var(--page-gap))] min-h-0 flex-col gap-4 [&>*]:shrink-0">
        <CabecalhoTela
          titulo="Pipeline"
          subtituloDeDuasLinhas
          // F202: o viewer só lê; a dica de arrastar é de quem pode mexer no negócio.
          subtitulo={carga === 'pronto' ? `${emAberto.toLocaleString('pt-BR')} negócios em aberto${tenant && podeEditarNegocio(tenant.role) ? ' · arraste o card pra mudar de etapa' : ''}` : undefined}
          acoes={
            <>
              {/* F154: dono e admin configuram as etapas (Configurações › Vendas › Etapas do funil). */}
              {!!tenant && podeConfigurar(tenant.role) && (
                <Link to="/configuracoes/funil" className={CONFIGURAR_ETAPAS}>
                  <Settings2 className="size-4 shrink-0 text-text-faint" aria-hidden="true" />
                  <span className="max-md:sr-only">Configurar etapas</span>
                </Link>
              )}
              <label className="vidro-controle flex h-control w-[240px] items-center gap-2 px-3 max-md:order-last max-md:w-full">
                <Search className="size-4 shrink-0 text-text-faint" aria-hidden="true" />
                <span className="sr-only">Buscar negócio</span>
                <input
                  type="search"
                  value={busca}
                  onChange={(e) => setBusca(e.target.value)}
                  placeholder="Buscar negócio"
                  className="h-full min-w-0 flex-1 bg-transparent text-body text-text placeholder:text-text-faint focus-visible:outline-none"
                />
              </label>
              {/* F185: agent ou acima, como a main (a rota é minRole agent); quem tranca é o banco. */}
              {tenant && podeEditarNegocio(tenant.role) && (
                <Button ref={botaoDoNovo} variant="primary" onClick={() => setCriandoNovo(true)}>
                  <Plus aria-hidden="true" />
                  Novo negócio
                </Button>
              )}
            </>
          }
        />

        {carga === 'pronto' && !fuso && (
          <AvisoSemFuso falhou={fusoFalhou} oQue="ver as datas e filtrar por período" podeConfigurar={!!tenant && podeConfigurar(tenant.role)} tentarDeNovo={tentarDeNovo} />
        )}

        <div className="flex flex-wrap items-center gap-2 px-1">
          {/* F127: os dois filtros montam o Select do Radix só no primeiro uso. */}
          <SelectSobDemanda
            value={fuso ? String(periodo) : 'tudo'}
            disabled={carga === 'pronto' && !fuso}
            onValueChange={(v) => setPeriodo((v === 'hoje' || v === 'tudo' ? v : Number(v)) as Periodo)}
            rotulo={PERIODOS.find((p) => String(p.valor) === (fuso ? String(periodo) : 'tudo'))?.rotulo ?? ''}
            aria-label="Período"
            className={PILULA_SELECT}
            icone={<Calendar className="size-[15px] text-primary-text" aria-hidden="true" />}
          >
            {PERIODOS.map((p) => (
              <SelectItem key={String(p.valor)} value={String(p.valor)}>
                {p.rotulo}
              </SelectItem>
            ))}
          </SelectSobDemanda>
          {/* Responsável igual ao do Kanban.tsx da origin/main: todos, sem responsável ou uma
              pessoa (parâmetro da `pipeline_resumo` e da `pipeline_lista`). */}
          <SelectSobDemanda
            value={responsavel}
            onValueChange={escolherResponsavel}
            rotulo={nomeDoResponsavel}
            aria-label="Filtrar por responsável"
            className={PILULA_SELECT}
            icone={<UserRound className="size-[15px] text-primary-text" aria-hidden="true" />}
          >
            <SelectItem value={RESPONSAVEL_TODOS}>Todos os responsáveis</SelectItem>
            <SelectItem value={RESPONSAVEL_SEM}>Sem responsável</SelectItem>
            {opcoesDeResponsavel.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {m.name}
                </SelectItem>
            ))}
          </SelectSobDemanda>
          {/* #35 (PORT-A2, e89): campanha/anúncio de onde o negócio veio (`anuncios_opcoes`,
              mesmo período do quadro). */}
          <FiltroDeAnuncio from={janela.from} to={janela.to} value={anuncio} onChange={escolherAnuncio} mostrarLeads className={PILULA_SELECT} />
          {/* F153: uma coluna para cada lado (teclado); desligadas nas pontas e durante a carga. */}
          <div className="ml-auto flex items-center gap-1.5">
            <button type="button" aria-label="Coluna anterior" aria-controls="quadro-do-funil" disabled={carga !== 'pronto' || quadro.inicio} onClick={() => quadro.andar(-1)} className={SETA}>
              <ChevronLeft className="size-4" aria-hidden="true" />
            </button>
            <button type="button" aria-label="Próxima coluna" aria-controls="quadro-do-funil" disabled={carga !== 'pronto' || quadro.fim} onClick={() => quadro.andar(1)} className={SETA}>
              <ChevronRight className="size-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div aria-live="polite" className="sr-only">
          {aviso}
        </div>

        {carga === 'erro' && (
          <div role="alert" className="flex flex-wrap items-center gap-3 px-1">
            <p className="text-body text-text-muted">Não carregou o funil.</p>
            <Button variant="secondary" size="sm" onClick={tentarDeNovo}>
              Tentar de novo
            </Button>
          </div>
        )}

        {carga === 'carregando' && (
          <div className={cn(QUADRO, 'overflow-hidden')} aria-busy="true" aria-label="Carregando o funil">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="vidro flex w-[264px] shrink-0 flex-col gap-2 self-start rounded-[16px] p-2.5 max-md:w-full">
                <div className="h-6 w-28 animate-pulse rounded-[8px] bg-surface-hover" />
                {[0, 1, 2].map((j) => (
                  <div key={j} className="h-[92px] animate-pulse rounded-tile bg-surface-hover" />
                ))}
              </div>
            ))}
          </div>
        )}

        {carga === 'pronto' && (
          <>
            {resumo?.total === 0 && <p className="px-1 text-body text-text-muted">Nenhum card neste período. Mude o filtro ou aguarde novos leads.</p>}
            <div
              ref={quadro.ref}
              id="quadro-do-funil"
              role="region"
              aria-label="Etapas do funil"
              onScroll={quadro.aoRolar}
              onDragOver={quadro.aoArrastarSobre}
              onDragLeave={quadro.aoSairDoArrasto}
              className={cn(QUADRO, 'snap-x snap-mandatory overflow-x-auto overscroll-x-contain md:snap-none')}
            >
              {colunas.map(({ etapa, cards }) => {
                // Total da `pipeline_resumo` (a mesma regra da lista); nunca menos que o carregado.
                const total = Math.max(resumo?.etapas[etapa.id]?.negocios ?? 0, cards.length);
                return (
                  <ColunaDoFunil
                    key={etapa.id}
                    etapa={etapa}
                    total={total}
                    recebeArrasto={!!tenant && podeEditarNegocio(tenant.role)}
                    aceitaSoltar={!!origemDoArrasto && !ehTerminal(origemDoArrasto) && origemDoArrasto.id !== etapa.id}
                    podeRenomear={!!tenant && podeRenomearEtapa(tenant.role) && !etapa.isSystem}
                    aoSoltar={(id) => {
                      const deal = negocios.find((n) => n.id === id);
                      if (deal) mudarDeFase(deal, destinoDaColuna(etapa));
                    }}
                    aoRenomear={(t) => void renomearColuna(etapa.id, t)}
                    mostrados={cards.length}
                    carregandoMais={maisEm === etapa.id}
                    aoVerMais={() =>
                      void verMais(etapa.id).then((ok) => {
                        if (!ok) toast.error('Não carregou mais negócios. Tentar de novo.');
                      })
                    }
                  >
                    {cards.map((deal) => (
                      <CardDoNegocio
                        key={deal.id}
                        negocio={deal}
                        etapa={etapa}
                        destinos={ehTerminal(etapa) ? [] : destinosAbertos.filter((d) => d.id !== etapa.id)}
                        agora={agora}
                        aoAbrir={() => setAberto(deal.id)}
                        aoMover={(stageId) => mudarDeFase(deal, { fase: 'etapa', stageId })}
                        aoGanhar={() => mudarDeFase(deal, { fase: 'ganho' })}
                        aoPerder={() => mudarDeFase(deal, { fase: 'perdido' })}
                        aoArrastar={(ativo) => setArrastado(ativo ? deal.id : null)}
                        podeMexer={!!tenant && podeEditarNegocio(tenant.role)}
                        temAnuncio={!!anuncios.get(deal.id)}
                      />
                    ))}
                  </ColunaDoFunil>
                );
              })}
            </div>
          </>
        )}
      </div>

      {painelUsado && (
        <Suspense fallback={null}>
          <DrawerDoNegocio
            negocio={negocioAberto}
            etapa={negocioAberto ? etapaPorId.get(negocioAberto.stageId ?? '') : undefined}
            agora={agora}
            fuso={fuso}
            aoFechar={() => setAberto(null)}
            aoGanhar={() => negocioAberto && mudarDeFase(negocioAberto, { fase: 'ganho' })}
            aoPerder={() => negocioAberto && mudarDeFase(negocioAberto, { fase: 'perdido' })}
            etapasPorId={nomeDaEtapaPorId}
            aoMudarValor={mudarValorDoAberto}
            podeEditar={!!tenant && podeEditarNegocio(tenant.role)}
            equipe={responsaveisAtivos}
            aoEditar={editarAberto}
            destinosAbertos={destinosAbertos}
            aoReabrir={reabrirAberto}
            anuncio={negocioAberto ? anuncios.get(negocioAberto.id) : undefined}
          />
        </Suspense>
      )}
      {novoUsado && (
        <Suspense fallback={null}>
          <NovoNegocio aberto={criandoNovo} equipe={responsaveisAtivos} voltarPara={botaoDoNovo.current} aoFechar={() => setCriandoNovo(false)} aoCriar={criarNovo} />
        </Suspense>
      )}
      {valorUsado && (
        <Suspense fallback={null}>
          <ModalValorDaVenda
            empresa={empresa}
            titulo={negocioGanhando ? nomeDoNegocio(negocioGanhando) : ''}
            valorDoNegocio={negocioGanhando?.value ?? null}
            comCatalogo={comCatalogo}
            aberto={negocioGanhando !== null}
            aoCancelar={() => setGanhando(null)}
            aoConfirmar={(resposta) => (negocioGanhando ? concluirGanho(negocioGanhando, resposta) : Promise.resolve(null))}
          />
        </Suspense>
      )}
      {perdidoUsado && (
        <Suspense fallback={null}>
          <ModalPerdido nome={negocioPerdendo ? nomeDoNegocio(negocioPerdendo) : ''} aberto={negocioPerdendo !== null} aoFechar={() => setPerdendo(null)} aoConfirmar={perder} />
        </Suspense>
      )}
    </>
  );
}
