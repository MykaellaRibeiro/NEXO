import { lazy, Suspense, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { CalendarPlus, CircleCheck, CircleX, MessageSquare, Pencil, RotateCcw, UserRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { formatBRL } from '@/lib/currency';
import { ehTerminal, empresaDoNegocio, lerEmpresa, lerTags, lerTitulo, lerValorEmReais, PRIORIDADES, nomeDoNegocio, origemDoNegocio, scoreDoNegocio, semValor, tempoNaEtapa, valorNoCampo, type EtapaDoFunil } from '@/lib/pipeline';
import { formatPhone } from '@/lib/utils';
import type { CamposDoNegocio } from '@/services/frente/pipeline';
import { textoDoAnuncio } from '@/hooks/useAnunciosDosNegocios';
import type { AnuncioDoNegocio } from '@/services/api';
import type { Deal, TeamMember } from '@/types';
import { DecisaoDaIa } from './DecisaoDaIa';
import { HistoricoDoNegocio } from './HistoricoDoNegocio';
import { BadgeDaOrigem } from './OrigemDoContato';

// F107: o "Nova atividade" das Atividades (S2), com este negócio já escolhido. Baixa no primeiro
// clique e fica montado depois (o fechar continua animado); abre por cima do painel.
const CriarAtividade = lazy(() => import('@/components/atividades/CriarAtividade').then((m) => ({ default: m.CriarAtividade })));

function Linha({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-t border-divisor py-2.5 first:border-t-0">
      <dt className="text-body text-text-muted">{rotulo}</dt>
      <dd className="min-w-0 truncate text-right text-body-strong font-bold text-text">{children}</dd>
    </div>
  );
}

/** D24.2b · reabrir negócio de Ganho ou Perdido: escolhe uma etapa aberta e chama a
 *  `move_deal_stage` (contrato §4.3: limpa ganho, perda e motivo; o histórico é do
 *  gatilho). A recusa do banco volta como frase, aqui. */
function ReabrirNegocio({ destinos, aoReabrir }: { destinos: EtapaDoFunil[]; aoReabrir: (stageId: string) => Promise<string | null> }) {
  const [etapaId, setEtapaId] = useState(destinos[0]?.id ?? '');
  const [reabrindo, setReabrindo] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  if (destinos.length === 0) return null;
  const escolhida = destinos.some((d) => d.id === etapaId) ? etapaId : destinos[0].id;
  const reabrir = async () => {
    setErro(null);
    setReabrindo(true);
    const r = await aoReabrir(escolhida);
    setReabrindo(false);
    if (r) setErro(r);
  };
  return (
    <div className="mt-auto flex flex-col gap-2 border-t border-divisor pt-4">
      <p className="text-body text-text-muted">Reabrir volta o negócio para o funil; o ganho ou a perda deixa de contar.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Select value={escolhida} onValueChange={setEtapaId}>
          <SelectTrigger aria-label="Reabrir em" className="h-control w-auto min-w-[180px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {destinos.map((d) => (
              <SelectItem key={d.id} value={d.id}>
                {d.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="secondary" carregando={reabrindo} onClick={() => void reabrir()}>
          <RotateCcw aria-hidden="true" />
          Reabrir negócio
        </Button>
      </div>
      {erro && (
        <p role="alert" className="text-body text-danger">
          {erro}
        </p>
      )}
    </div>
  );
}

/** Valor do negócio, editável (igual ao campo "Valor (R$)" do EditDealModal da
 *  origin/main, gravado pelo `updateDeal`). Recusa do banco: a frase e o valor salvo de
 *  volta. */
function ValorDoNegocio({ valor, podeEditar, aoMudar }: { valor: number; podeEditar: boolean; aoMudar: (v: number | null) => Promise<string | null> }) {
  const [editando, setEditando] = useState(false);
  const [texto, setTexto] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const abrir = () => {
    setTexto(valorNoCampo(valor));
    setErro(null);
    setEditando(true);
  };
  const salvar = async () => {
    const lido = lerValorEmReais(texto);
    if ('erro' in lido) return setErro(lido.erro);
    setSalvando(true);
    const r = await aoMudar(lido.valor);
    setSalvando(false);
    setEditando(false);
    if (r) setErro(r);
  };

  return (
    <div className="flex flex-col gap-1.5 border-t border-divisor py-2.5">
      <div className="flex items-center justify-between gap-4">
        <dt id="rotulo-valor" className="text-body text-text-muted">
          Valor
        </dt>
        <dd className="flex min-w-0 items-center gap-1.5">
          {editando ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void salvar();
              }}
              className="flex items-center gap-1.5"
            >
              <input
                autoFocus
                inputMode="decimal"
                aria-labelledby="rotulo-valor"
                placeholder="1.500,00"
                value={texto}
                disabled={salvando}
                onChange={(e) => {
                  setTexto(e.target.value);
                  setErro(null);
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return;
                  e.preventDefault();
                  setEditando(false);
                }}
                className="h-9 w-[132px] rounded-control border border-border bg-field px-2.5 text-right text-body-strong tabular-nums text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]"
              />
              <Button type="submit" size="sm" variant="primary" carregando={salvando} disabled={salvando}>
                Salvar
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={salvando} onClick={() => setEditando(false)}>
                Cancelar
              </Button>
            </form>
          ) : (
            <>
              <span className="text-body-strong font-bold tabular-nums text-text">{semValor(valor) ? 'Sem valor' : formatBRL(valor, 2)}</span>
              {/* F184: o viewer só lê (quem tranca é o banco: só owner, admin e agent escrevem). */}
              {podeEditar && (
                <Button size="icon" variant="ghost" aria-label="Editar valor" onClick={abrir}>
                  <Pencil aria-hidden="true" />
                </Button>
              )}
            </>
          )}
        </dd>
      </div>
      <div aria-live="polite" className="empty:hidden">
        {erro && <p className="text-small text-danger">{erro}</p>}
      </div>
    </div>
  );
}

type Leitura<V> = { ok: true; valor: V } | { ok: false; erro: string };

/** F183 e F184 · Um campo de texto do negócio editado no painel (título, empresa e tags: os campos
 *  do EditDealModal.tsx:77-88 da origin/main, gravados pelo `updateDeal`). Quem só lê (viewer) vê
 *  o valor sem o lápis. Texto inválido: a frase da regra, nada vai ao banco. Recusa do banco: a
 *  frase fixa e o valor salvo de volta. */
function CampoEmLinha<V>({
  id,
  rotulo,
  exibir,
  inicial,
  placeholder,
  dica,
  ler,
  podeEditar,
  aoMudar,
}: {
  id: string;
  rotulo: string;
  exibir: ReactNode;
  inicial: string;
  placeholder: string;
  dica?: string;
  ler: (texto: string) => Leitura<V>;
  podeEditar: boolean;
  aoMudar: (valor: V) => Promise<string | null>;
}) {
  const [editando, setEditando] = useState(false);
  const [texto, setTexto] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const abrir = () => {
    setTexto(inicial);
    setErro(null);
    setEditando(true);
  };
  const salvar = async () => {
    const lido = ler(texto);
    if ('erro' in lido) return setErro(lido.erro);
    setSalvando(true);
    const r = await aoMudar(lido.valor);
    setSalvando(false);
    setEditando(false);
    if (r) setErro(r);
  };

  return (
    <div className="flex flex-col gap-1.5 border-t border-divisor py-2.5">
      <div className="flex items-start justify-between gap-4">
        <dt id={`rotulo-${id}`} className="py-1.5 text-body text-text-muted">
          {rotulo}
        </dt>
        <dd className="flex min-w-0 items-start justify-end gap-1.5">
          {!editando && exibir}
          {!editando && podeEditar && (
            <Button size="icon" variant="ghost" aria-label={`Editar ${rotulo.toLowerCase()}`} onClick={abrir}>
              <Pencil aria-hidden="true" />
            </Button>
          )}
        </dd>
      </div>
      {editando && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void salvar();
          }}
          className="flex flex-col gap-1.5"
        >
          <input
            autoFocus
            aria-labelledby={`rotulo-${id}`}
            aria-describedby={dica ? `dica-${id}` : undefined}
            aria-invalid={erro ? true : undefined}
            placeholder={placeholder}
            value={texto}
            disabled={salvando}
            onChange={(e) => {
              setTexto(e.target.value);
              setErro(null);
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.preventDefault();
              setEditando(false);
              setErro(null);
            }}
            className="h-9 w-full rounded-control border border-border bg-field px-2.5 text-body text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]"
          />
          <div className="flex items-center justify-between gap-2">
            <p id={dica ? `dica-${id}` : undefined} className="text-small text-text-muted">
              {dica}
            </p>
            <div className="flex gap-1.5">
              <Button type="submit" size="sm" variant="primary" carregando={salvando} disabled={salvando}>
                Salvar
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={salvando}
                onClick={() => {
                  setEditando(false);
                  setErro(null);
                }}
              >
                Cancelar
              </Button>
            </div>
          </div>
        </form>
      )}
      <div aria-live="polite" className="empty:hidden">
        {erro && <p className="text-small text-danger">{erro}</p>}
      </div>
    </div>
  );
}

/** F184 · Prioridade e responsável: uma escolha que grava ao escolher (como os seletores de
 *  roteamento da Equipe). Quem só lê vê o rótulo. Enquanto grava, desabilitado; recusa do banco:
 *  a frase fixa e a escolha salva de volta (o valor mostrado é sempre o do negócio). */
function EscolhaDoNegocio({
  id,
  rotulo,
  valor,
  opcoes,
  podeEditar,
  aoMudar,
}: {
  id: string;
  rotulo: string;
  valor: string;
  opcoes: { valor: string; rotulo: string }[];
  podeEditar: boolean;
  aoMudar: (valor: string) => Promise<string | null>;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const atual = opcoes.find((o) => o.valor === valor)?.rotulo ?? '—';
  const escolher = async (v: string) => {
    if (v === valor) return;
    setErro(null);
    setSalvando(true);
    const r = await aoMudar(v);
    setSalvando(false);
    if (r) setErro(r);
  };
  return (
    <div className="flex flex-col gap-1.5 border-t border-divisor py-2.5">
      <div className="flex items-center justify-between gap-4">
        <dt id={`rotulo-${id}`} className="text-body text-text-muted">
          {rotulo}
        </dt>
        <dd className="min-w-0">
          {podeEditar ? (
            <Select value={valor} onValueChange={(v) => void escolher(v)} disabled={salvando}>
              <SelectTrigger aria-labelledby={`rotulo-${id}`} className="h-9 w-auto min-w-[160px] max-w-[220px] text-body-strong font-bold">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {opcoes.map((o) => (
                  <SelectItem key={o.valor} value={o.valor}>
                    {o.rotulo}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="block truncate text-right text-body-strong font-bold text-text">{atual}</span>
          )}
        </dd>
      </div>
      <div aria-live="polite" className="empty:hidden">
        {erro && <p className="text-small text-danger">{erro}</p>}
      </div>
    </div>
  );
}

/** "Sem responsável" no Select (o Radix não aceita valor vazio). */
const SEM_RESPONSAVEL = '__sem__';


// docs/03-FLUXO.md §7 e docs/04-DESIGN.md §8 "Drawer": dados do contato, etapa, valor,
// score de qualificação, histórico (D24.2a) e as ações. Última decisão da IA e reabrir
// negócio são a D24.2b (PLANO-FRONT F13).
export function DrawerDoNegocio({
  negocio,
  etapa,
  agora,
  fuso,
  aoFechar,
  aoGanhar,
  aoPerder,
  etapasPorId,
  aoMudarValor,
  podeEditar,
  equipe,
  aoEditar,
  destinosAbertos,
  aoReabrir,
  anuncio,
}: {
  negocio: Deal | null;
  etapa: EtapaDoFunil | undefined;
  agora: number;
  /** Fuso da empresa; sem ele (F54), nenhuma data. */
  fuso: string | null;
  aoFechar: () => void;
  aoGanhar: () => void;
  aoPerder: () => void;
  etapasPorId: ReadonlyMap<string, string>;
  aoMudarValor: (valor: number | null) => Promise<string | null>;
  /** F183 · agent ou acima (`podeEditarNegocio`); o viewer só lê. */
  podeEditar: boolean;
  /** F184 · As pessoas da equipe, para o "Responsável". */
  equipe: TeamMember[];
  /** F183 e F184 · Um campo por vez; devolve a frase do erro, ou null. */
  aoEditar: (campos: CamposDoNegocio) => Promise<string | null>;
  /** Etapas abertas, por posição: para onde o negócio de Ganho ou Perdido se reabre. */
  destinosAbertos: EtapaDoFunil[];
  aoReabrir: (stageId: string) => Promise<string | null>;
  /** #5 (PORT-A2, e60): o anúncio deste negócio (`anuncios_dos_negocios`), com prioridade
   *  sobre `contactSource` na Origem. `undefined` = ainda não respondeu; `null` = sem anúncio. */
  anuncio?: AnuncioDoNegocio | null;
}) {
  const score = negocio ? scoreDoNegocio(negocio.clientMemory) : null;
  const [criando, setCriando] = useState(false);
  const [criarUsado, setCriarUsado] = useState(false);
  const botaoDeCriar = useRef<HTMLButtonElement>(null);
  if (criando && !criarUsado) setCriarUsado(true);
  // Fechar o painel (ou trocar de negócio) fecha o "Nova atividade".
  const [negocioDoCriar, setNegocioDoCriar] = useState<string | null>(null);
  if (criando && negocio?.id !== negocioDoCriar) setCriando(false);
  const criadoEm = negocio?.createdAt && fuso
    ? new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(negocio.createdAt))
    : null;

  return (
    <Sheet open={negocio !== null} onOpenChange={(a) => !a && aoFechar()}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-5 overflow-y-auto sm:max-w-[440px]"
        // F183: Esc num campo em edição (valor, tags) fecha só o campo; o Radix ouve o Esc antes
        // do campo e fecharia o painel.
        onEscapeKeyDown={(e) => {
          if (e.target instanceof HTMLInputElement && e.target.closest('form')) e.preventDefault();
        }}
      >
        {negocio && (
          <>
            <div className="flex flex-col gap-1 pr-10">
              <SheetTitle>{nomeDoNegocio(negocio)}</SheetTitle>
              <SheetDescription>{empresaDoNegocio(negocio) ?? etapa?.title}</SheetDescription>
            </div>
            <dl>
              <Linha rotulo="Etapa">{etapa?.title ?? '—'}</Linha>
              <Linha rotulo="Na etapa há">{tempoNaEtapa(negocio, agora) ?? '—'}</Linha>
              <Linha rotulo="Origem">
                <BadgeDaOrigem origem={anuncio ? 'meta_ads' : origemDoNegocio(negocio)} />
              </Linha>
              {anuncio && (
                <Linha rotulo="Anúncio">
                  <span title={textoDoAnuncio(anuncio).campanha ? `Campanha: ${textoDoAnuncio(anuncio).campanha}` : undefined}>
                    {textoDoAnuncio(anuncio).linha}
                  </span>
                </Linha>
              )}
              <Linha rotulo="Telefone">{negocio.contactPhone ? formatPhone(negocio.contactPhone) : 'Sem telefone'}</Linha>
              {negocio.contactEmail && <Linha rotulo="E-mail">{negocio.contactEmail}</Linha>}
              {/* F184 · os campos do EditDealModal.tsx:77-88 da main, na ordem dele. */}
              <CampoEmLinha
                key={`titulo-${negocio.id}`}
                id="titulo"
                rotulo="Título"
                exibir={<span className="min-w-0 truncate py-1.5 text-right text-body-strong font-bold text-text">{negocio.title?.trim() || '—'}</span>}
                inicial={negocio.title ?? ''}
                placeholder="Ex: Proposta de instalação"
                ler={lerTitulo}
                podeEditar={podeEditar}
                aoMudar={(title) => aoEditar({ title })}
              />
              <CampoEmLinha
                key={`empresa-${negocio.id}`}
                id="empresa"
                rotulo="Empresa"
                exibir={
                  empresaDoNegocio(negocio) ? (
                    <span className="min-w-0 truncate py-1.5 text-right text-body-strong font-bold text-text">{empresaDoNegocio(negocio)}</span>
                  ) : (
                    <span className="py-1.5 text-body text-text-muted">Sem empresa</span>
                  )
                }
                inicial={empresaDoNegocio(negocio) ?? ''}
                placeholder="Nome da empresa"
                ler={lerEmpresa}
                podeEditar={podeEditar}
                aoMudar={(company) => aoEditar({ company })}
              />
              <ValorDoNegocio valor={negocio.value} podeEditar={podeEditar} aoMudar={aoMudarValor} />
              <EscolhaDoNegocio
                key={`prioridade-${negocio.id}`}
                id="prioridade"
                rotulo="Prioridade"
                valor={negocio.priority ?? 'medium'}
                opcoes={PRIORIDADES.map((p) => ({ valor: p.valor, rotulo: p.rotulo }))}
                podeEditar={podeEditar}
                aoMudar={(v) => aoEditar({ priority: v as Deal['priority'] })}
              />
              <CampoEmLinha
                key={`tags-${negocio.id}`}
                id="tags"
                rotulo="Tags"
                exibir={
                  (negocio.tags ?? []).length === 0 ? (
                    <span className="py-1.5 text-body text-text-muted">Sem tags</span>
                  ) : (
                    <ul aria-labelledby="rotulo-tags" className="flex flex-wrap justify-end gap-1.5 py-1">
                      {negocio.tags.map((t, i) => (
                        <li key={`${t}-${i}`} className="max-w-[220px] truncate rounded-full border border-divisor bg-surface-hover px-2.5 py-0.5 text-small text-text">
                          {t}
                        </li>
                      ))}
                    </ul>
                  )
                }
                inicial={(negocio.tags ?? []).join(', ')}
                placeholder="premium, urgente"
                dica="Separe as tags com vírgula."
                ler={(t) => ({ ok: true, valor: lerTags(t) })}
                podeEditar={podeEditar}
                aoMudar={(tags) => aoEditar({ tags })}
              />
              <EscolhaDoNegocio
                key={`responsavel-${negocio.id}`}
                id="responsavel"
                rotulo="Responsável"
                valor={negocio.ownerId ?? SEM_RESPONSAVEL}
                opcoes={[
                  { valor: SEM_RESPONSAVEL, rotulo: 'Sem responsável' },
                  ...equipe.map((m) => ({ valor: m.id, rotulo: m.name })),
                  // Quem saiu da equipe continua aparecendo como o responsável salvo.
                  ...(negocio.ownerId && !equipe.some((m) => m.id === negocio.ownerId) ? [{ valor: negocio.ownerId, rotulo: negocio.ownerName || 'Fora da equipe' }] : []),
                ]}
                podeEditar={podeEditar}
                aoMudar={(v) => aoEditar({ owner_id: v === SEM_RESPONSAVEL ? null : v })}
              />
              {criadoEm && <Linha rotulo="Criado em">{criadoEm}</Linha>}
            </dl>
            {/* Igual a lead/DealDrawerBody.tsx:127-139 (origin/main); sem score, some. */}
            {score !== null && (
              <div className="flex flex-col gap-2 rounded-tile border border-divisor bg-field p-3">
                <div className="flex items-center justify-between text-body">
                  <span className="text-text-muted">Score de qualificação</span>
                  <strong className="tabular-nums text-text">{score}%</strong>
                </div>
                <div
                  role="progressbar"
                  aria-label="Score de qualificação"
                  aria-valuenow={score}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  className="h-1.5 overflow-hidden rounded-full bg-surface-hover"
                >
                  <div className="h-full rounded-full bg-primary" style={{ width: `${score}%` }} />
                </div>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {negocio.conversationId && (
                <Button asChild variant="secondary">
                  <Link to={`/atendimento/${negocio.conversationId}`}>
                    <MessageSquare aria-hidden="true" />
                    Abrir conversa
                  </Link>
                </Button>
              )}
              {negocio.contactId && (
                <Button asChild variant="secondary">
                  <Link to={`/contatos/${negocio.contactId}`}>
                    <UserRound aria-hidden="true" />
                    Ver contato
                  </Link>
                </Button>
              )}
              {/* Sem o fuso da empresa não há como gravar a hora (Kanban.tsx:566 da main, F54). F202:
                  criar atividade é de agent ou acima (`podeEditar`); o viewer só lê. */}
              {podeEditar && fuso && (
                <Button
                  ref={botaoDeCriar}
                  variant="secondary"
                  onClick={() => {
                    setNegocioDoCriar(negocio.id);
                    setCriando(true);
                  }}
                >
                  <CalendarPlus aria-hidden="true" />
                  Nova atividade
                </Button>
              )}
            </div>
            <DecisaoDaIa key={negocio.id} dealId={negocio.id} etapas={etapasPorId} fuso={fuso} />
            {negocio.contactId && <HistoricoDoNegocio contactId={negocio.contactId} etapas={etapasPorId} fuso={fuso} />}
            {/* F187: mudar de fase (ganho, perdido, reabrir) é de agent ou acima; o viewer só lê. */}
            {podeEditar && etapa && ehTerminal(etapa) && <ReabrirNegocio key={negocio.id} destinos={destinosAbertos} aoReabrir={aoReabrir} />}
            {podeEditar && etapa && !ehTerminal(etapa) && (
              <div className="mt-auto flex flex-wrap gap-2 border-t border-divisor pt-4">
                <Button variant="secondary" onClick={aoGanhar}>
                  <CircleCheck aria-hidden="true" />
                  Marcar como ganho
                </Button>
                <Button variant="danger" onClick={aoPerder}>
                  <CircleX aria-hidden="true" />
                  Marcar como perdido
                </Button>
              </div>
            )}
          </>
        )}
      </SheetContent>
      {criarUsado && fuso && (
        <Suspense fallback={null}>
          <CriarAtividade
            aberto={criando && negocio !== null}
            fuso={fuso}
            negocio={negocio ? { id: negocio.id, titulo: nomeDoNegocio(negocio) } : undefined}
            voltarPara={botaoDeCriar.current}
            aoFechar={() => setCriando(false)}
            // Os cards do Pipeline não mostram atividades: nada a reler no quadro.
            aoCriar={() => undefined}
          />
        </Suspense>
      )}
    </Sheet>
  );
}
