import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Info, Sparkles, WifiOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { rotuloDoStatus, type MensagemNaTela } from '@/lib/atendimento';
import { diaNoFuso, rotuloDoDia } from '@/lib/datasDaConversa';
import type { AnexoValido } from '@/lib/chatMedia';
import { cn, formatPhone } from '@/lib/utils';
import type { ModeloParaEnviar } from '@/services/api';
import type { UIConversation } from '@/types';
import { BalaoDaMensagem } from './BalaoDaMensagem';
import { CaixaDeResposta } from './CaixaDeResposta';
import { AvatarDoContato, EtiquetaDeApagado, EtiquetaDoStatus, nomeDaConversa } from './ListaDeConversas';

const BOTAO_ICONE =
  'flex size-9 shrink-0 items-center justify-center rounded-control text-text-muted transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch [@media(pointer:coarse)]:min-w-touch';
const LADO = 'inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-small font-bold transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text disabled:pointer-events-none [@media(pointer:coarse)]:min-h-touch';

// docs/03-FLUXO.md §6 (D23.1): cabeçalho com status e a chave {nome da IA} · Você,
// mensagens com "Carregar mensagens anteriores" e o rodapé de resposta.
export function ConversaAberta({
  conversa,
  apagado,
  meuId,
  nomeDoMembro,
  nomeDaIa,
  fuso,
  canal,
  carga,
  tentarDeNovo,
  mensagens,
  temAnteriores,
  carregandoAnteriores,
  aoCarregarAnteriores,
  podeAgir,
  aoVoltar,
  aoDetalhes,
  aoAssumir,
  aoDevolver,
  aoEnviar,
  aoReenviar,
  aoAnexar,
  aoGravar,
  foraDaJanela,
  aoEnviarModelo,
  aoSalvarNota,
}: {
  conversa: UIConversation;
  /** Contato apagado (D23.2, contrato item 5): a etiqueta ao lado do nome. */
  apagado: boolean;
  meuId: string | null;
  nomeDoMembro: (id: string) => string | null;
  nomeDaIa: string;
  /** Fuso da empresa; sem ele (F54), sem horas nem separador de dia. */
  fuso: string | null;
  canal: 'conectado' | 'caiu';
  carga: 'carregando' | 'erro' | 'pronto';
  tentarDeNovo: () => void;
  mensagens: MensagemNaTela[];
  temAnteriores: boolean;
  carregandoAnteriores: boolean;
  aoCarregarAnteriores: () => void;
  podeAgir: boolean;
  aoVoltar: () => void;
  aoDetalhes: () => void;
  aoAssumir: () => void;
  aoDevolver: () => void;
  aoEnviar: (texto: string) => void;
  aoReenviar: (m: MensagemNaTela) => void;
  aoAnexar: (file: File, valido: AnexoValido, legenda: string) => Promise<boolean>;
  aoGravar: (blob: Blob, mime: string) => Promise<void>;
  /** F103: API oficial e o contato sem falar pelo WhatsApp há mais de 24h. */
  foraDaJanela: boolean;
  aoEnviarModelo: (previa: string, modelo: ModeloParaEnviar) => Promise<void> | void;
  /** F155b: a aba "Nota interna" da caixa (devolve a frase do erro, ou null). */
  aoSalvarNota?: (texto: string) => Promise<string | null>;
}) {
  const nome = nomeDaConversa(conversa);
  const status = rotuloDoStatus(conversa, meuId, nomeDoMembro);
  const ia = nomeDaIa || 'IA';
  const ehMinha = !!meuId && conversa.assignedUserId === meuId && conversa.status === 'human';
  const rolagem = useRef<HTMLDivElement>(null);
  const noFim = useRef(true);
  const ultimo = mensagens[mensagens.length - 1]?.id;
  const primeiro = mensagens[0]?.id;
  const alturaAntes = useRef(0);

  // Abre no fim; mensagem nova desce só se a pessoa já estava no fim. Página anterior
  // entrando no topo mantém o ponto de leitura.
  useEffect(() => {
    noFim.current = true;
  }, [conversa.id]);
  useLayoutEffect(() => {
    const el = rolagem.current;
    if (el && noFim.current) el.scrollTop = el.scrollHeight;
  }, [ultimo, conversa.id, carga]);
  // Anexo que carrega depois (foto, player) cresce o conteúdo: quem estava no fim continua no fim.
  const conteudo = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = rolagem.current;
    const dentro = conteudo.current;
    if (!el || !dentro || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(() => {
      if (noFim.current && !alturaAntes.current) el.scrollTop = el.scrollHeight;
    });
    obs.observe(dentro);
    return () => obs.disconnect();
  }, [carga]);
  useLayoutEffect(() => {
    const el = rolagem.current;
    if (el && alturaAntes.current) {
      el.scrollTop += el.scrollHeight - alturaAntes.current;
      alturaAntes.current = 0;
    }
  }, [primeiro]);

  // Prévia da mensagem marcada: rola até a original (que está nesta lista) e destaca.
  const [destacada, setDestacada] = useState<string | null>(null);
  useEffect(() => {
    if (!destacada) return;
    const fim = setTimeout(() => setDestacada(null), 2000);
    return () => clearTimeout(fim);
  }, [destacada]);
  const irParaMensagem = (id: string) => {
    noFim.current = false;
    rolagem.current?.querySelector(`[data-msg-id="${id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setDestacada(id);
  };

  // F104: "Hoje", "Ontem", dia da semana nos últimos 7 dias e depois a data, no fuso da
  // empresa (lib/datasDaConversa.ts da main); sem fuso, nenhum separador.
  let diaAnterior = '';
  const hoje = fuso ? diaNoFuso(new Date(), fuso) : '';

  return (
    <section aria-label={`Conversa com ${nome}`} className="vidro flex min-h-0 flex-col overflow-hidden rounded-panel">
      <header className="flex items-center gap-2.5 border-b border-divisor p-3.5">
        <button type="button" onClick={aoVoltar} aria-label="Voltar para a lista" className={cn(BOTAO_ICONE, 'md:hidden')}>
          <ArrowLeft className="size-[18px]" aria-hidden="true" />
        </button>
        <AvatarDoContato nome={conversa.contactName} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate text-body-strong font-bold text-text">{nome}</h2>
            {apagado && <EtiquetaDeApagado />}
          </div>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-text-muted">
            {conversa.contactPhone && conversa.contactName.trim() && <span className="tabular-nums">{formatPhone(conversa.contactPhone)}</span>}
            <EtiquetaDoStatus {...status} />
          </p>
        </div>
        {podeAgir && (
          <div role="group" aria-label="Quem atende" className="vidro-controle hidden items-center gap-0.5 p-0.5 sm:flex">
            <button
              type="button"
              aria-pressed={conversa.status === 'nina'}
              disabled={conversa.status === 'nina'}
              onClick={aoDevolver}
              title={conversa.status === 'nina' ? undefined : `Devolver pra ${ia}`}
              className={cn(LADO, conversa.status === 'nina' ? 'bg-primary-soft text-primary-text' : 'text-text-muted hover:text-text')}
            >
              <Sparkles className="size-3.5" aria-hidden="true" />
              {ia}
            </button>
            <button
              type="button"
              aria-pressed={ehMinha}
              disabled={ehMinha}
              onClick={aoAssumir}
              title={ehMinha ? undefined : 'Assumir'}
              className={cn(LADO, ehMinha ? 'bg-primary-soft text-primary-text' : 'text-text-muted hover:text-text')}
            >
              Você
            </button>
          </div>
        )}
        {podeAgir && !ehMinha && (
          <Button variant="secondary" size="sm" onClick={aoAssumir} className="sm:hidden">
            Assumir
          </Button>
        )}
        <button type="button" onClick={aoDetalhes} aria-label="Detalhes do contato" className={cn(BOTAO_ICONE, 'xl:hidden')}>
          <Info className="size-[18px]" aria-hidden="true" />
        </button>
      </header>

      {canal === 'caiu' && (
        <p role="status" className="flex items-center gap-2 border-b border-divisor bg-warning-soft px-3.5 py-2 text-small text-warning">
          <WifiOff className="size-3.5 shrink-0" aria-hidden="true" />
          Sem atualização automática agora. A conversa é relida a cada 2 minutos.
        </p>
      )}

      <div
        ref={rolagem}
        onScroll={(e) => {
          const el = e.currentTarget;
          noFim.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-3.5 py-4"
        role="log"
        aria-label="Mensagens"
        aria-busy={carga === 'carregando'}
      >
        {carga === 'carregando' && (
          <ul aria-label="Carregando a conversa" className="flex flex-col gap-3">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <li key={i} className={cn('h-14 animate-pulse rounded-[16px] bg-surface-hover', i % 2 ? 'w-3/5 self-end' : 'w-1/2 self-start')} />
            ))}
          </ul>
        )}
        {carga === 'erro' && (
          <div role="alert" className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-body text-text-muted">Não carregou a conversa.</p>
            <Button variant="secondary" size="sm" onClick={tentarDeNovo}>
              Tentar de novo
            </Button>
          </div>
        )}
        {carga === 'pronto' && (
          <div ref={conteudo}>
            {temAnteriores && (
              <div className="mb-3 flex justify-center">
                <Button
                  variant="ghost"
                  size="sm"
                  carregando={carregandoAnteriores}
                  disabled={carregandoAnteriores}
                  onClick={() => {
                    alturaAntes.current = rolagem.current?.scrollHeight ?? 0;
                    aoCarregarAnteriores();
                  }}
                >
                  Carregar mensagens anteriores
                </Button>
              </div>
            )}
            {mensagens.length === 0 ? (
              <p className="py-10 text-center text-body text-text-muted">Nenhuma mensagem nesta conversa ainda.</p>
            ) : (
              <ol className="flex flex-col gap-2.5">
                {mensagens.map((m) => {
                  const dia = fuso ? diaNoFuso(m.enviadaEm, fuso) : '';
                  const separador: ReactNode =
                    fuso && dia !== diaAnterior ? (
                      <li className="my-1 self-center rounded-full bg-field px-2.5 py-0.5 text-[11px] font-bold text-text-muted">
                        {rotuloDoDia(dia, hoje)}
                      </li>
                    ) : null;
                  diaAnterior = dia;
                  return (
                    <Fragment key={m.id}>
                      {separador}
                      <BalaoDaMensagem m={m} nomeDaIa={nomeDaIa} fuso={fuso} aoReenviar={podeAgir ? () => aoReenviar(m) : undefined} destacada={destacada === m.id} aoIrParaMensagem={irParaMensagem} />
                    </Fragment>
                  );
                })}
              </ol>
            )}
          </div>
        )}
      </div>

      {podeAgir ? (
        <CaixaDeResposta
          travadaPor={conversa.status === 'nina' ? `${nomeDaIa ? `A ${nomeDaIa}` : 'A IA'} está atendendo. Clique em Assumir para responder você.` : null}
          paraQuem={conversa.contactName.trim().split(/\s+/)[0] || 'o contato'}
          aoEnviar={aoEnviar}
          aoAnexar={aoAnexar}
          aoGravar={aoGravar}
          foraDaJanela={foraDaJanela}
          aoEnviarModelo={aoEnviarModelo}
          aoSalvarNota={aoSalvarNota}
        />
      ) : (
        <p className="border-t border-divisor p-3.5 text-small text-text-muted">Você pode ler as conversas, mas não responder.</p>
      )}
    </section>
  );
}
