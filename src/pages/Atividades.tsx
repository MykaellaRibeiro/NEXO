import { useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { CartaoDaAtividade } from '@/components/atividades/CartaoDaAtividade';
import { CriarAtividade } from '@/components/atividades/CriarAtividade';
import { ModalReagendar } from '@/components/atividades/ModalReagendar';
import { AvisoSemFuso } from '@/components/layout/AvisoSemFuso';
import { CabecalhoTela } from '@/components/layout/CabecalhoTela';
import { Button } from '@/components/ui/button';
import { useAtividades } from '@/hooks/useAtividades';
import { useAuth } from '@/hooks/useAuth';
import { useTitulo } from '@/hooks/useTitulo';
import { podeConfigurar } from '@/lib/acesso';
import { faixaDaSemana, filtrarPorTipo, montarQuadro, resumoDoQuadro, ROTULO_DA_MOVIMENTACAO, ROTULO_DO_TIPO, tiposPresentes } from '@/lib/atividades';
import { quandoNoFuso } from '@/lib/historico';
import { lerDaEmpresa, type DaEmpresa } from '@/lib/porEmpresa';
import { cn } from '@/lib/utils';
import { diaNoFuso, lerConversaDoContato, somaDias, type TenantActivity } from '@/services/api';
import { DIAS_DA_JANELA } from '@/services/frente/atividades';

const SEG =
  'inline-flex h-[30px] shrink-0 items-center whitespace-nowrap rounded-[9px] px-3 text-body text-text-muted transition-colors duration-150 ease-out hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:h-touch';
const SEG_LIGADO = 'bg-primary-soft font-bold text-primary-text';
const BOTAO_ICONE =
  'vidro-controle flex size-9 shrink-0 items-center justify-center text-text-muted transition-colors duration-150 ease-out hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch [@media(pointer:coarse)]:min-w-touch';
/** Quantos cartões cada coluna mostra antes do "+ N" (v15: "+ 4 atrasadas"). */
const CARTOES_POR_COLUNA = 5;

type Coluna = 'atrasadas' | 'hoje' | 'amanha' | 'proximos';

// Atividades (S2) · referência docs/design/v15/atividades-*.html (o Quadro; a visão
// Calendário é o F48) com tudo o que src/pages/Activities.tsx da origin/main faz: a agenda
// do tenant no fuso da empresa (atrasadas, hoje, amanhã, próximos dias), o filtro por tipo,
// concluir/reabrir ("Feita"), reagendar, abrir a conversa e o negócio, as concluídas em 30
// dias e as "Movimentações". "Nova atividade" e "Agendar" abrem o `CriarAtividade` (a main
// só manda ao Pipeline). Sem o "Minhas" da v15: `deal_activities` não tem responsável (F91).
// Visualizador só vê; quem tranca é a RLS.
export default function Atividades() {
  useTitulo('Atividades');
  const navigate = useNavigate();
  const { tenant } = useAuth();
  const podeMexer = !!tenant && tenant.role !== 'viewer';
  const at = useAtividades();
  const [tipo, setTipo] = useState('todos');
  const [semanas, setSemanas] = useState(0);
  const [abertas, setAbertas] = useState<Set<Coluna>>(new Set());
  const [verConcluidas, setVerConcluidas] = useState(false);
  // Modais marcados com a empresa: na troca, nada da anterior fica aberto.
  const [criando, setCriando] = useState<DaEmpresa<boolean> | null>(null);
  const [reagendando, setReagendando] = useState<DaEmpresa<string> | null>(null);
  const voltarPara = useRef<HTMLElement | null>(null);
  const colunaAtrasadas = useRef<HTMLElement>(null);

  const pronto = at.agenda.st === 'pronto' ? at.agenda : null;
  const fuso = pronto?.fuso ?? null;
  const hoje = fuso ? diaNoFuso(fuso) : '';
  const diaDe = useMemo(() => (fuso ? (iso: string) => diaNoFuso(fuso, new Date(iso)) : (iso: string) => iso.slice(0, 10)), [fuso]);
  const todas = useMemo(() => pronto?.atividades ?? [], [pronto]);
  const visiveis = useMemo(() => filtrarPorTipo(todas, tipo), [todas, tipo]);
  const quadro = useMemo(() => montarQuadro(visiveis, diaDe, hoje, hoje ? somaDias(hoje, 1) : ''), [visiveis, diaDe, hoje]);
  const faixa = useMemo(() => (hoje ? faixaDaSemana(visiveis, diaDe, hoje, semanas) : []), [visiveis, diaDe, hoje, semanas]);
  const tipos = useMemo(() => tiposPresentes(todas), [todas]);
  const modalCriar = lerDaEmpresa(criando, at.empresa, false);
  const idReagendar = lerDaEmpresa<string | null>(reagendando, at.empresa, null);
  const reagendar = idReagendar ? todas.find((a) => a.id === idReagendar) ?? null : null;

  const abrirCriar = (botao: HTMLElement | null) => {
    voltarPara.current = botao;
    setCriando({ empresa: at.empresa, valor: true });
  };
  const abrirConversa = async (a: TenantActivity) => {
    if (!a.contactId) return;
    const r = await lerConversaDoContato(a.contactId);
    if (!r.ok) return toast.error('Não deu para abrir a conversa. Tente de novo.');
    if (!r.conversaId) return toast.info('Este contato ainda não tem conversa.');
    navigate(`/atendimento/${r.conversaId}`);
  };
  // Activities.tsx:158-161 da origin/main. O Pipeline abrir pelo `?deal=` é o F90 (D04).
  const abrirNegocio = (a: TenantActivity) => navigate(a.dealId ? `/pipeline?deal=${encodeURIComponent(a.dealId)}` : '/pipeline');

  const cartao = (a: TenantActivity, atrasada: boolean) =>
    fuso && (
      <CartaoDaAtividade
        key={a.id}
        a={a}
        fuso={fuso}
        diaDe={diaDe}
        hoje={hoje}
        atrasada={atrasada}
        podeMexer={podeMexer}
        aoConcluir={(feita) => void at.concluir(a.id, feita)}
        aoReagendar={(botao) => {
          voltarPara.current = botao;
          setReagendando({ empresa: at.empresa, valor: a.id });
        }}
        aoAbrirConversa={() => void abrirConversa(a)}
        aoAbrirNegocio={() => abrirNegocio(a)}
      />
    );

  const coluna = (id: Coluna, titulo: string, lista: TenantActivity[], vazio: ReactNode, ref?: Ref<HTMLElement>) => {
    const tudo = abertas.has(id);
    const mostra = tudo ? lista : lista.slice(0, CARTOES_POR_COLUNA);
    const resto = lista.length - mostra.length;
    return (
      <section ref={ref} tabIndex={ref ? -1 : undefined} aria-label={titulo} className="flex min-w-[240px] flex-1 flex-col gap-2 rounded-panel border border-border bg-surface/60 p-2.5 shadow-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:min-w-0">
        <div className="flex items-center gap-2 px-1 pb-1.5 pt-1">
          <span className={cn('inline-flex h-6 items-center rounded-[8px] px-[9px] text-small font-extrabold', id === 'atrasadas' && lista.length ? 'bg-danger-soft text-danger' : 'bg-primary-soft text-primary-text')}>{titulo}</span>
          <span className="text-small font-extrabold tabular-nums text-text-faint">{lista.length}</span>
        </div>
        {lista.length === 0 ? vazio : mostra.map((a) => cartao(a, id === 'atrasadas'))}
        {resto > 0 && (
          <button
            type="button"
            onClick={() => setAbertas((s) => new Set(s).add(id))}
            className="self-start rounded-sm px-1 text-body-strong font-bold text-primary-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch"
          >
            + {resto} {id === 'atrasadas' ? (resto === 1 ? 'atrasada' : 'atrasadas') : resto === 1 ? 'atividade' : 'atividades'}
          </button>
        )}
      </section>
    );
  };
  const VAZIO = 'rounded-tile border-[1.5px] border-dashed border-border px-3 py-[22px] text-center text-small text-text-muted';
  const LINK = 'rounded-sm font-bold text-primary-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:py-2';

  return (
    <div className="flex flex-col gap-4">
      <CabecalhoTela
        titulo="Atividades"
        subtitulo={pronto ? resumoDoQuadro(quadro) : 'O que fazer hoje e o que ficou pra trás'}
        acoes={
          podeMexer &&
          pronto && (
            <Button type="button" variant="primary" className="max-md:w-full" onClick={(e) => abrirCriar(e.currentTarget)}>
              <Plus aria-hidden="true" />
              Nova atividade
            </Button>
          )
        }
      />

      {at.agenda.st === 'carregando' ? (
        <div aria-busy="true" aria-label="Carregando as atividades" className="flex gap-3 max-md:flex-col">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-[220px] flex-1 animate-pulse rounded-panel bg-field" />
          ))}
        </div>
      ) : at.agenda.st === 'sem_fuso' ? (
        <AvisoSemFuso falhou={false} oQue="o painel contar as atividades de hoje" podeConfigurar={!!tenant && podeConfigurar(tenant.role)} tentarDeNovo={at.tentarDeNovo} />
      ) : at.agenda.st === 'erro' ? (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-panel border border-border bg-surface p-5 shadow-card">
          <p className="text-body text-text-muted">Não carregou as atividades.</p>
          <Button type="button" variant="secondary" onClick={at.tentarDeNovo}>
            Tentar de novo
          </Button>
        </div>
      ) : (
        fuso && (
          <>
            <section aria-label="Semana" className="vidro-controle flex items-center gap-1 p-1.5">
              <button type="button" aria-label="Semana anterior" onClick={() => setSemanas((n) => n - 1)} className={BOTAO_ICONE}>
                <ChevronLeft className="size-4" aria-hidden="true" />
              </button>
              <ol className="flex min-w-0 flex-1">
                {faixa.map((d) => (
                  <li
                    key={d.dia}
                    aria-current={d.ehHoje ? 'date' : undefined}
                    aria-label={`${d.ehHoje ? 'Hoje' : d.rotulo} ${d.numero}/${d.dia.slice(5, 7)}: ${d.pendentes === 0 ? 'nada marcado' : d.pendentes === 1 ? '1 atividade' : `${d.pendentes} atividades`}`}
                    className={cn('flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-[13px] px-1 py-2 text-text-muted', d.ehHoje && 'bg-primary-soft text-primary-text')}
                  >
                    <small className="text-[10.5px] font-extrabold uppercase tracking-[0.06em]">{d.rotulo}</small>
                    <b className={cn('text-[20px] leading-[26px] tabular-nums text-text', d.ehHoje && 'text-primary-text')}>{d.numero}</b>
                    <i aria-hidden="true" className="flex h-1.5 gap-[3px]">
                      {Array.from({ length: Math.min(3, d.pendentes) }, (_, k) => (
                        <span key={k} className={cn('size-1.5 rounded-full', d.dia < hoje ? 'bg-danger' : 'bg-primary')} />
                      ))}
                    </i>
                  </li>
                ))}
              </ol>
              <button type="button" aria-label="Próxima semana" onClick={() => setSemanas((n) => n + 1)} className={BOTAO_ICONE}>
                <ChevronRight className="size-4" aria-hidden="true" />
              </button>
            </section>

            {tipos.length > 1 && (
              <div role="group" aria-label="Tipo" className="vidro-controle flex max-w-full gap-0.5 self-start overflow-x-auto p-[3px]">
                {[['todos', 'Todos os tipos'] as const, ...tipos.map((t) => [t, ROTULO_DO_TIPO[t]] as const)].map(([valor, rotulo]) => (
                  <button key={valor} type="button" aria-pressed={tipo === valor} onClick={() => setTipo(valor)} className={cn(SEG, tipo === valor && SEG_LIGADO)}>
                    {rotulo}
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-start gap-3 overflow-x-auto pb-2 max-md:flex-col max-md:items-stretch max-md:overflow-visible">
              {coluna('atrasadas', 'Atrasadas', quadro.atrasadas, <p className={VAZIO}>Nenhuma atrasada.</p>, colunaAtrasadas)}
              {coluna(
                'hoje',
                `Hoje · ${hoje.slice(8, 10)}/${hoje.slice(5, 7)}`,
                quadro.hoje,
                <div className={VAZIO}>
                  Nada marcado pra hoje.
                  {quadro.atrasadas.length > 0 && (
                    <>
                      <br />
                      <button type="button" className={LINK} onClick={() => colunaAtrasadas.current?.focus()}>
                        Comece pelas atrasadas
                      </button>
                    </>
                  )}
                </div>,
              )}
              {coluna('amanha', 'Amanhã', quadro.amanha, <p className={VAZIO}>Nada marcado pra amanhã.</p>)}
              {coluna(
                'proximos',
                'Próximos dias',
                quadro.proximos,
                <div className="flex flex-col gap-2">
                  <p className={VAZIO}>Nada agendado.</p>
                  {podeMexer && (
                    <Button type="button" variant="secondary" size="sm" className="self-start" onClick={(e) => abrirCriar(e.currentTarget)}>
                      Agendar
                    </Button>
                  )}
                </div>,
              )}
            </div>

            <section aria-labelledby="titulo-concluidas" className="flex flex-col gap-2">
              <h2 id="titulo-concluidas">
                <button
                  type="button"
                  aria-expanded={verConcluidas}
                  onClick={() => setVerConcluidas((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-sm px-1 text-body-strong text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch"
                >
                  <ChevronDown className={cn('size-4 transition-transform duration-150 ease-out', !verConcluidas && '-rotate-90')} aria-hidden="true" />
                  Concluídas · {DIAS_DA_JANELA} dias
                  <span className="font-normal tabular-nums text-text-muted">{quadro.concluidas.length}</span>
                </button>
              </h2>
              {verConcluidas &&
                (quadro.concluidas.length === 0 ? (
                  <p className="px-1 text-small text-text-muted">Nenhuma concluída nos últimos {DIAS_DA_JANELA} dias.</p>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{quadro.concluidas.map((a) => cartao(a, false))}</div>
                ))}
            </section>

            <section aria-labelledby="titulo-movimentacoes" className="flex flex-col gap-2">
              <div className="px-1">
                <h2 id="titulo-movimentacoes" className="text-body-strong text-text">
                  Movimentações
                </h2>
                <p className="text-small text-text-muted">Últimos {DIAS_DA_JANELA} dias</p>
              </div>
              {at.feed.st === 'carregando' ? (
                <div aria-busy="true" aria-label="Carregando as movimentações" className="h-24 animate-pulse rounded-panel bg-field" />
              ) : at.feed.st === 'erro' ? (
                <div role="alert" className="flex flex-wrap items-center gap-2 px-1">
                  <p className="flex-1 text-body text-text-muted">Não carregou as movimentações.</p>
                  <Button type="button" size="sm" variant="secondary" onClick={at.tentarDeNovo}>
                    Tentar de novo
                  </Button>
                </div>
              ) : at.feed.itens.length === 0 ? (
                <p className="px-1 text-body text-text-muted">Nada registrado no período.</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border rounded-panel border border-border bg-surface shadow-card">
                  {at.feed.itens.map((item, i) => (
                    <li key={`${item.kind}-${item.occurred_at}-${i}`} className="flex flex-col gap-0.5 px-4 py-3">
                      <p className="text-body text-text">
                        <span className="font-bold">{ROTULO_DA_MOVIMENTACAO[item.kind] ?? item.kind}</span> · {item.title ?? item.body}
                      </p>
                      {item.title && item.body && <p className="text-small text-text-muted">{item.body}</p>}
                      <p className="text-small text-text-faint">
                        {item.contact_name ?? 'Contato sem nome'} · {item.actor_name ?? 'sistema'} · {quandoNoFuso(item.occurred_at, fuso)}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <CriarAtividade aberto={modalCriar} fuso={fuso} voltarPara={voltarPara.current} aoFechar={() => setCriando(null)} aoCriar={at.reler} />
            <ModalReagendar atividade={reagendar} fuso={fuso} voltarPara={voltarPara.current} aoFechar={() => setReagendando(null)} aoSalvar={(quando) => (reagendar ? at.reagendar(reagendar.id, quando) : Promise.resolve(false))} />
          </>
        )
      )}
    </div>
  );
}
