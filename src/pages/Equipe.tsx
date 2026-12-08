import { lazy, Suspense, useMemo, useRef, useState } from 'react';
import { ArrowRight, Ellipsis, Plus, Search, UserPlus, Users } from 'lucide-react';
import { toast } from '@/lib/avisos';
import { CabecalhoTela } from '@/components/layout/CabecalhoTela';
import { CartaoDaMeta } from '@/components/equipe/CartaoDaMeta';
import { CartaoDaPessoa } from '@/components/equipe/CartaoDaPessoa';
import { ConvitesPendentes } from '@/components/equipe/ConvitesPendentes';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { useEquipe } from '@/hooks/useEquipe';
import { useTitulo } from '@/hooks/useTitulo';
import { reais } from '@/lib/dashboard';
import { agruparPorTime, filtrarPessoas, nomeDaPessoa, ordenarPessoas, papeisDoConvite, pessoasNoTexto, podeMexerEm, textoDoConvite, textoDoErro, type PessoaRoteada, type Papel } from '@/lib/equipe';
import { lerDaEmpresa, type DaEmpresa } from '@/lib/porEmpresa';
import { cn } from '@/lib/utils';
import { diaNoFuso } from '@/services/api';
import { type ConviteDaEquipe, type LinhaDeRoteamento, type MembroDaEquipe } from '@/services/frente/equipe';

// docs/03-FLUXO.md §13 · Equipe (D19, referência docs/design/v15/equipe-*.html): tudo o
// que src/components/Team.tsx da origin/main faz — quem tem acesso, o papel, remover,
// convidar, os convites pendentes (copiar link, reenviar, cancelar), entregar a empresa ao
// cliente (D19a) e, na D19b, os times, as funções, o time e a função de cada pessoa e a
// meta do mês (o mesmo modal do Dashboard). Owner e admin mexem; agent e viewer só veem.

// F96: "Times e funções", "Remover" e "Entregar ao cliente" só baixam quando abrem (a rota
// estava a 0,93 kB do limite de 150). O clique baixa o pedaço (uma vez) e só então abre: o
// modal é uma camada por cima, a página não muda de lugar.
const carregarModalDosTimes = () => import('@/components/equipe/ModalTimesEFuncoes');
const carregarModaisDeSaida = () => import('@/components/equipe/ModaisDeSaida');
// F149: o convite e a meta também baixam no primeiro clique (como os outros modais, F96), e o menu
// "Adicionar pessoa" das colunas também (um botão igual até o primeiro clique).
const carregarModalConvidar = () => import('@/components/equipe/ModaisDaEquipe');
const carregarModalDaMeta = () => import('@/components/dashboard/ModalDaMeta');
const ModalConvidar = lazy(() => carregarModalConvidar().then((m) => ({ default: m.ModalConvidar })));
const ModalDaMeta = lazy(() => carregarModalDaMeta().then((m) => ({ default: m.ModalDaMeta })));
const MenuAdicionarPessoa = lazy(() => import('@/components/equipe/MenuAdicionarPessoa'));
const ModalTimesEFuncoes = lazy(() => carregarModalDosTimes().then((m) => ({ default: m.ModalTimesEFuncoes })));
const ConfirmarRemover = lazy(() => carregarModaisDeSaida().then((m) => ({ default: m.ConfirmarRemover })));
const ModalEntregar = lazy(() => carregarModaisDeSaida().then((m) => ({ default: m.ModalEntregar })));

type PessoaDaTela = PessoaRoteada<MembroDaEquipe, LinhaDeRoteamento>;

export default function Equipe() {
  useTitulo('Equipe');
  const { tenant, session, relerPapel } = useAuth();
  const eu = session?.user.id ?? null;
  const meuPapel: Papel = tenant?.role ?? 'viewer';
  const e = useEquipe();
  const [busca, setBusca] = useState('');
  // Modais e ações em andamento, marcados com a empresa: na troca, nada da anterior fica aberto.
  const [convidando, setConvidando] = useState<DaEmpresa<boolean> | null>(null);
  const [removendo, setRemovendo] = useState<DaEmpresa<MembroDaEquipe> | null>(null);
  const [entregando, setEntregando] = useState<DaEmpresa<boolean> | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const voltarPara = useRef<HTMLElement | null>(null);
  const [sobDemanda, setSobDemanda] = useState(false);
  /** Baixa os modais sob demanda (só na primeira vez) e então abre; falhou, avisa e não abre. */
  const abrirSobDemanda = async (botao: HTMLElement | null, f: () => void) => {
    voltarPara.current = botao;
    try {
      await Promise.all([carregarModalDosTimes(), carregarModaisDeSaida(), carregarModalConvidar(), carregarModalDaMeta()]);
    } catch {
      toast.error('Não deu para abrir. Tente de novo.');
      return;
    }
    setSobDemanda(true);
    f();
  };
  const modalConvidar = lerDaEmpresa(convidando, e.empresa, false);
  const modalRemover = lerDaEmpresa<MembroDaEquipe | null>(removendo, e.empresa, null);
  const modalEntregar = lerDaEmpresa(entregando, e.empresa, false);
  const [timesAberto, setTimesAberto] = useState<DaEmpresa<'times' | 'funcoes'> | null>(null);
  const [metaAberta, setMetaAberta] = useState<DaEmpresa<boolean> | null>(null);
  const modalTimes = lerDaEmpresa<'times' | 'funcoes' | null>(timesAberto, e.empresa, null);
  const modalMeta = lerDaEmpresa(metaAberta, e.empresa, false);
  const abrirTimes = (botao: HTMLElement) => void abrirSobDemanda(botao, () => setTimesAberto({ empresa: e.empresa, valor: 'times' }));

  const diaDe = (iso: string) => (e.fuso ? diaNoFuso(e.fuso, new Date(iso)) : null);
  const pessoas = useMemo(() => (e.membros.st === 'pronto' ? ordenarPessoas(filtrarPessoas(e.membros.valor, busca)) : []), [e.membros, busca]);
  const total = e.membros.st === 'pronto' ? e.membros.valor.length : 0;
  const org = useMemo(() => (e.organizacao.st === 'pronto' ? e.organizacao.valor : { linhas: [], times: [], funcoes: [] }), [e.organizacao]);
  const grupos = useMemo(() => agruparPorTime(pessoas, org.linhas, org.times), [pessoas, org]);
  // "N pessoas" contado das linhas de roteamento carregadas (Team.tsx:262-263), sem a busca.
  const noTime = (id: string) => org.linhas.filter((l) => l.timeId === id).length;
  const naFuncao = (id: string) => org.linhas.filter((l) => l.funcaoId === id).length;
  const hoje = e.fuso ? diaNoFuso(e.fuso) : null;

  /** Resultado do `invite-member`: por e-mail, ou o link na área de transferência. */
  const aposConvite = async (email: string, r: Awaited<ReturnType<typeof e.convidar>>): Promise<string | null> => {
    if (r === null) return null;
    if ('error' in r) return textoDoConvite(r.error);
    if (r.envio === 'email') {
      toast.success(`Convite enviado por e-mail para ${email}.`);
      return null;
    }
    try {
      await navigator.clipboard.writeText(r.link);
      toast.warning('O e-mail não foi enviado. Link copiado: envie para a pessoa.');
    } catch {
      toast.warning('O e-mail não foi enviado. Copie o link na lista de convites pendentes.');
    }
    return null;
  };

  const convidar = async (email: string, papel: Papel) => {
    const r = await e.convidar(email, papel);
    const erro = await aposConvite(email.trim().toLowerCase(), r);
    if (!erro) setConvidando(null);
    return erro;
  };
  const reenviar = async (c: ConviteDaEquipe) => {
    setOcupado(c.id);
    const erro = await aposConvite(c.email, await e.convidar(c.email, c.papel));
    setOcupado(null);
    if (erro) toast.error(erro);
  };
  const cancelar = async (c: ConviteDaEquipe) => {
    setOcupado(c.id);
    const r = await e.cancelar(c.id);
    setOcupado(null);
    if (r === null) return;
    if ('error' in r) toast.error(textoDoErro(r.error, 'convite'));
    else toast.success('Convite cancelado.');
  };
  // Igual a Team.tsx:469-477: o link vai só para a área de transferência.
  const copiar = async (c: ConviteDaEquipe) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/convite/${c.token}`);
      toast.success('Link copiado.');
    } catch {
      toast.error('Não deu para copiar o link. Tente de novo.');
    }
  };
  const mudarPapel = async (m: MembroDaEquipe, papel: Papel) => {
    if (papel === m.papel) return;
    setOcupado(m.id);
    const r = await e.trocarPapel(m.userId, papel);
    setOcupado(null);
    if (r === null) return;
    if ('error' in r) toast.error(textoDoErro(r.error, 'papel'));
    else toast.success('Papel atualizado.');
  };
  const remover = async (): Promise<string | null> => {
    if (!modalRemover) return null;
    const r = await e.remover(modalRemover.userId);
    if (r === null) return null;
    if ('error' in r) return textoDoErro(r.error, 'remover');
    toast.success('Membro removido.');
    setRemovendo(null);
    return null;
  };
  const entregar = async (): Promise<string | null> => {
    const r = await e.entregar();
    if (r === null) return null;
    if ('error' in r) return textoDoErro(r.error, 'entregar', r.detalhe);
    setEntregando(null);
    toast.success('Empresa entregue. Agora você é Administrador e saiu do atendimento.');
    // O papel muda na hora: a tela tira as ações de Responsável pela conta.
    relerPapel();
    return null;
  };

  // D19b · time e função da pessoa (Team.tsx:456-466: "Roteamento atualizado").
  const rotear = async (m: MembroDaEquipe, linhaId: string, mudou: { timeId: string | null } | { funcaoId: string | null }) => {
    setOcupado(m.id);
    const r = await e.definirRoteamento(linhaId, mudou);
    setOcupado(null);
    if (r === null) return;
    if ('error' in r) toast.error(textoDoErro(r.error, 'papel'));
    else toast.success('Roteamento atualizado.');
  };
  /** Times e funções: devolve o texto do erro, ou null quando gravou. */
  const gravou = (r: { ok: true } | { ok: false; error: 'forbidden' | 'unknown' } | null) => (r === null || !('error' in r) ? null : textoDoErro(r.error, 'papel'));
  const salvarMeta = async (valor: number): Promise<string | null> => {
    try {
      const salvo = await e.salvarMeta(valor);
      if (salvo === null) return null;
      setMetaAberta(null);
      toast.success(`Meta salva: ${reais(salvo)}.`);
      return null;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      console.error('[Equipe] meta não salva:', { code });
      return code === '42501' ? 'Você não tem permissão para alterar a meta.' : 'Não deu para salvar a meta. Tentar de novo.';
    }
  };

  const cartao = ({ membro: m, linha }: PessoaDaTela) => (
    <CartaoDaPessoa
      key={m.id}
      membro={m}
      souEu={m.userId === eu}
      podeMexer={podeMexerEm(meuPapel, eu, m)}
      diaDeEntrada={diaDe(m.entrouEm)}
      mudando={ocupado === m.id}
      aoMudarPapel={(p) => void mudarPapel(m, p)}
      aoRemover={(botao) => void abrirSobDemanda(botao, () => setRemovendo({ empresa: e.empresa, valor: m }))}
      rota={{ pendente: !linha, timeId: linha?.timeId ?? null, funcaoId: linha?.funcaoId ?? null }}
      times={org.times}
      funcoes={org.funcoes}
      podeRotear={e.gerencia && !!linha}
      aoMudarTime={(timeId) => linha && void rotear(m, linha.id, { timeId })}
      aoMudarFuncao={(funcaoId) => linha && void rotear(m, linha.id, { funcaoId })}
    />
  );

  return (
    <div className="flex flex-col gap-4">
      <CabecalhoTela
        titulo="Equipe"
        subtitulo="Quem vende, em qual time, e quanto falta pra meta"
        acoes={
          e.gerencia && (
            <div className="flex flex-wrap gap-2 max-md:w-full max-md:[&>*]:flex-1">
              <Button type="button" variant="secondary" onClick={(ev) => abrirTimes(ev.currentTarget)}>
                <Users aria-hidden="true" />
                Times e funções
              </Button>
              {meuPapel === 'owner' && (
                <Button type="button" variant="secondary" onClick={(ev) => void abrirSobDemanda(ev.currentTarget, () => setEntregando({ empresa: e.empresa, valor: true }))}>
                  <ArrowRight aria-hidden="true" />
                  Entregar ao cliente
                </Button>
              )}
              <Button type="button" variant="primary" onClick={(ev) => void abrirSobDemanda(ev.currentTarget, () => setConvidando({ empresa: e.empresa, valor: true }))}>
                <UserPlus aria-hidden="true" />
                Convidar pessoa
              </Button>
            </div>
          )
        }
      />

      <div className="grid gap-4 md:grid-cols-3">
        <CartaoDaMeta
          // F114: o cartão espera o fuso também (os dias que faltam mudam a altura do texto).
          carga={e.fusoLido ? e.meta : { st: 'carregando' }}
          hoje={hoje}
          soOValor={meuPapel === 'agent'}
          largo={!e.gerencia}
          podeAlterar={e.gerencia}
          aoAlterar={(botao) => void abrirSobDemanda(botao, () => setMetaAberta({ empresa: e.empresa, valor: true }))}
          tentarDeNovo={e.tentarDeNovo}
        />
        {e.gerencia && <ConvitesPendentes carga={e.convites} diaDe={diaDe} ocupado={ocupado} aoCopiar={copiar} aoReenviar={reenviar} aoCancelar={cancelar} tentarDeNovo={e.tentarDeNovo} />}
      </div>

      <section aria-labelledby="titulo-times" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-1">
          <h2 id="titulo-times" className="text-body-strong text-text">
            Times <span className="font-normal text-text-muted">como a equipe está organizada</span>
          </h2>
          <label className="vidro-controle ml-auto flex h-[38px] min-w-0 flex-[0_1_320px] items-center gap-2 px-3 text-text-faint max-md:flex-[1_1_100%]">
            <Search className="size-4 shrink-0" aria-hidden="true" />
            <input
              type="search"
              value={busca}
              onChange={(ev) => setBusca(ev.target.value)}
              placeholder="Buscar por nome ou e-mail"
              aria-label="Buscar pessoa"
              className="min-w-0 flex-1 bg-transparent text-body text-text outline-none placeholder:text-text-faint max-md:text-[16px]"
            />
          </label>
        </div>

        {e.membros.st === 'carregando' || e.organizacao.st === 'carregando' ? (
          <div aria-busy="true" aria-label="Carregando a equipe" className="flex gap-3.5 max-md:flex-col">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-[180px] w-[300px] flex-none animate-pulse rounded-panel bg-field max-md:w-full" />
            ))}
          </div>
        ) : e.membros.st === 'erro' || e.organizacao.st === 'erro' ? (
          <div role="alert" className="flex flex-col items-start gap-2 rounded-panel border border-border bg-surface p-5 shadow-card">
            <p className="text-body text-text-muted">{e.membros.st === 'erro' ? 'Não carregou a equipe.' : 'Não carregou os times.'}</p>
            <Button type="button" size="sm" variant="secondary" onClick={e.tentarDeNovo}>
              Tentar de novo
            </Button>
          </div>
        ) : pessoas.length === 0 && busca.trim() ? (
          <p className="rounded-panel border border-border bg-surface p-5 text-center text-body text-text-muted shadow-card">Nada encontrado para "{busca.trim()}".</p>
        ) : (
          <div className="flex items-start gap-3.5 overflow-x-auto px-0.5 pb-3 max-md:flex-col max-md:overflow-visible">
            {grupos.colunas.map(({ time, pessoas: doTime }) => (
              <Coluna
                key={time.id}
                titulo={time.nome}
                cor={time.cor}
                subtitulo={pessoasNoTexto(noTime(time.id))}
                opcoes={e.gerencia ? (botao) => abrirTimes(botao) : undefined}
                adicionar={
                  e.gerencia
                    ? {
                        candidatas: pessoas.flatMap((m) => {
                          const linha = org.linhas.find((l) => (l.email ?? '').trim().toLowerCase() === (m.email ?? '').trim().toLowerCase() && (l.email ?? '').trim());
                          return linha && linha.timeId !== time.id ? [{ membro: m, linha }] : [];
                        }),
                        aoEscolher: (p) => void rotear(p.membro, p.linha!.id, { timeId: time.id }),
                      }
                    : undefined
                }
              >
                {doTime.map(cartao)}
              </Coluna>
            ))}
            <Coluna titulo="Sem time" semTime>
              {grupos.semTime.map(cartao)}
            </Coluna>
            {e.gerencia && (
              <button
                type="button"
                onClick={(ev) => abrirTimes(ev.currentTarget)}
                className="flex min-h-[180px] w-[300px] flex-none flex-col items-center justify-center gap-1 rounded-panel border-[1.5px] border-dashed border-border text-body-strong text-text-muted transition-colors duration-150 ease-out hover:border-border-strong hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:w-full"
              >
                <Plus className="size-5" aria-hidden="true" />
                Criar time
                <span className="text-small font-normal text-text-faint">ex.: Vendas, Pós-venda, Loja 2</span>
              </button>
            )}
          </div>
        )}
        {e.membros.st === 'pronto' && total === 1 && e.gerencia && <p className="px-1 text-small text-text-muted">Convide sua equipe para atender junto.</p>}
        {!e.gerencia && <p className="px-1 text-small text-text-muted">Só o Responsável pela conta e os administradores convidam e removem.</p>}
      </section>

      {sobDemanda && (
        <Suspense fallback={null}>
          <ModalConvidar aberto={modalConvidar} papeis={papeisDoConvite(meuPapel)} voltarPara={voltarPara.current} aoFechar={() => setConvidando(null)} aoEnviar={convidar} />
          <ModalDaMeta
            aberto={modalMeta && e.gerencia}
            metaAtual={e.meta.st === 'pronto' ? e.meta.valor.meta : null}
            voltarPara={voltarPara.current}
            aoFechar={() => setMetaAberta(null)}
            aoSalvar={salvarMeta}
          />
          <ConfirmarRemover nome={modalRemover ? nomeDaPessoa(modalRemover) : null} voltarPara={voltarPara.current} aoFechar={() => setRemovendo(null)} aoRemover={remover} />
          <ModalTimesEFuncoes
            aberto={modalTimes !== null && e.gerencia}
            abaInicial={modalTimes ?? 'times'}
            times={org.times.map((t) => ({ id: t.id, nome: t.nome, descricao: t.descricao, cor: t.cor, pessoas: noTime(t.id) }))}
            funcoes={org.funcoes.map((f) => ({ id: f.id, nome: f.nome, descricao: f.descricao, pessoas: naFuncao(f.id) }))}
            voltarPara={voltarPara.current}
            aoFechar={() => setTimesAberto(null)}
            aoCriar={async (tipo, d) => gravou(tipo === 'times' ? await e.criarTime({ nome: d.nome, descricao: d.descricao, cor: d.cor ?? '' }) : await e.criarFuncao(d))}
            aoAlterar={async (tipo, id, d) => gravou(tipo === 'times' ? await e.alterarTime(id, d) : await e.alterarFuncao(id, d))}
            aoDesativar={async (tipo, id) => gravou(tipo === 'times' ? await e.desativarTime(id) : await e.desativarFuncao(id))}
          />
          <ModalEntregar aberto={modalEntregar && meuPapel === 'owner'} nomeDaEmpresa={tenant?.tenantName ?? ''} voltarPara={voltarPara.current} aoFechar={() => setEntregando(null)} aoEntregar={entregar} />
        </Suspense>
      )}
    </div>
  );
}

/** F149 · o gatilho de "Adicionar pessoa" antes de o menu (MenuAdicionarPessoa) chegar: o mesmo botão. */
function BotaoAdicionarPessoa({ desabilitado, aoClicar }: { desabilitado: boolean; aoClicar?: () => void }) {
  return (
    <Button type="button" variant="secondary" size="sm" className="border-dashed bg-transparent" disabled={desabilitado} aria-haspopup="dialog" aria-expanded={false} onClick={aoClicar}>
      <Plus aria-hidden="true" />
      Adicionar pessoa
    </Button>
  );
}

/** Uma coluna de time (referência v15, `.col`): cor, nome, "{n} pessoa(s)", "Opções do time"
 *  e "Adicionar pessoa"; "Sem time" só com o título. */
function Coluna({
  titulo,
  cor,
  subtitulo,
  semTime,
  opcoes,
  adicionar,
  children,
}: {
  titulo: string;
  cor?: string | null;
  subtitulo?: string;
  semTime?: boolean;
  opcoes?: (botao: HTMLElement) => void;
  adicionar?: { candidatas: PessoaDaTela[]; aoEscolher: (p: PessoaDaTela) => void };
  children: React.ReactNode;
}) {
  const [aberto, setAberto] = useState(false);
  const [menuUsado, setMenuUsado] = useState(false);
  return (
    <section aria-label={titulo} className={cn('flex w-[300px] flex-none flex-col gap-2.5 rounded-panel border bg-surface/60 p-3 shadow-card max-md:w-full', semTime ? 'border-warning/30' : 'border-border')}>
      <div className="flex items-center gap-2.5 px-0.5">
        <span
          aria-hidden="true"
          className={cn('flex size-[34px] shrink-0 items-center justify-center rounded-[10px] text-[12px] font-bold', semTime ? 'bg-warning-soft text-warning' : 'bg-primary text-primary-foreground')}
          style={!semTime && cor ? { background: cor } : undefined}
        >
          {semTime ? <Users className="size-4" /> : titulo.slice(0, 1).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-body-strong text-text">{titulo}</h3>
          {subtitulo && <p className="text-small text-text-muted">{subtitulo}</p>}
        </div>
        {opcoes && (
          <button
            type="button"
            aria-label={`Opções do time ${titulo}`}
            onClick={(ev) => opcoes(ev.currentTarget)}
            className="flex size-[28px] items-center justify-center rounded-control text-text-muted hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:size-touch"
          >
            <Ellipsis className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>
      {children}
      {adicionar &&
        (menuUsado ? (
          // Até o menu chegar, o mesmo botão no lugar (sem pulo de layout).
          <Suspense fallback={<BotaoAdicionarPessoa desabilitado={adicionar.candidatas.length === 0} />}>
            <MenuAdicionarPessoa titulo={titulo} candidatas={adicionar.candidatas} aoEscolher={adicionar.aoEscolher} aberto={aberto} aoMudar={setAberto} />
          </Suspense>
        ) : (
          <BotaoAdicionarPessoa
            desabilitado={adicionar.candidatas.length === 0}
            aoClicar={() => {
              setMenuUsado(true);
              setAberto(true);
            }}
          />
        ))}
    </section>
  );
}
