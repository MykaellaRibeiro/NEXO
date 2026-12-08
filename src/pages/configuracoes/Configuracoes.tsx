import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, CircleX, Clock, FileText, IdCard, ListChecks, MessageCircle, MessageSquare, MessageSquareText, Package, Repeat, ShieldCheck, TriangleAlert, Workflow, type LucideIcon } from 'lucide-react';
import { PainelDaIa } from '@/components/configuracoes/PainelDaIa';
import { CabecalhoTela } from '@/components/layout/CabecalhoTela';
import { useAuth } from '@/hooks/useAuth';
import { useTitulo } from '@/hooks/useTitulo';
import type { FormularioDaIa } from '@/lib/casarPlaybook';
import { resumoDoFollowup, resumoDoPainel, type Followup } from '@/lib/configuracoesDaIa';
import { estadoDaIdentidade, estadoDasMensagens, estadoDasPerguntas, estadoDoComoVende, estadoDoWhatsapp, textoDaFaixa, type EstadoDoItem } from '@/lib/hubDaConfiguracao';
import { guardarDaEmpresa, lerDaEmpresa, type DaEmpresa } from '@/lib/porEmpresa';
import { resumoDoHorario } from '@/lib/resumoDoHorario';
import { cn } from '@/lib/utils';
import { api, fetchEstadoDaIa, fetchModoEFollowup, type WhatsappConnectionStatus } from '@/services/api';

const ROTULO_DO_TOM: Record<FormularioDaIa['tone'], string> = { formal: 'Formal', consultivo: 'Consultivo', descontraido: 'Descontraído' };

const contar = (n: number, um: string, varios: string, nenhum: string) => (n === 0 ? nenhum : n === 1 ? `1 ${um}` : `${n} ${varios}`);

// Cada resumo vem de uma leitura; a que falhar só deixa o item sem a linha de estado.
interface Resumos {
  ia?: FormularioDaIa;
  atendimento?: { perguntas: number; mensagens: number };
  horario?: string;
  motivos?: number;
  followup?: Followup;
  /** F143: o estado do WhatsApp (`fetchOnboardingState`, a mesma leitura da main). */
  whatsapp?: WhatsappConnectionStatus;
  /** F156: a IA ligada (`is_active` pela view); null = não leu. Com o WhatsApp conectado e a IA
   *  desligada, o item WhatsApp fica com a pendência "IA desligada" até ligar. */
  iaAtiva?: boolean | null;
}

// CX1511 (multiempresa): os resumos são da empresa ativa (padrão `porEmpresa`). A troca de empresa
// relê, a linha de estado volta ao esqueleto no mesmo render e a resposta atrasada da anterior
// (inclusive o WhatsApp) não entra.
function useResumos(): { carregando: boolean; resumos: Resumos; marcarIa: (ativa: boolean) => void } {
  const { tenant } = useAuth();
  const empresa = tenant?.tenantId ?? '';
  const ativa = useRef(empresa);
  ativa.current = empresa;
  const [lidos, setLidos] = useState<DaEmpresa<Resumos> | null>(null);
  useEffect(() => {
    const deQuem = empresa;
    let vivo = true;
    Promise.all([
      api.fetchAgentStep(),
      api.fetchAtendimentoStep(),
      api.fetchBusinessHours().then((h) => h, () => null),
      api.fetchDealLostReasons().then((m) => m, () => null),
      fetchModoEFollowup(),
      api.fetchOnboardingState(),
      fetchEstadoDaIa(),
    ]).then(([ia, atendimento, horas, motivos, modoEFollowup, onboarding, estadoDaIa]) => {
      if (!vivo) return;
      const valor: Resumos = {
        ia: 'error' in ia ? undefined : ia.form,
        atendimento:
          'error' in atendimento
            ? undefined
            : {
                perguntas: atendimento.questions.length,
                mensagens: [atendimento.offHoursMessage, atendimento.handoffMessage].filter((m) => m.trim() !== '').length,
              },
        horario: horas && horas.length > 0 ? resumoDoHorario(horas) : undefined,
        motivos: motivos?.length,
        // Valores salvos; sem leitura, o item fica sem a linha de estado.
        followup: 'error' in modoEFollowup ? undefined : modoEFollowup.followup,
        whatsapp: onboarding.ok ? onboarding.whatsappStatus : undefined,
        iaAtiva: 'error' in estadoDaIa ? null : estadoDaIa.ativa,
      };
      setLidos((g) => guardarDaEmpresa(g, { empresa: deQuem, valor }, ativa.current));
    });
    return () => {
      vivo = false;
    };
  }, [empresa]);
  const resumos = lerDaEmpresa<Resumos | null>(lidos, empresa, null);
  // O painel da IA liga e pausa aqui mesmo: o item WhatsApp acompanha, sem reler.
  const marcarIa = (ligada: boolean) => setLidos((g) => (g && g.empresa === ativa.current ? { ...g, valor: { ...g.valor, iaAtiva: ligada } } : g));
  return { carregando: resumos === null, resumos: resumos ?? {}, marcarIa };
}

interface Item {
  Icone: LucideIcon;
  titulo: string;
  frase: string;
  para: string;
  /** Item com linha de estado (reservada desde o primeiro quadro, F116); sem a chave, nunca tem. */
  estado?: EstadoDoItem | undefined;
}

// F143 · uma linha por item: ícone, título, frase curta, o estado inteiro à direita (nunca
// cortado; no celular, numa linha própria embaixo) e o chevron. Pendência no token de aviso.
function LinhaDoItem({ item, carregando }: { item: Item; carregando: boolean }) {
  const { Icone, titulo, frase, para, estado } = item;
  const temEstado = 'estado' in item;
  return (
    <li className="border-t border-divisor first:border-t-0">
      <Link
        to={para}
        className="group flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-text [@media(hover:none)]:hover:bg-transparent"
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-[11px] bg-primary-soft text-primary-text">
          <Icone className="size-[17px]" aria-hidden="true" />
        </span>
        <span className="flex min-w-0 flex-1 basis-[14rem] flex-col">
          <span className="text-body-strong text-text">{titulo}</span>
          <span className="text-small text-text-muted">{frase}</span>
        </span>
        {temEstado && (
          <span className="order-last flex h-5 basis-full items-center justify-start gap-1.5 pl-12 text-small font-bold md:order-none md:basis-auto md:justify-end md:pl-0">
            {carregando ? (
              <span className="h-4 w-24 animate-pulse rounded-sm bg-surface-hover" aria-hidden="true" />
            ) : (
              estado && (
                <>
                  <span className={cn('h-[7px] w-[7px] shrink-0 rounded-full', estado.pendente ? 'bg-warning' : 'bg-primary-text')} aria-hidden="true" />
                  <span className={cn('whitespace-nowrap', estado.pendente ? 'text-warning' : 'text-text')}>{estado.texto}</span>
                </>
              )
            )}
          </span>
        )}
        <ChevronRight className="size-4 shrink-0 text-text-faint transition-transform duration-150 ease-out group-hover:translate-x-0.5 md:order-none" aria-hidden="true" />
      </Link>
    </li>
  );
}

function Grupo({ id, titulo, frase, itens, carregando }: { id: string; titulo: string; frase?: string; itens: Item[]; carregando: boolean }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h2 id={id} className="px-1 text-body text-text-muted">
        <span className="mr-2 text-[16px] font-bold text-text">{titulo}</span>
        {frase}
      </h2>
      <ul className="vidro overflow-hidden p-0">
        {itens.map((i) => (
          <LinhaDoItem key={i.titulo} item={i} carregando={carregando} />
        ))}
      </ul>
    </section>
  );
}

/** "Falta configurar N coisas", com um link para cada uma; some com N = 0. Ela só aparece depois
 *  da leitura e empurra as listas: no celular, tudo numa linha (os links rolam de lado depois do
 *  título), para o deslocamento da carga ficar pequeno (F55). */
function FaixaDePendencias({ itens }: { itens: Item[] }) {
  if (itens.length === 0) return null;
  return (
    <section aria-label="Pendências" className="flex items-center gap-x-3 gap-y-1.5 rounded-tile bg-warning-soft px-3.5 py-2.5 text-body text-warning md:flex-wrap">
      <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
      <span className="shrink-0 whitespace-nowrap font-bold">{textoDaFaixa(itens.length)}:</span>
      <ul className="flex min-w-0 flex-1 gap-x-3 overflow-x-auto whitespace-nowrap md:flex-none md:flex-wrap md:overflow-visible md:whitespace-normal">
        {itens.map((i) => (
          <li key={i.titulo}>
            <Link to={i.para} className="rounded-sm font-bold underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:py-2">
              {i.titulo}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

// docs/03-FLUXO.md §14 · Configurações (/configuracoes): painel do estado da IA (D18.2a) e, F143,
// os itens em listas agrupadas (Sua IA · Atendimento · Canais e produtos · Vendas · Zona de risco);
// cada item abre o próprio lugar (a aba dele, ou a seção da Conta). F154: o grupo Vendas tem as
// Etapas do funil e os Motivos de perda (que continuam na seção deles da Conta).
export default function Configuracoes() {
  useTitulo('Configurações');
  const { carregando, resumos, marcarIa } = useResumos();
  const { ia, atendimento, horario, motivos, followup, whatsapp, iaAtiva } = resumos;

  const suaIa: Item[] = [
    { Icone: IdCard, titulo: 'Identidade', frase: 'Nome da empresa, nome e cargo da IA', para: '/configuracoes/ia/identidade', estado: ia && estadoDaIdentidade(ia.aiName, ia.companyName) },
    { Icone: FileText, titulo: 'Como ela vende', frase: 'Playbook, produtos e diferenciais', para: '/configuracoes/ia/como-vende', estado: ia && estadoDoComoVende(ia.products, ia.differentials) },
    { Icone: MessageSquareText, titulo: 'Como ela fala', frase: 'Tom, personalidade e palavras proibidas', para: '/configuracoes/ia/como-fala', estado: ia && { texto: ROTULO_DO_TOM[ia.tone], pendente: false } },
    // F182: a Verificação (health-check) abre a lista; o hub não chama a Edge (sem linha de estado).
    { Icone: ShieldCheck, titulo: 'Verificação', frase: 'O que o sistema confere para a IA funcionar', para: '/configuracoes/verificacao' },
  ];
  const atendimentoItens: Item[] = [
    { Icone: ListChecks, titulo: 'Perguntas de qualificação', frase: 'Antes de passar o lead', para: '/configuracoes/atendimento/perguntas', estado: atendimento && estadoDasPerguntas(atendimento.perguntas) },
    { Icone: Clock, titulo: 'Horário da equipe', frase: 'Fora dele, a IA avisa a volta', para: '/configuracoes/atendimento/horario', estado: horario === undefined ? undefined : { texto: horario, pendente: false } },
    { Icone: MessageSquare, titulo: 'Mensagens automáticas', frase: 'Fora do horário e ao passar', para: '/configuracoes/atendimento/mensagens', estado: atendimento && estadoDasMensagens(atendimento.mensagens) },
    { Icone: Repeat, titulo: 'Follow-up', frase: 'Chamar quem parou de responder', para: '/configuracoes/atendimento/follow-up', estado: followup && { texto: resumoDoFollowup(followup), pendente: false } },
  ];
  const canais: Item[] = [
    // D18.3a: o estado ao vivo fica na página (consulta o servidor); aqui, o salvo no banco.
    { Icone: MessageCircle, titulo: 'WhatsApp', frase: 'Conectar, ver o estado e desconectar', para: '/configuracoes/whatsapp', estado: whatsapp && estadoDoWhatsapp(whatsapp, iaAtiva) },
    // D31a: o catálogo tem página própria (/catalogo); o hub só leva até ela.
    { Icone: Package, titulo: 'Catálogo', frase: 'Lista, busca e a última sincronização', para: '/catalogo' },
  ];
  const vendas: Item[] = [
    { Icone: Workflow, titulo: 'Etapas do funil', frase: 'Nome, cor e ordem das colunas do Pipeline', para: '/configuracoes/funil' },
    {
      Icone: CircleX,
      titulo: 'Motivos de perda',
      frase: 'As opções ao marcar um negócio como perdido',
      para: '/configuracoes/conta#motivos',
      estado: motivos === undefined ? undefined : { texto: contar(motivos, 'motivo', 'motivos', 'Nenhum motivo'), pendente: false },
    },
  ];
  const risco: Item[] = [{ Icone: TriangleAlert, titulo: 'Zona de risco', frase: 'Recomeçar a conversa de um contato', para: '/configuracoes/conta#risco' }];
  const pendentes = carregando ? [] : [...suaIa, ...atendimentoItens, ...canais].filter((i) => i.estado?.pendente);

  return (
    <>
      <CabecalhoTela titulo="Configurações" subtitulo="Tudo que define como o Nexo trabalha pra você. Clique num item pra ajustar." />
      <div className="flex flex-col gap-6">
        <PainelDaIa nomeDaIa={ia?.aiName ?? ''} resumo={resumoDoPainel({ tom: ia && ROTULO_DO_TOM[ia.tone], perguntas: atendimento?.perguntas })} aoMudar={marcarIa} />
        <FaixaDePendencias itens={pendentes} />
        <Grupo id="grupo-ia" titulo="Sua IA" frase="quem ela é, o que vende e como fala" carregando={carregando} itens={suaIa} />
        <Grupo id="grupo-atendimento" titulo="Atendimento" frase="o combinado entre a IA e a equipe" carregando={carregando} itens={atendimentoItens} />
        <Grupo id="grupo-canais" titulo="Canais e produtos" frase="onde os clientes falam e o que a IA consulta" carregando={carregando} itens={canais} />
        <Grupo id="grupo-vendas" titulo="Vendas" frase="o funil e por que um negócio se perde" carregando={carregando} itens={vendas} />
        <Grupo id="grupo-risco" titulo="Zona de risco" frase="ações que não têm volta" carregando={carregando} itens={risco} />
      </div>
    </>
  );
}
