import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { MessagesSquare } from 'lucide-react';
import { ConversaAberta } from '@/components/atendimento/ConversaAberta';
import { ListaDeConversas, nomeDaConversa } from '@/components/atendimento/ListaDeConversas';
import { NegocioDaConversa } from '@/components/atendimento/NegocioDaConversa';
import { NotasDoContato } from '@/components/atendimento/NotasDoContato';
import { PainelDoContato } from '@/components/atendimento/PainelDoContato';
import { AvisoSemFuso } from '@/components/layout/AvisoSemFuso';
import { CabecalhoTela } from '@/components/layout/CabecalhoTela';
import { Button } from '@/components/ui/button';
import { useAnunciosDosNegocios } from '@/hooks/useAnunciosDosNegocios';
import { useAtendimento } from '@/hooks/useAtendimento';
import { useAuth } from '@/hooks/useAuth';
import { useEstadosDosNegocios } from '@/hooks/useEstadosDosNegocios';
import { useNegocioDaConversa } from '@/hooks/useNegocioDaConversa';
import { useNotasDaConversa } from '@/hooks/useNotasDaConversa';
import { useTitulo } from '@/hooks/useTitulo';
import { podeConfigurar, podeEditarNegocio } from '@/lib/acesso';
import { avisoDaPasta, contarPastas, filtrarConversas, pastaDaUrl, type Pasta } from '@/lib/atendimento';
import { etiquetaDoNegocio } from '@/lib/estadoDoNegocio';
import { cn } from '@/lib/utils';

// F110: a confirmação de "Assumir" e a gaveta do contato baixam no primeiro clique (e ficam
// montadas depois, para o fechar continuar animado).
const ConfirmarAssumir = lazy(() => import('@/components/atendimento/ConfirmarAssumir'));
const GavetaDoContato = lazy(() => import('@/components/atendimento/GavetaDoContato'));
// F155: os modais do Ganho (valor + produto) e do Perdido (motivo), os mesmos do Pipeline, e o
// "Nova tarefa" (CriarAtividade, F107) baixam só no primeiro uso.
const ModalValorDaVenda = lazy(() => import('@/components/pipeline/ModalValorDaVenda').then((m) => ({ default: m.ModalValorDaVenda })));
const ModalPerdido = lazy(() => import('@/components/pipeline/ModalPerdido').then((m) => ({ default: m.ModalPerdido })));
const CriarAtividade = lazy(() => import('@/components/atividades/CriarAtividade').then((m) => ({ default: m.CriarAtividade })));

// docs/03-FLUXO.md §6 · Atendimento (D23.1): lista, conversa e painel do contato lado a
// lado; abaixo de 768 px, lista OU conversa (docs/04-DESIGN.md §4), com voltar; o
// painel vira gaveta abaixo de 1280 px. D23.2: a conversa abre pelo id mesmo fora das 50,
// a pasta vem do endereço (`?pasta=`) e "Sem responsável" tem contagem e lista próprias
// (contrato item 3); contato apagado e origem no cabeçalho e no painel.
export default function Atendimento() {
  useTitulo('Atendimento');
  const { conversationId } = useParams();
  const abertaId = conversationId ?? null;
  const navigate = useNavigate();
  const { search } = useLocation();
  const [params, setParams] = useSearchParams();
  const pasta = pastaDaUrl(params.get('pasta'));
  const setPasta = (p: Pasta) =>
    setParams(
      (atual) => {
        const novo = new URLSearchParams(atual);
        if (p === 'todas') novo.delete('pasta');
        else novo.set('pasta', p);
        return novo;
      },
      { replace: true },
    );
  const { tenant, session } = useAuth();
  // Esconder é só a tela: quem recusa é a RLS (viewer só lê) e a `transfer_conversation`.
  const podeAgir = !!tenant && tenant.role !== 'viewer';
  const a = useAtendimento(abertaId, pasta);
  const [busca, setBusca] = useState('');
  const [detalhes, setDetalhes] = useState(false);
  const [confirmarAssumir, setConfirmarAssumir] = useState(false);
  const [gavetaUsada, setGavetaUsada] = useState(false);
  const [confirmacaoUsada, setConfirmacaoUsada] = useState(false);
  if (detalhes && !gavetaUsada) setGavetaUsada(true);
  if (confirmarAssumir && !confirmacaoUsada) setConfirmacaoUsada(true);

  // F155 · O negócio da conversa aberta (etapa, valor, próxima tarefa) no painel do contato.
  const empresa = tenant?.tenantId ?? '';
  const n = useNegocioDaConversa(empresa, a.aberta?.contactId ?? null);
  // #28 (PORT-A2, e60/e64): o anúncio do negócio aberto (mesma RPC/hook do #5 no Pipeline),
  // para o painel mostrar o NOME do anúncio, não só plataforma + campanha.
  const anunciosDaConversa = useAnunciosDosNegocios([n.negocio?.id]);
  const anuncioDaConversa = n.negocio?.id ? anunciosDaConversa.get(n.negocio.id) ?? null : null;
  // F155b · As notas do contato (painel e a aba "Nota interna"): com a conversa e o negócio aberto.
  const notas = useNotasDaConversa(empresa, a.aberta?.contactId ?? null);
  const salvarNota = async (texto: string): Promise<string | null> => {
    const r = await notas.gravar(texto, { conversaId: a.aberta?.id ?? null, negocioId: n.negocio?.id ?? null, autorId: session?.user.id ?? null });
    return 'frase' in r ? r.frase : null;
  };
  const [tarefa, setTarefa] = useState<{ aberta: boolean; voltarPara: HTMLElement | null }>({ aberta: false, voltarPara: null });
  const [ganhoUsado, setGanhoUsado] = useState(false);
  const [perdaUsada, setPerdaUsada] = useState(false);
  const [tarefaUsada, setTarefaUsada] = useState(false);
  if (n.ganhando && !ganhoUsado) setGanhoUsado(true);
  if (n.perdendo && !perdaUsada) setPerdaUsada(true);
  if (tarefa.aberta && !tarefaUsada) setTarefaUsada(true);
  // Trocar de conversa ou de empresa fecha o "Nova tarefa" do negócio de antes.
  const [tarefaDe, setTarefaDe] = useState(`${empresa}|${a.aberta?.id ?? ''}`);
  if (tarefaDe !== `${empresa}|${a.aberta?.id ?? ''}`) {
    setTarefaDe(`${empresa}|${a.aberta?.id ?? ''}`);
    if (tarefa.aberta) setTarefa({ aberta: false, voltarPara: null });
  }

  const sr = a.semResponsavel;
  // #47 (e75): estado do negócio mais recente de cada contato da lista (etiqueta Ganho/Perdido),
  // em lote; os mesmos contatos de `contagens`/`visiveis` abaixo, mais o da conversa aberta
  // (pode estar fora das 50 carregadas, D23.2).
  const idsDaLista = useMemo(
    () => [...a.conversas.map((c) => c.contactId), ...sr.itens.map((c) => c.contactId), a.aberta?.contactId ?? null],
    [a.conversas, sr.itens, a.aberta],
  );
  const estadosDosNegocios = useEstadosDosNegocios(empresa || null, idsDaLista);
  const negocioDoContato = useCallback((contactId: string) => etiquetaDoNegocio(estadosDosNegocios.estados.get(contactId)), [estadosDosNegocios.estados]);
  const contatoAberto = a.aberta?.contactId ?? null;
  const ganharEAtualizar: typeof n.ganhar = async (resposta) => {
    const erro = await n.ganhar(resposta);
    if (!erro && contatoAberto) estadosDosNegocios.recarregar(contatoAberto);
    return erro;
  };
  const perderEAtualizar: typeof n.perder = async (motivoId) => {
    const erro = await n.perder(motivoId);
    if (!erro && contatoAberto) estadosDosNegocios.recarregar(contatoAberto);
    return erro;
  };

  // "Sem responsável" conta pelo banco (contrato item 3), nunca pelas 50 da lista.
  const contagens = useMemo(() => ({ ...contarPastas(a.conversas, a.meuId), 'sem-responsavel': sr.total }), [a.conversas, a.meuId, sr.total]);
  const naPastaSR = pasta === 'sem-responsavel';
  // #10 (PORT-A2, e48): busca no servidor (`a.buscar`/`a.buscaItens`), até 200 contatos; sem
  // termo, a lista paginada de sempre (ou "Sem responsável", que tem a própria contagem).
  const buscando = busca.trim().length > 0;
  const daLista = buscando ? a.buscaItens : naPastaSR ? sr.itens : a.conversas;
  const visiveis = useMemo(() => filtrarConversas(daLista, pasta, buscando ? '' : busca, a.meuId), [daLista, pasta, busca, buscando, a.meuId]);
  const aberta = a.aberta;
  const ia = a.nomeDaIa ? `com a ${a.nomeDaIa}` : 'com a IA';
  // #20 (e71): nome de quem mandou a última mensagem, pelo user_id (metadata.enviado_por) —
  // igual a ChatInterface.tsx:143 da main, mas por `equipe` (team_members.user_id).
  const nomePorUsuario = useMemo(
    () => new Map(a.equipe.filter((m) => m.userId).map((m) => [m.userId as string, m.name])),
    [a.equipe],
  );
  const nomeDoUsuario = useCallback((userId: string) => nomePorUsuario.get(userId) ?? null, [nomePorUsuario]);

  // A pasta e a busca do endereço vão junto ao abrir e ao voltar.
  const abrir = (id: string) => {
    navigate(`/atendimento/${id}${search}`);
    setDetalhes(false);
  };
  const voltar = () => navigate(`/atendimento${search}`);

  const painel = aberta && (
    <PainelDoContato
      conversa={aberta}
      contato={a.contatoDaAberta}
      anuncio={anuncioDaConversa}
      equipe={a.equipe}
      meuId={a.meuId}
      nomeDaIa={a.nomeDaIa}
      podeAgir={podeAgir}
      aoAssumir={() => setConfirmarAssumir(true)}
      aoDevolver={() => void a.devolver()}
      aoTransferir={(id) => void a.transferir(id)}
      negocio={
        <NegocioDaConversa
          carga={n.carga}
          negocio={n.negocio}
          etapas={n.etapas}
          tarefas={n.tarefas}
          fuso={a.fuso}
          // F187: a fase e o valor do negócio pela regra do Pipeline (`podeEditarNegocio`).
          podeAgir={!!tenant && podeEditarNegocio(tenant.role)}
          aoMudarEtapa={n.mudarEtapa}
          aoSalvarValor={n.salvarValor}
          aoNovaTarefa={(botao) => setTarefa({ aberta: true, voltarPara: botao })}
          tentarDeNovo={n.tentarDeNovo}
        />
      }
      notas={<NotasDoContato carga={notas.carga} notas={notas.notas} fuso={a.fuso} podeAnotar={podeAgir} aoSalvar={salvarNota} tentarDeNovo={notas.tentarDeNovo} />}
    />
  );

  return (
    <div className="flex h-[calc(100dvh-2*var(--page-gap))] min-h-[480px] flex-col gap-4">
      <CabecalhoTela
        titulo="Atendimento"
        subtituloDeDuasLinhas
        subtitulo={
          a.carga === 'pronto'
            ? [
                `${contagens.todas} ${contagens.todas >= 50 ? 'conversas mais recentes' : contagens.todas === 1 ? 'conversa' : 'conversas'}`,
                `${contagens.ia} ${ia}`,
                sr.total === null ? null : `${sr.total} sem responsável`,
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
      />

      {a.fusoLido && !a.fuso && (
        <AvisoSemFuso falhou={a.fusoFalhou} oQue="ver os horários das mensagens" podeConfigurar={!!tenant && podeConfigurar(tenant.role)} tentarDeNovo={a.tentarDeNovo} />
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-pagina md:grid-cols-[minmax(280px,320px)_minmax(0,1fr)] xl:grid-cols-[320px_minmax(0,1fr)_290px]">
        <div className={cn('min-h-0', abertaId ? 'hidden md:grid' : 'grid')}>
          <ListaDeConversas
            carga={buscando ? a.buscaCarga : naPastaSR ? (a.carga === 'pronto' ? sr.carga : a.carga) : a.carga}
            tentarDeNovo={buscando ? () => a.buscar(busca) : naPastaSR && a.carga === 'pronto' ? a.tentarPastaDeNovo : a.tentarDeNovo}
            todas={a.conversas.length}
            aviso={naPastaSR && sr.carga === 'pronto' && !busca.trim() ? avisoDaPasta(sr.total, sr.itens.length) : null}
            visiveis={visiveis}
            contagens={contagens}
            pasta={pasta}
            aoPasta={setPasta}
            busca={busca}
            aoBuscar={(b) => {
              setBusca(b);
              a.buscar(b);
            }}
            temMais={!buscando && !naPastaSR && a.temMaisConversas}
            carregandoMais={a.carregandoMaisConversas}
            aoCarregarMais={a.carregarMaisConversas}
            abertaId={abertaId}
            aoAbrir={abrir}
            meuId={a.meuId}
            nomeDoMembro={a.nomeDoMembro}
            meuUserId={session?.user.id ?? null}
            nomeDoUsuario={nomeDoUsuario}
            negocioDoContato={negocioDoContato}
            fuso={a.fuso}
            podeAgir={podeAgir}
            aoMarcarNaoLida={a.alternarNaoLida}
          />
        </div>

        <div className={cn('min-h-0', abertaId ? 'grid' : 'hidden md:grid')}>
          {aberta ? (
            <ConversaAberta
              conversa={aberta}
              apagado={!!a.contatoDaAberta?.apagadoEm}
              meuId={a.meuId}
              nomeDoMembro={a.nomeDoMembro}
              nomeDaIa={a.nomeDaIa}
              fuso={a.fuso}
              canal={a.canal}
              carga={a.cargaConversa}
              tentarDeNovo={a.tentarConversaDeNovo}
              mensagens={a.mensagens}
              temAnteriores={a.temAnteriores}
              carregandoAnteriores={a.carregandoAnteriores}
              aoCarregarAnteriores={() => void a.carregarAnteriores()}
              podeAgir={podeAgir}
              aoVoltar={voltar}
              aoDetalhes={() => setDetalhes(true)}
              aoAssumir={() => setConfirmarAssumir(true)}
              aoDevolver={() => void a.devolver()}
              aoEnviar={(t) => void a.enviar(t)}
              aoReenviar={a.reenviar}
              aoAnexar={a.enviarAnexo}
              aoGravar={a.enviarAudio}
              foraDaJanela={a.foraDaJanela}
              aoEnviarModelo={(previa, modelo) => a.enviar(previa, null, modelo)}
              aoSalvarNota={salvarNota}
            />
          ) : (
            <div className="vidro flex flex-col items-center justify-center gap-3 rounded-panel p-6 text-center">
              <MessagesSquare className="size-6 text-primary-text" aria-hidden="true" />
              <p role={a.cargaDaAberta === 'erro' || a.cargaDaAberta === 'sem-acesso' ? 'alert' : undefined} className="max-w-[340px] text-body text-text-muted">
                {a.cargaDaAberta === 'sem-acesso'
                  ? 'Esta conversa não existe ou você não tem acesso a ela.'
                  : a.cargaDaAberta === 'erro'
                    ? 'Não carregou a conversa.'
                    : abertaId
                      ? 'Carregando a conversa…'
                      : 'Escolha uma conversa à esquerda.'}
              </p>
              {a.cargaDaAberta === 'erro' && (
                <Button variant="secondary" size="sm" onClick={a.tentarAbertaDeNovo}>
                  Tentar de novo
                </Button>
              )}
              {(a.cargaDaAberta === 'sem-acesso' || a.cargaDaAberta === 'erro') && (
                <button type="button" onClick={voltar} className="text-body font-bold text-primary-text underline underline-offset-4 md:hidden">
                  Voltar para a lista
                </button>
              )}
            </div>
          )}
        </div>

        {aberta && (
          <aside aria-label="Contato" className="vidro hidden min-h-0 overflow-y-auto rounded-panel p-4 xl:block">
            {painel}
          </aside>
        )}
      </div>

      {gavetaUsada && (
        <Suspense fallback={null}>
          <GavetaDoContato aberta={detalhes && !!aberta} aoMudar={setDetalhes}>
            {painel}
          </GavetaDoContato>
        </Suspense>
      )}

      {confirmacaoUsada && (
        <Suspense fallback={null}>
          <ConfirmarAssumir aberto={confirmarAssumir} aoMudar={setConfirmarAssumir} aoAssumir={() => void a.assumir()} />
        </Suspense>
      )}

      {ganhoUsado && (
        <Suspense fallback={null}>
          <ModalValorDaVenda
            empresa={empresa}
            titulo={aberta ? nomeDaConversa(aberta) : ''}
            valorDoNegocio={n.negocio?.value ?? null}
            comCatalogo={n.comCatalogo}
            aberto={n.ganhando}
            aoCancelar={n.cancelarGanho}
            aoConfirmar={ganharEAtualizar}
          />
        </Suspense>
      )}
      {perdaUsada && (
        <Suspense fallback={null}>
          <ModalPerdido nome={aberta ? nomeDaConversa(aberta) : ''} aberto={n.perdendo} aoFechar={n.cancelarPerda} aoConfirmar={perderEAtualizar} />
        </Suspense>
      )}
      {tarefaUsada && a.fuso && (
        <Suspense fallback={null}>
          <CriarAtividade
            aberto={tarefa.aberta && !!n.negocio}
            fuso={a.fuso}
            negocio={n.negocio && aberta ? { id: n.negocio.id, titulo: nomeDaConversa(aberta) } : undefined}
            voltarPara={tarefa.voltarPara}
            aoFechar={() => setTarefa((t) => ({ ...t, aberta: false }))}
            aoCriar={() => n.relerTarefas()}
          />
        </Suspense>
      )}
    </div>
  );
}
