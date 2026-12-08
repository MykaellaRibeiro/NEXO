import { supabase } from '@/integrations/supabase/client';
import { assertWrote } from '@/lib/assertWrote';
import {
  Contact,
  StatMetric,
  TeamMember,
  Appointment,
  Deal,
  DealActivity,
  KanbanColumn,
  DBConversation,
  DBMessage,
  UIConversation,
  MetaAdAccount,
  MetaAdAccountsPage,
  MetaAdAccountsResult,
  MetaClaimErrorCode,
  MetaClaimResult,
  MetaFunctionErrorCode,
  MetaAdAccountLink,
  MetaAccountChangeResult,
  MarketingSettings,
  MetaCampaign,
  MetaAd,
  transformDBToUIConversation
} from '../types';
import type { ClientMemory } from '../types';
import { getActiveTenantId, requireActiveTenantId } from '@/lib/activeTenant';
import { ErroAoArquivar, FALHA_AO_ARQUIVAR, avisoDoWhatsapp, erroDoArquivar, type DesconexaoDoWhatsapp } from '@/lib/arquivarEmpresa';
import { mensagemDaSincronizacao } from '@/lib/catalogoPlanilha';
import { mensagemDoErroDaPausa } from '@/lib/pausaDaIA';
import { mensagemDaImportacao } from '@/lib/importarComIa';
import { paraBloqueadas, type Bloqueadas, codigoDoSite, paraProdutoDoSite, paraRpc, type CodigoDoSite, type ProdutoDoSite } from '@/lib/importarDoSite';
import { mensagemDaApiOficial, type CredenciaisDaApiOficial } from '@/lib/apiOficialNaTela';
import { lerPorEmpresa, esquecerLeituras } from '@/lib/leituraPorEmpresa';
import type { ItemDaVenda } from '@/lib/vendaComProdutos';
import { paraRelatorio, type DiasInsights, type RelatorioInsights } from '@/lib/insights';
import { CONTATOS_POR_CHAMADA, paraEstados, type EstadoDoNegocio } from '@/lib/estadoDoNegocio';
import { paraRelatorioPeriodo, type RelatorioPeriodo } from '@/lib/relatorio';
import { paraRelatorioAnuncios, type RelatorioAnuncios } from '@/lib/relatorioAnuncios';

/** Conversa citada num card de Insights: abre o Atendimento pelo contato (`/chat?contact=`). */
export type ConversaDoInsight = { conversationId: string; contactId: string; nome: string };
/** "Gerar agora" chama a IA na hora: até ~2 min (o teto da Edge é 120 s). */
const TETO_INSIGHTS_MS = 130_000;

// Catálogo (leitura). Tamanho da página da lista de produtos.
export const PRODUCTS_PAGE_SIZE = 50;
// Lista de conversas: tamanho da página de `fetchConversations(pagina)`.
export const CONVERSAS_POR_PAGINA = 50;
export type CatalogOverview = {
  totalActive: number; totalInactive: number; categories: string[];
  lastSyncAt: string | null; lastSyncStatus: string; lastSyncError: string | null; lastSyncCount: number | null;
};
/* Pipeline e Contatos paginados no banco (§8 143, RPCs da sessão M,
   20261111233000 e 20261111234500): os totais e as páginas leem a MESMA regra
   de filtro (`pipeline_filtrados` / `contatos_filtrados`). */
// #35 (PORT-A2, e89): `anuncio` = o `filtro` de uma opção de `fetchAnunciosOpcoes` (`sem`,
// `ad:<id>` ou `campanha:<id>`). Sem ele (ausente, null ou vazio) a chamada é a de antes, sem
// `p_anuncio`. Formato inválido: a RPC recusa com 22023 (as funções continuam lançando).
export type FiltrosDoQuadro = { busca: string | null; ownerId: string | null; semDono: boolean; from: string | null; to: string | null; anuncio?: string | null };
export type ResumoDoQuadro = {
  etapas: Record<string, { negocios: number; valor: number }>;
  total: number; emAberto: number; valorEmAberto: number; ganhoValor: number; conversao: number; semResponsavel: number;
};
/** #5 (PORT-A2, e60): anúncio de onde veio o negócio (RPC `anuncios_dos_negocios`). */
export interface AnuncioDoNegocio {
  plataforma: string | null;
  campanha: string | null;
  /** null: `meta_ads` não tem o anúncio (ou só com nome vazio). */
  nome: string | null;
}
export type FiltrosDosContatos = { ids: string[] | null; from: string | null; to: string | null; anuncio?: string | null };
export type ResumoDosContatos = { total: number; semEtapa: number; etapas: Record<string, number> };
// #35 (PORT-A2, e89): opções do filtro por anúncio, no formato da `anuncios_opcoes`.
export type OpcaoDeAnuncio = { nome: string; filtro: string | null; leads: number };
export type OpcoesDeAnuncio = {
  campanhas: (OpcaoDeAnuncio & { anuncios: OpcaoDeAnuncio[] })[];
  sem_anuncio: OpcaoDeAnuncio;
};
export type OrdemDosContatos = 'recent' | 'oldest' | 'name';
// #36 (PORT-A2, e83): compartilhar relatório (migration 20261123150000, origin/main 4172d4e4).
export type BlocoDoRelatorio = 'resumo' | 'funil' | 'trafego' | 'anuncios' | 'recomendacoes';
export type RelatorioCompartilhado = {
  id: string; de: string | null; ate: string | null; blocos: string[]; versao: number; empresa: string;
  expiraEm: string; desativadoEm: string | null; criadoPor: string; criadoEm: string;
};
export const CARDS_POR_PAGINA = 30;
export const CONTATOS_POR_PAGINA = 50;
// As RPCs do §8 143 ainda não estão nos tipos gerados.
export const rpcSemTipo = (f: string, a: Record<string, unknown>) =>
  (supabase.rpc as unknown as (f: string, a: Record<string, unknown>) => Promise<{ data: any; error: unknown }>)(f, a);
// #35 (PORT-A2, e89): sem `anuncio`, a chamada não leva `p_anuncio` (igual a antes do e89).
const argAnuncio = (anuncio: string | null | undefined) => (anuncio ? { p_anuncio: anuncio } : {});
const argsDoQuadro = (tenantId: string, f: FiltrosDoQuadro) => ({
  p_tenant_id: tenantId, p_busca: f.busca?.trim() || null, p_owner_id: f.ownerId, p_sem_dono: f.semDono, p_from: f.from, p_to: f.to,
  ...argAnuncio(f.anuncio),
});

export type CatalogSource = { sourceUrl: string | null; format: string | null };
export type CatalogSyncResult = {
  status: 'ok' | 'error'; itemsReceived: number | null; itemsUpserted: number | null; itemsDeactivated: number | null;
  itemsIgnored: number | null; errorMessage: string | null;
  sample: { externalId: string; name: string; price: number | null; category: string | null; active: boolean | null }[];
  ignoredRows: { linha: number; motivo: string }[];
};
function paraResultadoDaSincronizacao(r: Record<string, any>): CatalogSyncResult {
  const n = (v: unknown) => (v == null ? null : Number(v));
  return {
    status: r.status === 'ok' ? 'ok' : 'error',
    itemsReceived: n(r.items_received), itemsUpserted: n(r.items_upserted), itemsDeactivated: n(r.items_deactivated),
    itemsIgnored: n(r.items_ignored), errorMessage: typeof r.error_message === 'string' ? r.error_message : null,
    sample: Array.isArray(r.sample) ? r.sample.map((i: Record<string, any>) => ({
      externalId: String(i.external_id ?? ''), name: String(i.name ?? ''), price: n(i.price), category: i.category ?? null,
      active: typeof i.active === 'boolean' ? i.active : null,
    })) : [],
    ignoredRows: Array.isArray(r.ignored_rows) ? r.ignored_rows.map((l: Record<string, any>) => ({ linha: Number(l.linha), motivo: String(l.motivo ?? '') })) : [],
  };
}
export type CatalogProduct = {
  id: string; externalId: string; name: string; price: number | null; pricePromotional: number | null;
  category: string | null; sku: string | null; stock: number | null; active: boolean;
};
const numeroOuNulo = (v: unknown) => (v == null ? null : Number(v));
/** Os números do Dashboard no período (`dashboard_resumo`, 20261111210500). */
export type DashboardResumo = {
  receita: number; ganhos: number; perdidos: number; leads: number; conversao: number;
  tempoMedioDias: number; emAndamento: number; semResponsavel: number;
  motivosPerda: { motivo: string; n: number }[];
  receitaMes: number; metaMensal: number | null; recuperados: number;
};

/** Uma linha do quadro "Mais vendidos" (`report_mais_vendidos`). */
export type MaisVendido = { productId: string; nome: string; imageUrl: string | null; quantidade: number; receita: number; vendas: number };

function paraProdutoDoCatalogo(r: any): CatalogProduct {
  return {
    id: r.id, externalId: r.external_id, name: r.name, price: numeroOuNulo(r.price), pricePromotional: numeroOuNulo(r.price_promotional),
    category: r.category ?? null, sku: r.sku ?? null, stock: r.stock == null ? null : Number(r.stock), active: r.active !== false,
  };
}

// Tamanho da página do Atendimento. Página mais curta que isto = não há mais antigas.
export const MESSAGES_PAGE_SIZE = 100;

/* Retorno da RPC transfer_conversation. deal_ids vazio = contato sem card;
   to_member_id nulo = desatribuída. */
export interface TransferConversationResult {
  tenant_id: string;
  conversation_id: string;
  deal_id: string | null;
  deal_ids: string[];
  from_member_id: string | null;
  to_member_id: string | null;
  to_member_name: string | null;
}

/* Erro do banco -> frase para a tela (42501, 23502, 22023, 23505; o resto vira
   `fallback`). Mora em src/lib para o teste rodar no Deno; re-exportada daqui
   porque as telas já importam de api.ts. */
export { mensagemDaRpc } from '@/lib/mensagemDaRpc';

// Autor da ação (para colunas de autoria, nunca escopo).
const getCurrentUserId = async (): Promise<string> => {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('User not authenticated');
  return user.id;
};

// Cache de stages de sistema por tenant.
const systemStagesCacheByTenant: Map<string, { ganhoId: string | null; perdidoId: string | null }> = new Map();

const getSystemStageIds = async (): Promise<{ ganhoId: string | null; perdidoId: string | null }> => {
  const tenantId = requireActiveTenantId();
  if (systemStagesCacheByTenant.has(tenantId)) {
    return systemStagesCacheByTenant.get(tenantId)!;
  }
  // D20: pelo `kind` (coluna), nao pelo titulo.
  const { data: stages } = await supabase
    .from('pipeline_stages')
    .select('id, kind')
    .in('kind', ['won', 'lost'])
    .eq('is_active', true)
    .eq('tenant_id', tenantId);

  const ganhoStage = stages?.find(s => s.kind === 'won');
  const perdidoStage = stages?.find(s => s.kind === 'lost');
  const result = { ganhoId: ganhoStage?.id || null, perdidoId: perdidoStage?.id || null };
  systemStagesCacheByTenant.set(tenantId, result);
  return result;
};

export const clearStagesCache = () => {
  systemStagesCacheByTenant.clear();
};

// `assertWrote` — o contrato único da escrita que falha alto quando não grava
// nada — mora em `@/lib/assertWrote`. Saiu daqui porque as TELAS escrevem direto
// no supabase sem passar por este arquivo, e a varredura de `.select()` feita só
// aqui não as via. Uma implementação, dois tipos de consumidor.

/* ============================================================
   NÃO SAIA "CONSERTANDO" TODA FUNÇÃO SEM ANOTAÇÃO DE RETORNO.

   Boa parte das funções deste arquivo (fetchTeams, createTeam,
   fetchTeamFunctions, fetchTagDefinitions, updateDeal, updateContact, …)
   não declara o tipo de retorno e devolve a linha do banco em snake_case.
   Isso NÃO é a mesma classe de defeito do `any`, e mexer nelas por
   uniformidade é trabalho perdido: o client é `createClient<Database>`,
   então o tipo inferido é a linha REAL da tabela. Um componente que ler
   `.createdAt` de uma dessas quebra no compilador, que é o comportamento
   que se quer.

   O que morde é `any` EXPLÍCITO no retorno, porque ele desliga a checagem
   em vez de só mudar a grafia. Foi assim que `fetchDealActivities` — que
   era `Promise<any[]>` — entregou linha crua para um componente que lia
   camelCase e escondeu TRÊS bugs de uma vez do compilador: "Invalid Date"
   na lista, bolinha de concluído que nunca marcava, e autor que nunca
   aparecia. Nenhum deles apareceria se o retorno fosse a linha tipada.

   Regra: `any` no retorno é dívida e sai. Ausência de anotação, não.
   Os `any` que sobraram estão listados no plano, com o risco de cada um.
   ============================================================ */

/** Linha de `deal_activities` (+ join do autor) -> contrato camelCase.
 *  Uma implementação só para leitura e escrita: consertar a leitura e
 *  deixar a escrita devolvendo snake_case é o mesmo bug esperando voltar
 *  pela outra ponta. */
const toDealActivity = (a: any): DealActivity => ({
  id: a.id,
  dealId: a.deal_id,
  type: a.type as DealActivity['type'],
  title: a.title,
  description: a.description ?? undefined,
  scheduledAt: a.scheduled_at ?? undefined,
  completedAt: a.completed_at ?? undefined,
  isCompleted: a.is_completed ?? false,
  createdBy: a.created_by ?? undefined,
  createdByName: a.created_by_member?.name ?? undefined,
  createdAt: a.created_at,
  updatedAt: a.updated_at,
});

/** Atividade do painel por tenant: a mesma `DealActivity` do drawer do Kanban
 *  MAIS o lead a que ela pertence. O tipo mora aqui, e não em `types.ts`, porque
 *  os três campos extras só existem quando a leitura traz o embed de `deals`;
 *  colocá-los como opcionais em `DealActivity` faria o drawer — que não pede o
 *  embed — parecer capaz de mostrar o lead e entregar `undefined`.
 *
 *  NÃO tem responsável: `deal_activities` não tem essa coluna. `createdBy`/
 *  `createdByName` é o AUTOR de quem registrou, não quem tem que executar.
 *  Falta registrada na lista "fora do escopo". */
export type TenantActivity = DealActivity & {
  dealTitle: string;
  contactId?: string;
  /** Nome do lead já resolvido: `contacts.name`, senão o telefone, senão o
   *  título do deal. `contacts.name` é nullable e um lead que entrou por anúncio
   *  costuma chegar sem nome — deixar o fallback para a tela é o caminho para o
   *  painel exibir linha em branco. */
  leadName: string;
};

/** Item de `tenant_activity_feed` (B4.2): o mesmo de `get_lead_timeline` mais o
 *  contato. `title` é nulo em nota (o texto vem em `body`); `actor_name` nulo é
 *  evento de sistema. O item `activity` NÃO traz o id da atividade: ação sobre
 *  atividade continua pela leitura de `fetchTenantActivities`. */
export interface TenantFeedItem {
  kind: 'note' | 'activity' | 'stage_move' | 'deal_event' | 'transfer';
  occurred_at: string;
  actor_name: string | null;
  title: string | null;
  body: string | null;
  meta: Record<string, unknown> | null;
  contact_id: string | null;
  contact_name: string | null;
}

/** Os três contadores do painel. */
export interface ActivityCounters {
  /** Não concluídas com lembrete no dia de HOJE, no fuso do workspace. */
  todayPending: number;
  /** Não concluídas com lembrete em dia ANTERIOR a hoje, no fuso do workspace. */
  overdue: number;
  /** Concluídas dentro da janela que a leitura trouxe (30 dias, por padrão) —
   *  NÃO é o total histórico de concluídas do tenant. */
  completed: number;
}

const toTenantActivity = (a: any): TenantActivity => {
  const contact = a.deal?.contact;
  return {
    ...toDealActivity(a),
    dealTitle: a.deal?.title ?? '',
    contactId: a.deal?.contact_id ?? undefined,
    leadName: contact?.name || contact?.phone_number || a.deal?.title || 'Lead sem nome',
  };
};

/** Dia civil (YYYY-MM-DD) de um instante NO FUSO DADO. `en-CA` é o locale que
 *  formata nessa ordem, então a string sai comparável por `<`/`===` sem
 *  aritmética de offset — que é onde horário de verão morde. */
const civilDay = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(iso));

/** FUNÇÃO PURA: recebe a lista, o fuso do workspace e o "agora"; devolve os três
 *  contadores. Não lê relógio nem fuso do navegador — os dois entram por
 *  parâmetro, que é o que a torna testável e o que impede o painel de contar o
 *  dia errado para um workspace fora do fuso de quem está olhando.
 *
 *  Os três baldes são DISJUNTOS por dia civil: "atrasada" é dia anterior a hoje,
 *  não `scheduled_at < agora`. Com a fronteira no instante, uma tarefa marcada
 *  para hoje às 9h passa a contar nos DOIS baldes às 9h01 e a soma dos
 *  contadores deixa de fechar com a lista. Atividade sem `scheduled_at` (a
 *  `note`, tipicamente) e atividade com lembrete futuro não entram em nenhum
 *  contador — aparecem na lista e é assim que tem que ser: não há prazo para
 *  vencer.
 *
 *  `timeZone` inválido faz `Intl` lançar `RangeError`, e isso é proposital: o
 *  painel tem que falhar visível em vez de silenciosamente contar no fuso do
 *  navegador. */
export const deriveActivityCounters = (
  activities: TenantActivity[],
  timeZone: string,
  now: Date = new Date(),
): ActivityCounters => {
  const today = civilDay(now.toISOString(), timeZone);
  let todayPending = 0;
  let overdue = 0;
  let completed = 0;
  for (const a of activities) {
    if (a.isCompleted) { completed++; continue; }
    if (!a.scheduledAt) continue;
    const day = civilDay(a.scheduledAt, timeZone);
    if (day === today) todayPending++;
    else if (day < today) overdue++;
  }
  return { todayPending, overdue, completed };
};

const formatResponseTime = (ms: number): string => {
  if (!ms || ms === 0) return '0s';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return `${minutes}m ${remainingSeconds}s`;
};

const calculateTrend = (today: number, yesterday: number): string => {
  if (yesterday === 0) return today > 0 ? '+100%' : '0%';
  const diff = ((today - yesterday) / yesterday) * 100;
  return `${diff >= 0 ? '+' : ''}${diff.toFixed(0)}%`;
};

/* ============================================================
   PERÍODO DO DASHBOARD
   O limite de dia é o do WORKSPACE (`nina_settings.timezone`),
   nunca o do navegador.
   ============================================================ */

/**
 * Como o front pede o período das métricas.
 *
 * `number` CONTINUA VALENDO e é o default: é o que `Dashboard.tsx:52` passa
 * hoje, e é o único modo em que "Tempo Médio" tem valor (ver o contrato no
 * JSDoc de `fetchDashboardMetrics`).
 *
 * As datas de `intervalo` são `'YYYY-MM-DD'` NO FUSO DO WORKSPACE, as duas
 * INCLUSIVE — `{ inicio: '2026-09-01', fim: '2026-09-01' }` é o dia 1 inteiro.
 * Quem escolhe a data numa tela escolhe um dia do calendário dela, não um
 * instante UTC; a conversão para instante é aqui, uma vez.
 */
/**
 * Desfecho de um disparo da `meta-ads-sync` pela porta de JWT.
 *
 * `code` mais usado: `sync_muito_recente` (429 da guarda de intervalo — não é
 * falha, é "agora não"), `ad_account_not_allowed`, `meta_token_missing`,
 * `meta_ad_account_missing`, `tenant_id_invalido` (400) e `forbidden` (403:
 * quem chama não é owner/admin da empresa ativa).
 */
export type MetaSyncResult =
  | { status: 'ok'; resumo: unknown }
  | { status: 'erro'; code: string; detail: string };

/** W06: erro de `connect_meta_ad_account`/`disconnect_meta_ad_account` pelo
 *  SQLSTATE (42501 forbidden, 22023 invalid_input, P0002 not_found). Só o código no log. */
function erroDeContaMeta(rpc: string, error: { code?: string; message?: string }): MetaAccountChangeResult {
  const code = error.code === '42501' ? 'forbidden'
    : error.code === '22023' ? 'invalid_input'
    : error.code === 'P0002' ? 'not_found'
    : 'desconhecido';
  console.error(`[API] ${rpc}:`, { sqlstate: error.code, code });
  return { status: 'erro', code, message: typeof error.message === 'string' ? error.message : '' };
}

export type PeriodoDashboard =
  | number
  | { modo: 'intervalo'; inicio: string; fim: string }
  | { modo: 'tudo' };

interface JanelaDashboard {
  /** Instante UTC INCLUSIVO. `null` só em `'tudo'`: sem recorte inferior. */
  inicio: string | null;
  /** Instante UTC EXCLUSIVO (`lt`, não `lte`). Fechar o dia com `23:59:59.999`
   *  perde o que cai nos milissegundos finais; a meia-noite do dia seguinte,
   *  exclusiva, não tem buraco. `null` só em `'tudo'`. */
  fim: string | null;
  /** Início do período ANTERIOR de mesma duração, para a variação. `null` em
   *  `'tudo'`, onde não existe "período anterior a tudo". */
  inicioAnterior: string | null;
  modo: 'dias' | 'intervalo' | 'tudo';
}

const doisDigitos = (n: number): string => String(n).padStart(2, '0');

/** Minutos que `tz` está à frente do UTC NO INSTANTE dado. É por instante
 *  porque fuso com horário de verão muda de deslocamento no meio do ano. */
const deslocamentoMinutos = (tz: string, instante: Date): number => {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(instante);
  const v = (tipo: string) => Number(partes.find(p => p.type === tipo)?.value);
  // `hour12: false` devolve '24' em vez de '00' em parte das engines.
  const relogioComoUTC = Date.UTC(v('year'), v('month') - 1, v('day'), v('hour') % 24, v('minute'), v('second'));
  // Trunca para segundo: o relógio formatado não tem milissegundo, e a
  // diferença crua daria um deslocamento fracionário.
  return (relogioComoUTC - Math.floor(instante.getTime() / 1000) * 1000) / 60000;
};

/** Um `Intl.DateTimeFormat` por fuso, reaproveitado. Construir o formatter é a
 *  parte cara, e `diaNoFuso` agora roda DENTRO de laço por linha de mensagem
 *  (ver `fetchChartData`) — um formatter novo por linha custaria mais que a
 *  própria consulta. */
const formatterDeDia = new Map<string, Intl.DateTimeFormat>();

/** O dia do calendário ('YYYY-MM-DD') que é "hoje" no fuso do workspace —
 *  que pode não ser o "hoje" do navegador de quem está olhando. */
export const diaNoFuso = (tz: string, instante: Date = new Date()): string => {
  let fmt = formatterDeDia.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    });
    formatterDeDia.set(tz, fmt);
  }
  const partes = fmt.formatToParts(instante);
  const v = (tipo: string) => partes.find(p => p.type === tipo)!.value;
  return `${v('year')}-${v('month')}-${v('day')}`;
};

/** Instante UTC (ISO) do relógio `hora` ('HH:mm') do dia `dia` ('YYYY-MM-DD')
 *  no fuso `tz`. É a conversão "hora de parede do workspace -> instante" que
 *  toda tela que grava ou recorta data usa — nunca o fuso do navegador. */
export const instanteNoFuso = (dia: string, hora: string, tz: string): string => {
  const [ano, mes, d] = dia.split('-').map(Number);
  const [h, mi] = hora.split(':').map(Number);
  const relogio = Date.UTC(ano, mes - 1, d, h, mi, 0);
  // DUAS PASSADAS: o deslocamento é medido NUM instante, e o instante que
  // procuramos depende do deslocamento. Uma passada só erra por uma hora nas
  // datas em que o horário de verão vira. O Brasil não tem mais DST, mas o
  // fuso vem de uma lista onde há quem tenha.
  const aproximado = relogio - deslocamentoMinutos(tz, new Date(relogio)) * 60000;
  const exato = relogio - deslocamentoMinutos(tz, new Date(aproximado)) * 60000;
  return new Date(exato).toISOString();
};

/** CONVERSÃO DA COORTE — fórmula única do Dashboard e do Pipeline (B5.1).
 *  Dos deals CRIADOS na janela (`naJanela(createdAt)`, que quem chama recorta
 *  no fuso do tenant), quantos % foram ganhos — `wonAt` em qualquer data.
 *  Coorte vazia = 0, nunca divisão por zero. */
export const conversaoDaCoorte = (
  deals: { createdAt?: string; wonAt?: string }[],
  naJanela: (criadoEm: Date) => boolean,
): number => {
  const coorte = deals.filter(d => d.createdAt && naJanela(new Date(d.createdAt)));
  return coorte.length > 0 ? (coorte.filter(d => d.wonAt).length / coorte.length) * 100 : 0;
};

/** Instante UTC da meia-noite do dia `dia` no fuso `tz`. */
const inicioDoDiaEmUTC = (dia: string, tz: string): string => instanteNoFuso(dia, '00:00', tz);

/** Soma dias a 'YYYY-MM-DD'. Aritmética de CALENDÁRIO, em UTC de propósito:
 *  aqui não há fuso envolvido, é só andar na folhinha. */
export const somaDias = (dia: string, n: number): string => {
  const [ano, mes, d] = dia.split('-').map(Number);
  const t = new Date(Date.UTC(ano, mes - 1, d) + n * 86400000);
  return `${t.getUTCFullYear()}-${doisDigitos(t.getUTCMonth() + 1)}-${doisDigitos(t.getUTCDate())}`;
};

/** Duração do intervalo em dias, com as duas pontas inclusive. */
const diasEntre = (inicio: string, fim: string): number => {
  const [a1, m1, d1] = inicio.split('-').map(Number);
  const [a2, m2, d2] = fim.split('-').map(Number);
  return Math.round((Date.UTC(a2, m2 - 1, d2) - Date.UTC(a1, m1 - 1, d1)) / 86400000) + 1;
};

/** Linhas pedidas por requisição ao PostgREST. */
const PAGINA_POSTGREST = 1000;

/**
 * Baixa TODAS as linhas de uma leitura, em páginas de `range()`.
 *
 * O PostgREST corta a resposta no `max-rows` do projeto (1000 por padrão) SEM
 * erro e SEM aviso: quem lê linha a linha para agregar recebe um número
 * plausível e errado. É o que acontecia com a série do gráfico.
 *
 * O laço avança pelo TAMANHO DO LOTE QUE VOLTOU e para no primeiro lote MENOR
 * que o pedido: sem isso, toda leitura pagava uma ida extra só para receber
 * `[]`. Isso depende de `max-rows` >= `PAGINA_POSTGREST`: com `max-rows`
 * menor, todo lote volta curto e o laço pararia no primeiro, perdendo o resto
 * calado. Conferido em 04/11/2026 na produção: `max_rows = 1000`, igual a
 * `PAGINA_POSTGREST`. Baixar o `max-rows` do projeto exige baixar esta
 * constante junto.
 *
 * `pagina` PRECISA vir com ordenação estável (ordem + desempate por `id`), ou
 * as páginas se sobrepõem e pulam linhas entre requisições.
 */
const paginarTudo = async <T>(
  pagina: (de: number, ate: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> => {
  const todas: T[] = [];
  for (let de = 0; ; ) {
    const { data, error } = await pagina(de, de + PAGINA_POSTGREST - 1);
    if (error) throw error;
    const lote = data ?? [];
    todas.push(...lote);
    if (lote.length < PAGINA_POSTGREST) return todas;
    de += lote.length;
  }
};

const FORMATO_DIA = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Traduz o período pedido pelo front em instantes UTC, fechando o dia no fuso
 * do workspace.
 *
 * ERRO EM VEZ DE PALPITE em data malformada ou intervalo invertido: um `fim`
 * antes do `inicio` devolveria contagem zero, e zero é indistinguível de
 * "não houve nada" na tela.
 */
const montarJanela = (periodo: PeriodoDashboard, tz: string): JanelaDashboard => {
  if (typeof periodo === 'number') {
    if (!Number.isInteger(periodo) || periodo < 1) {
      throw new Error(`Período em dias inválido: ${periodo}. Esperado inteiro >= 1.`);
    }
    const hoje = diaNoFuso(tz);
    const primeiroDia = somaDias(hoje, -(periodo - 1));
    return {
      inicio: inicioDoDiaEmUTC(primeiroDia, tz),
      fim: inicioDoDiaEmUTC(somaDias(hoje, 1), tz),
      inicioAnterior: inicioDoDiaEmUTC(somaDias(primeiroDia, -periodo), tz),
      modo: 'dias',
    };
  }

  if (periodo.modo === 'tudo') {
    return { inicio: null, fim: null, inicioAnterior: null, modo: 'tudo' };
  }

  if (!FORMATO_DIA.test(periodo.inicio) || !FORMATO_DIA.test(periodo.fim)) {
    throw new Error(`Intervalo inválido: esperado 'YYYY-MM-DD' em inicio e fim, veio '${periodo.inicio}'..'${periodo.fim}'.`);
  }
  const dias = diasEntre(periodo.inicio, periodo.fim);
  if (dias < 1) {
    throw new Error(`Intervalo invertido: fim '${periodo.fim}' é anterior a inicio '${periodo.inicio}'.`);
  }
  return {
    inicio: inicioDoDiaEmUTC(periodo.inicio, tz),
    fim: inicioDoDiaEmUTC(somaDias(periodo.fim, 1), tz),
    inicioAnterior: inicioDoDiaEmUTC(somaDias(periodo.inicio, -dias), tz),
    modo: 'intervalo',
  };
};

const emptyMetrics = (): StatMetric[] => [
  { label: 'Atendimentos', value: '0', trend: '0%', trendUp: true },
  { label: 'Conversões', value: '0', trend: '0%', trendUp: true },
  { label: 'Tempo Médio', value: '0s', trend: '-', trendUp: true },
  { label: 'Novos Leads', value: '0', trend: '0%', trendUp: true },
];

/* ============================================================
   META ADS — validação no limite da Edge Function.

   `supabase.functions.invoke<T>` não valida nada: o `T` é afirmação, não
   checagem. Por isso a chamada usa `invoke<unknown>` e o corpo passa por
   estas duas funções antes de virar tipo — declarar `invoke<MetaAdAccountsPage>`
   seria o mesmo `as any` com outra grafia.
   ============================================================ */

const META_ERROR_CODES: readonly MetaFunctionErrorCode[] = [
  'forbidden',
  'tenant_id_missing',
  'meta_token_missing',
  'settings_read_failed',
  'meta_error',
  'meta_unreachable',
  'meta_resposta_invalida',
  'method_not_allowed',
  'internal_error',
  // Esta lista é o que o cliente RECONHECE: código que não está aqui vira
  // `desconhecido`. `whitelist_read_failed` esteve aqui por um dia e saiu com o
  // recorte por `tenant_ad_accounts` — a function não emite mais.
  // `account_locked` (409) NÃO entra: ele não é erro, é `status: 'travada'`.
];

/** O corpo de um !2xx NÃO chega em `data`: o supabase-js lança
 *  `FunctionsHttpError` e guarda o `Response` cru em `error.context`
 *  (`functions-js/FunctionsClient`). Sem ler dali, `forbidden` e
 *  `meta_token_missing` chegam na tela como a MESMA mensagem — e um é
 *  permissão, o outro é configuração. */
const readMetaErrorCode = (body: unknown): MetaFunctionErrorCode => {
  const raw = (body && typeof body === 'object')
    ? (body as Record<string, unknown>).error
    : undefined;
  return typeof raw === 'string' && (META_ERROR_CODES as readonly string[]).includes(raw)
    ? raw as MetaFunctionErrorCode
    : 'desconhecido';
};

/** `count` e `truncated` são OBRIGATÓRIOS aqui de propósito: com default
 *  `0`/`false`, um corpo sem eles faria a tela anunciar lista completa quando
 *  a verdade é "não sabemos". Corpo fora do contrato vira `contrato_invalido`,
 *  nunca página vazia — é a mesma distinção que a function faz em
 *  `meta-list-adaccounts/index.ts:185-188` do lado dela.
 *
 *  `whitelist_empty` foi exigido aqui por um dia e SAIU junto com o campo: o
 *  recorte por `tenant_ad_accounts` deixou de existir na function quando o
 *  travamento passou a ser a segunda tranca, e um campo que só sabe dizer
 *  `false` é contrato que mente por omissão. Exigir um campo que a function não
 *  manda mais transformaria toda resposta boa em `contrato_invalido`. */
const parseMetaAdAccountsPage = (raw: unknown): MetaAdAccountsPage | null => {
  if (!raw || typeof raw !== 'object') return null;
  const body = raw as Record<string, unknown>;
  if (body.ok !== true) return null;
  if (!Array.isArray(body.accounts)) return null;
  if (typeof body.count !== 'number') return null;
  if (typeof body.truncated !== 'boolean') return null;

  const accounts: MetaAdAccount[] = body.accounts.map((entry) => {
    const a = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    return {
      id: typeof a.id === 'string' ? a.id : null,
      name: typeof a.name === 'string' ? a.name : null,
      // A function repassa `account_status` cru da Graph. Vindo como algo que
      // não é número, cai em `null` — a tela mostra "—", não um tipo mentido.
      accountStatus: typeof a.account_status === 'number' ? a.account_status : null,
      currency: typeof a.currency === 'string' ? a.currency : null,
    };
  });

  return { accounts, count: body.count, truncated: body.truncated };
};

/**
 * `act_<num>` — a forma normalizada do id da conta.
 *
 * ESTA REGRA JÁ EXISTE, em `meta-ads-sync/index.ts:287`, e é ela que decide o
 * valor gravado em `ad_account_id` de TODA linha de `meta_campaigns`/`meta_ads`.
 * A duplicação é da fronteira de runtime — a sync roda em Deno e não importa
 * deste módulo —, não escolha de desenho. Se uma das duas mudar, a leitura desta
 * tela deixa de casar com o que a sync gravou **sem erro nenhum**: a tela mostra
 * lista vazia. Mexeu numa, mexe na outra.
 */
const metaAccountPath = (raw: string): string =>
  raw.startsWith('act_') ? raw : `act_${raw}`;

/* ============================================================
   JANELAS FECHADAS — tipos de `meta_campaign_window_insights`.

   Estes tipos moram AQUI e não em `../types` como `MetaCampaign` e `MetaAd`:
   a trilha do front é dona daquele arquivo, e nada no front consome estas
   janelas ainda. Quando a tela passar a consumi-las, o lugar deles é lá junto
   dos vizinhos — este bloco é ponto de partida, não desenho definitivo.
   ============================================================ */

/** As seis janelas do `CHECK` vigente da tabela
 *  (`20260923080000_meta_campaign_window_insights_today.sql:62`).
 *  `last_60d` NÃO está aqui porque a Graph devolve 400 nela e a migration
 *  20260901120000 apagou as linhas — preset fora desta lista é linha de um
 *  contrato antigo e a leitura ignora, em vez de somar num total que ninguém
 *  sabe o que é.
 *
 *  >>> `today` É A ÚNICA JANELA ABERTA DESTA LISTA. <<<
 *  As quatro fechadas (`last_7d`…`last_90d`) EXCLUEM o dia corrente e param no
 *  dia anterior; `maximum` inclui o dia corrente mas cobre a vida da campanha.
 *  `today` é só o dia de hoje e **cresce ao longo do dia**: o mesmo preset lido
 *  de manhã e à noite devolve números diferentes, e nenhum dos dois é o total
 *  do dia até o dia acabar. Quem exibir precisa dizer isso — ver o campo
 *  `syncedAt` de `MetaCampaignWindow`. */
export const META_WINDOW_PRESETS = [
  'today',
  'last_7d',
  'last_14d',
  'last_30d',
  'last_90d',
  'maximum',
] as const;

export type MetaWindowPreset = typeof META_WINDOW_PRESETS[number];

/** Uma janela da CONTA: a soma das campanhas que veicularam nela, na rodada
 *  corrente daquela janela.
 *
 *  `spend/impressions/clicks/leads` são ADITIVAS e podem ser subtraídas entre
 *  janelas fechadas (`last_14d − last_7d` = a semana anterior). `ctr/cpc/cpl`
 *  são derivadas das somas e NÃO podem: diferença de duas razões não é razão
 *  de nada. Quem quiser o delta de razão recalcula dos componentes subtraídos.
 *
 *  `null` numa aditiva é ausência de LEITURA (nenhuma linha corrente trouxe
 *  valor legível no campo), não zero — `0` é medição, e o `COMMENT` da tabela
 *  separa os dois estados de propósito. */
export interface MetaCampaignWindow {
  preset: MetaWindowPreset;
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  leads: number | null;
  ctr: number | null;
  cpc: number | null;
  cpl: number | null;
  /** O PERÍODO REAL, e a fonte da verdade sobre ele — confira antes de
   *  subtrair, em vez de confiar no nome do preset. Nas janelas fechadas todas
   *  as campanhas da rodada compartilham o par, então é o período exato. No
   *  `maximum` cada campanha tem o seu (é limitado à vida dela): aqui vira o
   *  MENOR `date_start` e o MAIOR `date_stop`, que é o envelope da soma, não um
   *  período que valha para cada parcela. */
  dateStart: string | null;
  dateStop: string | null;
  /** O carimbo da rodada corrente DESTA janela. É por janela porque a falha é
   *  por janela: são seis chamadas à Graph e uma pode falhar sozinha, deixando
   *  aquela janela com a linha da rodada anterior. Duas janelas com `syncedAt`
   *  diferente não têm a mesma idade, e subtrair uma da outra compara rodadas
   *  distintas.
   *
   *  EM `today`, ELE É A ÚNICA COISA QUE DATA O NÚMERO, e a tela tem que dizer
   *  isso. `dateStop` de `today` é o dia de hoje, o que faz o número PARECER
   *  fechado; ele não é. O que a linha afirma é "o acumulado do dia ATÉ o
   *  instante em que a sync rodou" — `syncedAt` —, e a sync roda em intervalos
   *  (guarda de 15 min, cron de horas). Ou seja: o número de `today` é sempre
   *  um parcial com a idade de `syncedAt`, nunca o total do dia. Exibi-lo sem o
   *  horário ao lado é apresentar um parcial como fechado. */
  syncedAt: string;
  /** As campanhas DESTA janela — a conta inteira, não só quem veiculou. Ver
   *  `MetaCampaignWindowCampaign`; a soma das que têm `ranInWindow: true` é
   *  exatamente o total acima. */
  campaigns: MetaCampaignWindowCampaign[];
}

/**
 * Uma campanha DENTRO de uma janela: a métrica de
 * `meta_campaign_window_insights` casada com a identidade de `meta_campaigns`
 * por `campaign_id`.
 *
 * A JUNÇÃO É EM MEMÓRIA, e não colunas novas na tabela de janelas. O motivo é o
 * que a própria sync já declara em `meta-ads-sync/index.ts:921-923`:
 * `campaign_name` NÃO é pedido na chamada de insights porque o nome já vive em
 * `meta_campaigns`, e duplicá-lo criaria duas versões do mesmo texto. Gravar
 * nome/status/objetivo aqui seria escrevê-los SEIS vezes por campanha, uma por
 * preset, e a divergência apareceria no dia em que uma janela falhasse sozinha.
 * A view que faria a junção no banco está prevista (`20260831160000:68-71`) e
 * registrada como dívida no passo-a-passo — não entrou porque duas queries que
 * já existem resolvem.
 *
 * >>> NENHUMA MÉTRICA VEM DE `meta_campaigns`, E ISSO É ESTRUTURAL. <<<
 * Aquela tabela carrega o `last_30d` do bloco aninhado de `campQs`, que é o
 * "dois escritores divergentes" declarado do projeto
 * (`meta-ads-sync/index.ts:56-67`). Se o `spend` dela vazasse para cá, a janela
 * de 7 dias mostraria número de 30 dias sem erro nenhum. Por isso a leitura de
 * identidade seleciona SÓ as cinco colunas de identidade: não existe de onde
 * vazar, nem por engano de quem editar isto depois.
 */
export interface MetaCampaignWindowCampaign {
  /** A chave da junção: `campaign_id`, que é a coluna que as duas tabelas
   *  compartilham — nunca o `id` uuid, que é de cada linha e não casa nada. */
  campaignId: string;
  /** IDENTIDADE, de `meta_campaigns`. Vem `null` nos dois casos em que aquela
   *  tabela não tem a campanha: a coluna era nula na Meta, ou a campanha só
   *  existe na tabela de janelas (ver `ranInWindow`). */
  name: string | null;
  objective: string | null;
  status: string | null;
  effectiveStatus: string | null;
  /**
   * `false` = a campanha existe na conta e NÃO tem linha corrente nesta janela.
   *
   * É o estado 1 do COMMENT da tabela — "não veiculou nesse período" —, e as
   * sete métricas abaixo vêm `null`, **nunca `0`**: zero afirmaria gasto medido
   * num período que não foi medido. É isso que faz `hasInsightData` recusá-la,
   * `isOperating` devolver `false`, e a campanha cair atrás do botão "mostrar N
   * pausadas ou sem dado" em vez de aparecer na grade como campanha que gastou
   * R$ 0.
   *
   * `true` com `name` nulo é o caso inverso e ele EXISTE: a campanha veio na
   * chamada de insights e não está em `meta_campaigns`. A causa conhecida é o
   * truncamento de `/campaigns` em `MAX_PAGES × PAGE_LIMIT_CAMPAIGNS` = 250,
   * que já mordeu uma conta real (dívida registrada no passo-a-passo). Ela
   * entra na lista com a métrica que tem e sem nome, em vez de sumir — sumir
   * faria a soma das campanhas não bater com o total da janela, calada.
   */
  ranInWindow: boolean;
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  leads: number | null;
  /** e92 (b) Leva 1: por campanha, como a Meta devolveu; nunca somados nem entram no total da janela
   *  (alcance não é aditivo: a mesma pessoa aparece em várias campanhas). `null` = sem leitura. */
  conversasIniciadas: number | null;
  reach: number | null;
  frequency: number | null;
  /** Derivadas dos componentes DESTA campanha, pela mesma regra de divisor do
   *  resto do arquivo: divisor 0 ou nulo devolve `null`. */
  ctr: number | null;
  cpc: number | null;
  cpl: number | null;
  /** O período que a Meta devolveu para ESTA campanha nesta janela. Nas quatro
   *  janelas fechadas é igual em todas as campanhas da rodada; em `maximum` é
   *  próprio de cada uma (é limitado à vida dela), e aí o par do nível da
   *  janela é só o envelope. Nulo quando `ranInWindow` é `false`. */
  dateStart: string | null;
  dateStop: string | null;
}

/** `Partial` de propósito: janela AUSENTE é resposta legítima — nenhuma
 *  campanha veiculou naquele período, e a Meta não devolve linha para
 *  campanha sem veiculação. Zerar as que faltam afirmaria gasto zero num
 *  período onde a medição não existe. */
export type MetaCampaignWindows = Partial<Record<MetaWindowPreset, MetaCampaignWindow>>;

/** A sessão deste navegador caiu (revogada em outro aparelho, por exemplo) e não
 *  renovou. `gravada`: true = a mensagem já estava gravada e ficou na fila (sai
 *  no próximo disparo depois do login); false = nada foi gravado e o texto pode
 *  voltar para a caixa sem risco de envio duplicado. */
export class SessaoExpiradaError extends Error {
  constructor(public readonly gravada: boolean) {
    super('Sua sessão expirou. Entre de novo para enviar.');
    this.name = 'SessaoExpiradaError';
  }
}

/** Confere a sessão NO SERVIDOR — o mesmo `getUser` do send-human-message — e
 *  tenta renovar uma vez. Token de sessão revogada ainda tem assinatura válida:
 *  passa no gateway e só cai no `getUser` (incidente do id-22, 27/10). */
async function sessaoValida(): Promise<boolean> {
  const { error } = await supabase.auth.getUser();
  if (!error) return true;
  const { data, error: refreshError } = await supabase.auth.refreshSession();
  return !refreshError && !!data.session;
}

/* ============================================================
   D17 · ONBOARDING PASSO 1 (WhatsApp) — contrato em docs/05-BACKEND.md
   (`whatsapp-connect` e `validate-setup`). Nenhuma função lança: o erro
   volta tipado, para a tela escolher a frase.
   ============================================================ */

export type OnboardingErro = 'number_in_use' | 'evolution_unavailable' | 'timeout' | 'invalid_input' | 'unknown';
export type WhatsappConnectionStatus = 'disconnected' | 'connecting' | 'connected';
type OnboardingFalha = { ok: false; error: OnboardingErro; message?: string };

const ONBOARDING_ERROS: readonly OnboardingErro[] = ['number_in_use', 'evolution_unavailable', 'timeout', 'invalid_input'];

/** Corpo de !2xx de Edge: o supabase-js guarda o `Response` em `error.context`. */
const lerErroDaEdge = async (error: unknown): Promise<{ codigo: string | null; message?: string }> => {
  const context = (error as { context?: unknown }).context;
  if (!(context instanceof Response)) return { codigo: null };
  const corpo = await context.json().catch(() => null) as Record<string, unknown> | null;
  return {
    codigo: typeof corpo?.error === 'string' ? corpo.error : null,
    message: typeof corpo?.message === 'string' ? corpo.message : undefined,
  };
};

/** `catalog-site-import` (contrato em docs/provas/CATALOGO-SITE.md). Recusa vira um
 *  código da lista fixa (`codigoDoSite`); a `message` do corpo não é lida: a tela
 *  tem a frase de cada código. Log: só a ação e o código. Não lança. */
const chamarCatalogoDoSite = async (
  body: Record<string, unknown>,
): Promise<{ ok: true; dados: Record<string, unknown> } | { ok: false; codigo: CodigoDoSite }> => {
  try {
    const { data, error } = await supabase.functions.invoke<Record<string, unknown>>('catalog-site-import', { body });
    if (error) {
      const codigo = codigoDoSite((await lerErroDaEdge(error)).codigo);
      console.error('[API] catalog-site-import falhou:', { acao: body.acao, codigo });
      return { ok: false, codigo };
    }
    if (!data || typeof data !== 'object') {
      console.error('[API] catalog-site-import falhou:', { acao: body.acao, codigo: 'unexpected' });
      return { ok: false, codigo: 'unexpected' };
    }
    return { ok: true, dados: data };
  } catch {
    console.error('[API] catalog-site-import falhou:', { acao: body.acao, codigo: 'unexpected' });
    return { ok: false, codigo: 'unexpected' };
  }
};

const paraOnboardingErro = (codigo: string | null): OnboardingErro =>
  codigo && (ONBOARDING_ERROS as readonly string[]).includes(codigo) ? codigo as OnboardingErro : 'unknown';

/** `whatsapp-connect` com o tenant ativo. */
const chamarWhatsappConnect = async (
  corpo: Record<string, unknown>,
): Promise<{ ok: true; dados: Record<string, unknown> } | OnboardingFalha> => {
  const tenantId = requireActiveTenantId();
  const { data, error } = await supabase.functions.invoke<unknown>('whatsapp-connect', {
    body: { tenant_id: tenantId, ...corpo },
  });
  if (error) {
    const { codigo } = await lerErroDaEdge(error);
    console.error('[API] whatsapp-connect falhou:', { action: corpo.action, codigo });
    return { ok: false, error: paraOnboardingErro(codigo) };
  }
  if (!data || typeof data !== 'object') return { ok: false, error: 'unknown' };
  return { ok: true, dados: data as Record<string, unknown> };
};

/** Codex D17-back: as 5 do Passo 1 nunca lançam. Sem tenant ativo
 *  (`requireActiveTenantId`) ou qualquer exceção (rede, `invoke`, leitura) →
 *  `{ ok:false, error:'unknown' }`. No log, só o nome do erro. */
const semLancar = async <T,>(nome: string, f: () => Promise<T | OnboardingFalha>): Promise<T | OnboardingFalha> => {
  try {
    return await f();
  } catch (e) {
    console.error(`[API] ${nome} lançou:`, e instanceof Error ? e.name : typeof e);
    return { ok: false, error: 'unknown' };
  }
};

const comoStatus = (v: unknown): WhatsappConnectionStatus | null =>
  v === 'disconnected' || v === 'connecting' || v === 'connected' ? v : null;

const textoOuNull = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/* ============================================================
   D17.2 · ONBOARDING PASSO 2 (Sua IA) e D17.3 · PASSO 3 (Atendimento)
   Mesma regra do Passo 1: nenhuma função lança; o erro volta tipado.
   ============================================================ */

export type PassoErro = 'invalid_input' | 'forbidden' | 'timeout' | 'unknown';
type PassoFalha = { ok: false; error: PassoErro; message?: string };

export type TomDeVoz = 'formal' | 'consultivo' | 'descontraido';
export type AcaoDeCompra = 'passar_para_equipe' | 'enviar_proposta' | 'qualificar_lead';

/** Formulário do Passo 2. `products` e `neverSay`: um por linha. */
export interface AgentStepForm {
  companyName: string;
  aiName: string;
  role: string;
  products: string;
  differentials: string;
  conversionAction: AcaoDeCompra;
  tone: TomDeVoz;
  personality: string;
  neverSay: string;
}

// O que o `generate-prompt` recebe. Rótulos iguais aos do gerador antigo
// (PromptGeneratorSheet.tsx:54-56), para o prompt sair como sai hoje.
const ROTULO_ACAO: Record<AcaoDeCompra, string> = {
  passar_para_equipe: 'Passar a conversa para a equipe',
  enviar_proposta: 'Enviar proposta',
  qualificar_lead: 'Qualificar lead',
};
const ROTULO_TOM: Record<TomDeVoz, string> = { formal: 'formal', consultivo: 'consultivo', descontraido: 'descontraído' };
// Mesmo default do gerador antigo (PromptGeneratorSheet.tsx:89).
const LEAD_TALK_PERCENTAGE_PADRAO = 7;
// Teto do lado do cliente para as duas Edges de IA (playbook e prompt).
const TETO_IA_MS = 90_000;

const ehTimeout = (error: unknown): boolean => {
  const nome = ((error as { context?: { name?: unknown } }).context?.name);
  return nome === 'AbortError' || nome === 'TimeoutError';
};

/** Erro de RPC → erro tipado. `invalid_input: <frase>` vira a frase. */
const paraPassoFalha = (error: { code?: string; message?: string } | null): PassoFalha => {
  const msg = error?.message ?? '';
  if (error?.code === '42501') return { ok: false, error: 'forbidden' };
  if (error?.code === '22023') return { ok: false, error: 'invalid_input', message: msg.replace(/^invalid_input:\s*/, '') };
  if (error?.code === '23514') {
    const frase = msg.includes('qualification_questions_max5') ? 'No máximo 5 perguntas.'
      : msg.includes('off_hours_message_500') ? 'Mensagem fora do horário passa de 500 caracteres.'
      : msg.includes('handoff_message_500') ? 'Mensagem ao passar para a equipe passa de 500 caracteres.'
      : 'Valor fora do limite.';
    return { ok: false, error: 'invalid_input', message: frase };
  }
  return { ok: false, error: 'unknown' };
};

const texto = (v: unknown): string => (typeof v === 'string' ? v : '');

/** key estável da pergunta: o texto em slug; repetida ganha _2, _3. */
const chavesDasPerguntas = (perguntas: string[]): string[] => {
  const usadas = new Map<string, number>();
  return perguntas.map((q) => {
    const base = q.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'pergunta';
    const n = (usadas.get(base) ?? 0) + 1;
    usadas.set(base, n);
    return n === 1 ? base : `${base}_${n}`;
  });
};

export type PassoDaPendencia = 'whatsapp' | 'ia' | 'testar';
/** Mensagem do teste. Nas mensagens `ai`, `qualificacao` são as chaves que a
 *  resposta daquele turno devolveu (o front só repassa): é assim que o teste
 *  acumula as perguntas já respondidas, turno a turno, como no WhatsApp. */
export interface MensagemDoTeste { role: 'contact' | 'ai'; content: string; qualificacao?: string[] }
const MAX_MENSAGENS_TESTE = 20;
const MAX_CARACTERES_MENSAGEM_TESTE = 1000;
/** Falha do teste: os erros do Passo 4 + `rate_limited` (30 testes por hora por empresa). */
type PreviewFalha = { ok: false; error: PassoErro | 'rate_limited'; message?: string };

/** Leitor ÚNICO de `nina_settings_public` para os dados que o boot e várias
 *  telas usam (nome da empresa, nome da IA, fuso): uma ida ao banco por empresa,
 *  guardada por `lerPorEmpresa` (limpa na troca de empresa e depois de gravar).
 *  Filtro explícito por `tenant_id`: a view devolve as linhas de todas as
 *  empresas de que a pessoa é membro (§8 127). Sem linha: nulos. */
const lerConfigPublica = (tenantId: string) =>
  lerPorEmpresa('nina_settings_public', tenantId, async () => {
    const { data, error } = await supabase
      .from('nina_settings_public')
      .select('company_name, sdr_name, timezone, whatsapp_api_oficial')
      .eq('tenant_id', tenantId)
      .maybeSingle();
    if (error) throw error;
    return {
      companyName: data?.company_name ?? null, sdrName: data?.sdr_name ?? null, timezone: data?.timezone ?? null,
      apiOficial: data?.whatsapp_api_oficial === true,
    };
  });

/** Linha do quadro no formato da `pipeline_lista` (plano). */
type LinhaDoQuadro = Record<string, any> & { id: string; contact_id: string | null };

/** Card do Pipeline a partir das linhas: lê em lote (só dos ids recebidos) a
 *  conversa de cada contato e a próxima atividade de cada negócio. Usado pela
 *  página da `pipeline_lista` e pelo link direto. */
async function montarDealsDoQuadro(tenantId: string, linhas: LinhaDoQuadro[]): Promise<Deal[]> {
    const emLotes = (ids: string[]) =>
      Array.from({ length: Math.ceil(ids.length / 200) }, (_, i) => ids.slice(i * 200, (i + 1) * 200));
    // Falha de uma leitura de apoio não derruba o quadro: o card sai sem o
    // dado dela, como antes (o erro era ignorado).
    // Os lotes saem JUNTOS (lentidão no celular): um depois do outro, 2.200
    // negócios davam 11 + 11 idas ao banco em série.
    const lerEmLotes = async <T>(ids: string[], pagina: (lote: string[], de: number, ate: number) => PromiseLike<{ data: T[] | null; error: unknown }>) => {
      try {
        const partes = await Promise.all(emLotes(ids).map((lote) => paginarTudo<T>((de, ate) => pagina(lote, de, ate))));
        return partes.flat();
      } catch (error) {
        console.error('[API] Error fetching pipeline support rows:', error);
        return [] as T[];
      }
    };

    const contactIds = linhas.map(d => d.contact_id).filter((id): id is string => id !== null);
    const dealIds = linhas.map(d => d.id);
    // Conversas e próximas atividades também em paralelo entre si.
    const [conversations, nextActivities] = await Promise.all([lerEmLotes<{ id: string; contact_id: string }>(contactIds, (lote, de, ate) => supabase
      .from('conversations')
      .select('id, contact_id')
      .eq('tenant_id', tenantId)
      .in('contact_id', lote)
      .order('id', { ascending: true })
      .range(de, ate)),

    /* Próxima atividade aberta por deal — segunda query, mesmo padrão da de
       conversations acima, para não engordar o select da query mais quente
       do CRM com um join que traria o histórico inteiro.
       Só duas colunas, e o filtro descarta o que não é compromisso vivo:
       `is_completed = false` e `scheduled_at NOT NULL`. Sem recorte por
       data de propósito — a atividade VENCIDA e não concluída é justamente
       a que o card precisa mostrar como atrasada.
       O PostgREST não tem DISTINCT ON, então a redução para "a próxima" é
       aqui: vem ordenado por `scheduled_at` ascendente e a primeira linha
       de cada deal é a mais próxima — vencida primeiro, que é a ordem certa
       de atenção. */
    // Lote por deal: todas as atividades de um deal caem no mesmo lote, então
    // "a primeira de cada deal" continua sendo a mais próxima.
    lerEmLotes<{ deal_id: string; scheduled_at: string | null }>(dealIds, (lote, de, ate) => supabase
      .from('deal_activities')
      .select('deal_id, scheduled_at')
      .eq('tenant_id', tenantId)
      .in('deal_id', lote)
      .eq('is_completed', false)
      .not('scheduled_at', 'is', null)
      .order('scheduled_at', { ascending: true })
      .order('id', { ascending: true })
      .range(de, ate)),
    ]);
    const convMap = new Map(conversations.map(c => [c.contact_id, c.id]));

    const nextActivityMap = new Map<string, string>();
    for (const a of nextActivities) {
      if (a.deal_id && a.scheduled_at && !nextActivityMap.has(a.deal_id)) {
        nextActivityMap.set(a.deal_id, a.scheduled_at);
      }
    }

    return linhas.map((d: any) => ({
      id: d.id,
      title: d.title,
      company: d.company || d.contact_name || d.contact_call_name || 'Sem empresa',
      value: Number(d.value) || 0,
      stage: d.stage,
      stageId: d.stage_id,
      ownerAvatar: d.owner_avatar || 'https://ui-avatars.com/api/?name=NA&background=334155&color=fff',
      ownerId: d.owner_id,
      ownerName: d.owner_name ?? undefined,
      tags: d.tags || [],
      dueDate: d.due_date,
      priority: (d.priority || 'medium') as 'low' | 'medium' | 'high',
      contactId: d.contact_id,
      contactName: d.contact_name || d.contact_call_name,
      contactPhone: d.contact_phone_number,
      contactEmail: d.contact_email,
      // SEMPRE presente no retorno, `null` quando a origem é desconhecida.
      // `?? null` e não `|| null`: aqui os dois dariam o mesmo resultado, mas
      // só o primeiro diz que a distinção que importa é ausente vs. vazio.
      contactSource: d.contact_source ?? null,
      wonAt: d.won_at,
      lostAt: d.lost_at,
      // `lostReason` e o ROTULO, derivado no banco — serve para exibir e para o
      // agrupamento do Dashboard. `lostReasonId` e a referencia, e e ele que o
      // modal de perda precisa para pre-selecionar o motivo atual na lista.
      lostReason: d.lost_reason,
      lostReasonId: d.lost_reason_id ?? null,
      // Só a nota de qualificação (o painel do negócio não usa o resto da memória).
      clientMemory: d.qualification_score != null
        ? ({ lead_profile: { qualification_score: Number(d.qualification_score) } } as unknown as ClientMemory)
        : null,
      conversationId: convMap.get(d.contact_id) ?? undefined,
      nextActivityAt: nextActivityMap.get(d.id) ?? undefined,
      // Já vinha no select e era descartado aqui. É a entrada do negócio
      // no funil — ver o comentário de `createdAt` em types.ts para o que ele
      // NÃO é (tempo na fase atual).
      createdAt: d.created_at ?? undefined,
      // Entrada na etapa ATUAL: o tempo do drawer conta daqui (espec §4.3).
      stageEnteredAt: d.stage_entered_at ?? undefined,
    }));
}

/* API oficial da Meta (cloud_api) — Edges da sessão B: `whatsapp-cloud-setup` e
   `whatsapp-templates`. Contrato em RASCUNHO (13/11), pendente do OK do tech lead. */
export type ModeloParaEnviar = { nome: string; idioma: string; variaveis: string[] };
export type ModeloAprovado = { nome: string; idioma: string; categoria: string; texto: string; variaveis: number; suportado: boolean };

/** Códigos que a `send-human-message` devolve (`supabase/functions/send-human-message`
 *  e `_shared/auth.ts`). Fora da lista não vai para log nem para a tela (Codex R7). */
const CODIGOS_DO_DISPARO = new Set([
  'unauthorized', 'forbidden', 'no_tenant', 'tenant_id_required', 'tenant_lookup_failed',
  'conversation_id_required', 'conversation_lookup_failed', 'conversation_not_found', 'unexpected',
]);

/** Frases fixas do "Enviar" para a tela (Codex R6 item 6: nunca o texto do PostgREST). */
export const ERRO_DO_ENVIO = {
  conversa: 'Conversa não encontrada nesta empresa. Recarregue a página.',
  mensagem: 'Não foi possível registrar a mensagem. Tente de novo.',
  fila: 'Não foi possível colocar a mensagem na fila de envio. Tente de novo.',
} as const;

export const api = {
  /**
   * Métricas do topo do dashboard, no período pedido.
   *
   * QUEM SOMA É O POSTGRES. As quatro contagens (e as quatro do período
   * anterior) são `count: 'exact', head: true`: volta número, não linha. Nada
   * é filtrado nem contado em memória aqui.
   *
   * O LIMITE DE DIA É O DO WORKSPACE. `nina_settings.timezone` via
   * `fetchMarketingSettings` — o leitor único dessa coluna. Sem fuso
   * configurado esta função LANÇA em vez de devolver zeros: zero na tela é
   * indistinguível de "não aconteceu nada", e afirmar isso sem saber fechar o
   * dia é a tela mentindo.
   *
   * TEMPO MÉDIO SÓ VALE NO MODO `number`. Ele é a única métrica que ainda
   * agrega em memória (baixa `nina_response_time` linha a linha e faz a média
   * no browser), e por isso não acompanha intervalo nem 'tudo': em
   * `{ modo: 'intervalo' }` e `{ modo: 'tudo' }` ele devolve `'-'` e NÃO
   * consulta o banco. Não é esconder — é não afirmar um número de um período
   * diferente do que os outros três mostram. Vira agregação no servidor num
   * passo próprio (RPC); está na lista "fora do escopo".
   *
   * EM 'tudo' NÃO HÁ VARIAÇÃO: `trend` é `'-'` nas quatro, porque não existe
   * período anterior a "tudo", e as quatro consultas de comparação nem são
   * disparadas.
   *
   * ------------------------------------------------------------------
   * CONTRATO PRO FRONT
   * 1. Três modos: `7` (últimos N dias até hoje), `{ modo:'intervalo',
   *    inicio, fim }` com `'YYYY-MM-DD'` inclusive nas duas pontas, e
   *    `{ modo:'tudo' }`. O `number` é o default e não quebra quem já chama.
   * 2. As datas do intervalo são dias do calendário DO WORKSPACE
   *    (`nina_settings.timezone`) — não mande ISO com hora, não converta no
   *    navegador: a virada de dia é fechada aqui.
   * 3. "Tempo Médio" SÓ TEM VALOR no modo `number`. Em intervalo e em 'tudo'
   *    ele volta `'-'`: é a única métrica que ainda soma em memória, e mostrar
   *    o número dela de um período diferente do das outras três seria mentir.
   * 4. Em 'tudo' as quatro vêm com `trend: '-'` — não há período anterior.
   * 5. `fetchChartData` recebe o mesmo `PeriodoDashboard`.
   * ------------------------------------------------------------------
   */
  fetchDashboardMetrics: async (periodo: PeriodoDashboard = 1): Promise<StatMetric[]> => {
    const tenantId = getActiveTenantId();
    if (!tenantId) return emptyMetrics();

    // FORA DO `try` de propósito: falta de fuso e período malformado são erro
    // de contrato, não falha de rede. O `catch` abaixo os transformaria em
    // `emptyMetrics()` e a tela mostraria quatro zeros tranquilos.
    const { timezone } = await api.fetchMarketingSettings();
    if (!timezone) {
      throw new Error(
        'Sem fuso horário configurado em nina_settings para este workspace: o dashboard não pode fechar o dia.'
      );
    }
    const janela = montarJanela(periodo, timezone);
    const comparar = janela.modo !== 'tudo';

    /** Aplica o recorte na query. Em 'tudo' não aplica nada — é o modo sem
     *  recorte, não um recorte muito grande. */
    const noPeriodo = <T>(query: T, coluna: string): T => {
      let out = query as any;
      if (janela.inicio) out = out.gte(coluna, janela.inicio);
      if (janela.fim) out = out.lt(coluna, janela.fim);
      return out as T;
    };
    const contar = async (query: any): Promise<number> => {
      const { count, error } = await query;
      if (error) throw error;
      return count || 0;
    };
    /** Contagem do período anterior, de mesma duração. */
    const contarAnterior = (query: any, coluna: string): Promise<number> =>
      comparar
        ? contar(query.gte(coluna, janela.inicioAnterior!).lt(coluna, janela.inicio!))
        : Promise.resolve(0);

    const conversas = () => supabase.from('conversations').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId);
    // D21: contato apagado nao conta.
    const contatos = () => supabase.from('contacts').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).is('deleted_at', null);
    const ganhos = () => supabase.from('deals').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).not('won_at', 'is', null);
    const agendamentos = () => supabase.from('appointments').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId);

    /** A ÚNICA agregação em memória que sobrou, e por isso restrita ao modo
     *  `number`. Ver o contrato no topo. */
    const mediaResposta = async (): Promise<number | null> => {
      if (janela.modo !== 'dias') return null;
      const { data, error } = await supabase
        .from('messages')
        .select('nina_response_time')
        .eq('tenant_id', tenantId)
        .not('nina_response_time', 'is', null)
        .gt('nina_response_time', 0)
        .gte('sent_at', janela.inicio!)
        .lt('sent_at', janela.fim!);
      if (error) throw error;
      const tempos = (data?.map(m => m.nina_response_time).filter(Boolean) || []) as number[];
      return tempos.length > 0 ? tempos.reduce((a, b) => a + b, 0) / tempos.length : 0;
    };

    try {
      const [
        atendimentos, atendimentosAnt,
        novosLeads, novosLeadsAnt,
        ganhosNo, ganhosAnt,
        agendados, agendadosAnt,
        media,
      ] = await Promise.all([
        contar(noPeriodo(conversas(), 'last_message_at')),
        contarAnterior(conversas(), 'last_message_at'),
        contar(noPeriodo(contatos(), 'created_at')),
        contarAnterior(contatos(), 'created_at'),
        contar(noPeriodo(ganhos(), 'won_at')),
        contarAnterior(ganhos(), 'won_at'),
        contar(noPeriodo(agendamentos(), 'created_at')),
        contarAnterior(agendamentos(), 'created_at'),
        mediaResposta(),
      ]);

      const conversoes = ganhosNo + agendados;
      const conversoesAnt = ganhosAnt + agendadosAnt;

      const variacao = (atual: number, anterior: number) => comparar ? calculateTrend(atual, anterior) : '-';
      const subiu = (atual: number, anterior: number) => comparar ? atual >= anterior : true;

      return [
        { label: 'Atendimentos', value: atendimentos.toString(), trend: variacao(atendimentos, atendimentosAnt), trendUp: subiu(atendimentos, atendimentosAnt) },
        { label: 'Conversões', value: conversoes.toString(), trend: variacao(conversoes, conversoesAnt), trendUp: subiu(conversoes, conversoesAnt) },
        { label: 'Tempo Médio', value: media === null ? '-' : formatResponseTime(media), trend: '-', trendUp: true },
        { label: 'Novos Leads', value: novosLeads.toString(), trend: variacao(novosLeads, novosLeadsAnt), trendUp: subiu(novosLeads, novosLeadsAnt) },
      ];
    } catch (error) {
      console.error('[API] Error fetching dashboard metrics:', error);
      return emptyMetrics();
    }
  },


  /**
   * VOLUME DE ATENDIMENTO do dashboard (B5.1): uma linha por dia do período
   * (`PeriodoDashboard`, a mesma janela de `fetchDashboardMetrics`), `dia` no
   * calendário do workspace.
   *
   * `chats` É GENTE, NÃO MENSAGEM. Antes esta série contava LINHAS de
   * `messages` — somando lead, IA e humano —, então "312" num dia podia ser
   * três pessoas conversando muito. Agora é a quantidade de CONTATOS DISTINTOS
   * que a IA atendeu no dia.
   *
   * DISTINTO POR `contact_id`, NUNCA por `conversation_id`. `messages` só tem
   * `conversation_id`, daí o `conversations!inner(contact_id)`: hoje cada
   * contato tem uma conversa só, e contar conversa daria o mesmo número — até o
   * dia em que alguém tiver duas, e aí uma pessoa viraria duas sem ninguém
   * perceber.
   *
   * "ATENDIDO PELA IA" É `from_type = 'nina'` NO DIA, e o filtro vai no banco.
   * O enum `message_from` é `user | nina | human`: `nina` é a IA, `human` é o
   * vendedor assumindo a conversa. Quem escreveu e só foi respondido pela IA na
   * madrugada seguinte conta no dia da RESPOSTA — é o dia em que a IA atendeu
   * aquela pessoa.
   *
   * O DIA FECHA NO FUSO DO WORKSPACE (`nina_settings.timezone` via
   * `fetchMarketingSettings`), nunca no do navegador. Sem fuso configurado,
   * LANÇA em vez de devolver zeros, igual `fetchDashboardMetrics`.
   *
   * A CONTA É DO BANCO: RPC `atendimento_diario_ia` (20260927235300), por
   * tenant e no fuso dele, com a RLS de quem olha. Antes esta função paginava
   * toda mensagem `nina` do período no navegador — em 'tudo', a tabela inteira
   * do tenant — só para contar distintos. Aqui só se completam os dias vazios.
   */
  fetchChartData: async (periodo: PeriodoDashboard): Promise<{ dia: string; chats: number }[]> => {
    const tenantId = getActiveTenantId();
    if (!tenantId) return [];

    // Falta de fuso é erro de contrato: zero na tela é indistinguível de
    // "ninguém falou com a IA".
    const { timezone } = await api.fetchMarketingSettings();
    if (!timezone) {
      throw new Error(
        'Sem fuso horário configurado em nina_settings para este workspace: o gráfico não pode fechar o dia.'
      );
    }

    // A mesma janela de `fetchDashboardMetrics`, em DIAS do fuso: `fim` é a
    // meia-noite seguinte (exclusiva), então o último dia é o anterior a ela.
    // Em 'tudo' não há corte dos dois lados.
    const { inicio, fim } = montarJanela(periodo, timezone);
    const deDia = inicio ? diaNoFuso(timezone, new Date(inicio)) : null;
    const ateDia = fim ? somaDias(diaNoFuso(timezone, new Date(fim)), -1) : null;

    const { data, error } = await supabase.rpc('atendimento_diario_ia', {
      p_tenant_id: tenantId,
      p_from: deDia ?? undefined,
      p_to: ateDia ?? undefined,
    });
    if (error) { console.error('[API] Error fetching daily volume:', error); throw error; }
    const pessoasPorDia = new Map(
      ((data ?? []) as unknown as { dia: string; chats: number }[]).map(d => [d.dia, d.chats]),
    );

    // Todo dia da janela aparece, com zero se ninguém foi atendido: buraco na
    // série mentiria sobre o ritmo. Em 'tudo' a série começa no primeiro dia
    // com atendimento.
    const primeiro = deDia ?? [...pessoasPorDia.keys()].sort()[0];
    if (!primeiro) return [];
    const ultimo = ateDia ?? diaNoFuso(timezone);
    const serie: { dia: string; chats: number }[] = [];
    for (let dia = primeiro; dia <= ultimo; dia = somaDias(dia, 1)) {
      serie.push({ dia, chats: pessoasPorDia.get(dia) ?? 0 });
    }
    return serie;
  },

  /**
   * Contatos do tenant, cada um com a FASE do seu negócio mais recente.
   *
   * DUAS LEITURAS NO TOTAL, nunca uma por contato, as duas COMPLETAS
   * (`paginarTudo`): o filtro de etapa da tela roda sobre esta lista, então um
   * corte aqui esconde contato sem aviso. A segunda traz os deals do TENANT
   * inteiro (não `in(contact_id, [...])`, que cresceria a URL do PostgREST com
   * um id por contato) já ordenados por `created_at` desc, e o primeiro que
   * aparece de cada contato é o mais recente — daí o `if (!porContato.has(...))`. O nome da fase vem de
   * `pipeline_stages` por select aninhado, então é o nome que ESTE tenant deu à
   * fase, não uma lista fixa no front.
   *
   * FALHA POR QUERY, não em bloco: se a leitura de deals falhar, os contatos
   * ainda aparecem — sem fase, que é o mesmo estado de quem não tem negócio.
   * Perder a lista inteira porque a fase não veio seria trocar um dado por
   * nenhum.
   */
  /** Busca de contatos no banco (`search_contacts`, INVOKER: a RLS de quem
   *  chama): nome e apelido sem acento e sem caixa, e-mail, telefone só dígitos.
   *  Devolve os ids que casam (até `limite`, 1..200). Consulta vazia: nada. */
  searchContactIds: async (consulta: string, limite = 200): Promise<string[]> => {
    const tenantId = requireActiveTenantId();
    const q = consulta.trim();
    if (!q) return [];
    // `search_contacts` ainda não está nos tipos gerados (20261111150000).
    const { data, error } = await (supabase.rpc as unknown as (f: string, a: Record<string, unknown>) => Promise<{ data: { id: string }[] | null; error: unknown }>)(
      'search_contacts', { p_tenant_id: tenantId, p_query: q, p_limit: limite });
    if (error) throw error;
    return (data ?? []).map((r) => r.id);
  },

  /** Abas dos Contatos (`contatos_resumo`): Todos, Sem etapa e cada etapa, com a busca (ids) e o período. */
  fetchContatosResumo: async (f: FiltrosDosContatos): Promise<ResumoDosContatos> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await rpcSemTipo('contatos_resumo', { p_tenant_id: tenantId, p_ids: f.ids, p_from: f.from, p_to: f.to, ...argAnuncio(f.anuncio) });
    if (error) throw error;
    const r: Record<string, any> = (Array.isArray(data) ? data[0] : data) ?? {};
    const etapas: Record<string, number> = {};
    for (const e of (Array.isArray(r.etapas) ? r.etapas : [])) etapas[e.stage_id] = Number(e.contatos ?? 0);
    return { total: Number(r.total ?? 0), semEtapa: Number(r.sem_etapa ?? 0), etapas };
  },

  /** Uma página dos Contatos (`contatos_lista`): a aba (etapa, sem etapa ou todas), a ordem e 50 por página. */
  fetchContatosPagina: async (f: FiltrosDosContatos & { stageId: string | null; semEtapa: boolean; ordem: OrdemDosContatos; pagina: number }): Promise<Contact[]> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await rpcSemTipo('contatos_lista', {
      p_tenant_id: tenantId, p_ids: f.ids, p_stage_id: f.stageId, p_sem_etapa: f.semEtapa, p_from: f.from, p_to: f.to,
      p_ordem: f.ordem, p_limit: CONTATOS_POR_PAGINA, p_offset: Math.max(0, f.pagina) * CONTATOS_POR_PAGINA,
      ...argAnuncio(f.anuncio),
    });
    if (error) throw error;
    return ((data ?? []) as Record<string, any>[]).map((c) => ({
      id: c.id,
      name: c.name || c.call_name || c.phone_number,
      phone: c.phone_number,
      email: c.email || '',
      stageId: c.stage_id ?? null,
      stageName: c.stage_name ?? null,
      lastContact: c.last_activity ?? null,
      createdAt: c.created_at,
    }));
  },

  fetchContacts: async (): Promise<Contact[]> => {
    const tenantId = getActiveTenantId();
    if (!tenantId) return [];
    let data;
    try {
      data = await paginarTudo((de, ate) => supabase
        .from('contacts')
        // Só o que o `map` abaixo lê (retorno mínimo, espec §3).
        .select('id, name, call_name, phone_number, email, last_activity, created_at')
        .eq('tenant_id', tenantId)
        .is('deleted_at', null) // D21: apagado some da lista (a conversa fica)
        .order('last_activity', { ascending: false })
        .order('id', { ascending: true })
        .range(de, ate));
    } catch (error) {
      console.error('[API] Error fetching contacts:', error);
      return [];
    }
    if (data.length === 0) return [];

    const porContato = new Map<string, { stageId: string | null; stageName: string | null }>();
    let dealRows;
    try {
      dealRows = await paginarTudo((de, ate) => supabase
        .from('deals')
        .select('contact_id, created_at, stage_id, stage:pipeline_stages(id, title)')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(de, ate));
    } catch (dealError) {
      console.error('[API] Error fetching deals for contacts:', dealError);
    }
    if (dealRows) {
      for (const row of dealRows) {
        const contactId = (row as any).contact_id as string | null;
        if (!contactId || porContato.has(contactId)) continue;
        const stage = (row as any).stage as { id: string; title: string } | null;
        porContato.set(contactId, {
          stageId: (row as any).stage_id ?? stage?.id ?? null,
          stageName: stage?.title ?? null,
        });
      }
    }

    return data.map(c => ({
      id: c.id,
      name: c.name || c.call_name || c.phone_number,
      phone: c.phone_number,
      email: c.email || '',
      stageId: porContato.get(c.id)?.stageId ?? null,
      stageName: porContato.get(c.id)?.stageName ?? null,
      // ISO CRU, não formatado: era `new Date(...).toLocaleDateString('pt-BR')`
      // aqui, e a tela formatava DE NOVO em cima da string pt-BR — daí o
      // "Invalid Date" em todas as linhas. Nulo continua nulo: `new Date(null)`
      // é 01/01/1970, e uma data de 1970 na tela é pior que um traço.
      lastContact: c.last_activity ?? null,
      // ISO CRU também, pelo mesmo motivo do `lastContact` acima. `created_at` é
      // NOT NULL no banco, então aqui não há ramo nulo — quem filtra por data
      // (hoje/7/30/90) compara ISO com ISO, sem passar por pt-BR no meio.
      createdAt: c.created_at,
    }));
  },

  fetchTeam: async (): Promise<TeamMember[]> => {
    const tenantId = getActiveTenantId();
    if (!tenantId) return [];
    const { data, error } = await supabase
      .from('team_members')
      .select(`id, name, email, user_id, role, status, avatar, last_active, team_id, function_id, weight, team:teams(id, name, description, color, is_active, created_at, updated_at), function:team_functions(id, name, description, is_active, created_at, updated_at)`)
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false });

    if (error) {
      console.error('[API] Error fetching team members:', error);
      return [];
    }
    if (!data || data.length === 0) return [];

    return data.map(m => ({
      id: m.id,
      name: m.name,
      email: m.email,
      userId: m.user_id ?? null,
      role: m.role as 'admin' | 'manager' | 'agent',
      status: m.status as 'active' | 'invited' | 'disabled',
      avatar: m.avatar || `https://ui-avatars.com/api/?name=${m.name.replace(' ', '+')}&background=random`,
      lastActive: m.last_active || undefined,
      team_id: m.team_id,
      function_id: m.function_id,
      weight: m.weight ?? undefined,
      team: m.team as any,
      function: m.function as any,
    }));
  },

  createTeamMember: async (member: {
    name: string;
    email: string;
    role: 'admin' | 'manager' | 'agent';
    team_id?: string;
    function_id?: string;
    weight?: number;
  }): Promise<TeamMember> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('team_members')
      .insert({
        name: member.name,
        email: member.email,
        role: member.role,
        team_id: member.team_id,
        function_id: member.function_id,
        weight: member.weight || 1,
        status: 'invited',
        user_id: null,
        tenant_id: tenantId,
      })
      .select('id, name, email, role, status, avatar, team_id, function_id, weight')
      .single();

    if (error) {
      console.error('[API] Error creating team member:', error);
      throw error;
    }

    return {
      id: data.id,
      name: data.name,
      email: data.email,
      role: data.role as 'admin' | 'manager' | 'agent',
      status: data.status as 'active' | 'invited' | 'disabled',
      avatar: data.avatar || `https://ui-avatars.com/api/?name=${data.name.replace(' ', '+')}&background=random`,
      team_id: data.team_id,
      function_id: data.function_id,
      weight: data.weight ?? undefined,
    };
  },

  updateTeamMember: async (id: string, updates: Partial<{
    name: string;
    email: string;
    role: 'admin' | 'manager' | 'agent';
    status: 'active' | 'invited' | 'disabled';
    team_id: string | null;
    function_id: string | null;
    weight: number;
  }>): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('team_members')
      .update(updates)
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'o membro da equipe', '[API] Error updating team member:');
  },

  deleteTeamMember: async (id: string): Promise<void> => {
    const tenantId = requireActiveTenantId();
    // Mesma exposição das duas de `pipeline_stages`: `team_members` tem tranca
    // por papel no banco ("Owners admins manage tenant team_members",
    // 20260715032122:274-276), então `agent` e `viewer` batem no RLS de verdade
    // — sem `.select()`, eles viam o membro sair da tela e voltar no refetch.
    const { data, error } = await supabase
      .from('team_members')
      .delete()
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'o membro da equipe', '[API] Error deleting team member:');
  },

  fetchTeams: async () => {
    const tenantId = getActiveTenantId();
    if (!tenantId) return [];
    const { data, error } = await supabase
      .from('teams')
      .select('id, name, description, color, is_active, created_at, updated_at')
      .eq('tenant_id', tenantId)
      .eq('is_active', true)
      .order('name', { ascending: true });
    if (error) { console.error('[API] Error fetching teams:', error); throw error; }
    return data || [];
  },

  createTeam: async (team: { name: string; description?: string; color?: string }) => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('teams')
      .insert({
        name: team.name,
        description: team.description,
        color: team.color || '#3b82f6',
        user_id: null,
        tenant_id: tenantId,
      })
      .select('id')
      .single();
    if (error) { console.error('[API] Error creating team:', error); throw error; }
    return data;
  },

  updateTeam: async (id: string, updates: Partial<{ name: string; description: string; color: string }>) => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('teams')
      .update(updates)
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'a equipe', '[API] Error updating team:');
  },

  deleteTeam: async (id: string) => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('teams')
      .update({ is_active: false })
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'a equipe', '[API] Error deleting team:');
  },

  fetchTeamFunctions: async () => {
    const tenantId = getActiveTenantId();
    if (!tenantId) return [];
    const { data, error } = await supabase
      .from('team_functions')
      .select('id, name, description, is_active, created_at, updated_at')
      .eq('tenant_id', tenantId)
      .eq('is_active', true)
      .order('name', { ascending: true });
    if (error) { console.error('[API] Error fetching team functions:', error); throw error; }
    return data || [];
  },

  createTeamFunction: async (func: { name: string; description?: string }) => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('team_functions')
      .insert({
        name: func.name,
        description: func.description,
        user_id: null,
        tenant_id: tenantId,
      })
      .select('id')
      .single();
    if (error) { console.error('[API] Error creating team function:', error); throw error; }
    return data;
  },

  updateTeamFunction: async (id: string, updates: Partial<{ name: string; description: string }>) => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('team_functions')
      .update(updates)
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'a função', '[API] Error updating team function:');
  },

  deleteTeamFunction: async (id: string) => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('team_functions')
      .update({ is_active: false })
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'a função', '[API] Error deleting team function:');
  },

  /* ============================================================
     META MENSAL DO WORKSPACE — `tenant_goals`
     ============================================================
     UMA meta por workspace, em reais, do time inteiro — não por vendedor.
     Tabela própria e não coluna em `nina_settings` porque o vendedor precisa
     LER a meta, e RLS é por linha: abrir `nina_settings` para membro abriria
     as credenciais da mesma linha. Ver o cabeçalho de
     `20260910120000_meta_mensal_por_tenant.sql`.

     A TRANCA É A POLICY, NÃO ESTE ARQUIVO. Nenhuma das duas funções abaixo
     checa papel: `Members read tenant goal` deixa qualquer membro ler, e
     `Owners admins {insert,update,delete} tenant goal` deixam só owner/admin
     gravar. Checar papel aqui daria uma segunda fonte da mesma regra, que
     diverge da primeira no dia em que alguém mudar uma e esquecer a outra.

     SEM HISTÓRICO: gravar substitui. O valor anterior não fica em lugar
     nenhum — ver o COMMENT de `tenant_goals.monthly_target`.

     ------------------------------------------------------------------
     CONTRATO PRO FRONT
     1. `fetchTenantGoal()` devolve `number | null`. `null` é "nunca definida",
        `0` é "definida como zero" — não colapse os dois no mesmo estado vazio.
     2. `saveTenantGoal(valor)` cria ou substitui, e devolve o valor gravado.
        Renderize o retorno, não o que você mandou: se o banco recusar, não
        chega retorno nenhum, chega exceção.
     3. `canManageSettings` (useTenant.tsx:160) ESCONDE o campo de quem não é
        owner/admin — é cosmético. Quem recusa é a policy, e a recusa tem DUAS
        formas, as duas medidas em 10/09/2026 com um `agent`:
          - por `saveTenantGoal` (upsert), o `ON CONFLICT DO UPDATE` que bate
            na policy levanta EXCEÇÃO — Postgres 42501, `new row violates
            row-level security policy`. Mensagem técnica em inglês: troque por
            texto seu antes de mostrar;
          - um `UPDATE` direto na tabela, sem passar por aqui, é recusado EM
            SILÊNCIO: 0 linhas e `error: null`. É para esse caso que o
            gravador pede a linha de volta com `.single()` + `assertWrote`.
        Nos dois, a regra é a mesma: não trate "salvou" como certo sem o
        retorno.
     4. Todo membro LÊ, inclusive `agent` e `viewer`: a meta é do time. Não
        esconda o valor de quem não pode editar — esconda só o editor.
     5. É UMA meta por workspace, sem competência de mês. "Meta de setembro"
        não existe: existe "a meta", e trocá-la apaga a anterior sem rastro.
     ------------------------------------------------------------------ */

  /** Meta mensal do workspace. `null` = ainda não definida, que é diferente
   *  de `0` (meta definida como zero). A tela precisa distinguir os dois:
   *  um pede "defina a meta", o outro é uma meta. */
  fetchTenantGoal: async (): Promise<number | null> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('tenant_goals')
      .select('monthly_target')
      .eq('tenant_id', tenantId)
      .maybeSingle();
    if (error) { console.error('[API] Error fetching tenant goal:', error); throw error; }
    return data?.monthly_target ?? null;
  },

  /**
   * Grava a meta. Cria a linha na primeira vez, substitui depois.
   *
   * `upsert` e não `update`: o primeiro save de um workspace não tem linha
   * para atualizar, e um `update` ali casaria zero linhas — indistinguível,
   * do lado de cá, de "a RLS recusou".
   *
   * `assertWrote` é o que separa os dois casos que sobram: sem ele, um agent
   * tentando gravar receberia sucesso silencioso. MEDIDO em 10/09/2026: o
   * `UPDATE` de um agent nesta tabela afeta **0 linhas e não levanta erro**.
   * É a razão de este caminho pedir a linha de volta com `.single()`.
   */
  saveTenantGoal: async (valor: number): Promise<number> => {
    const tenantId = requireActiveTenantId();
    if (!Number.isFinite(valor) || valor < 0) {
      // O CHECK `monthly_target >= 0` no banco é a regra; esta guarda existe
      // só para o `NaN`, que viraria `null` no JSON e chegaria lá como
      // violação de NOT NULL — erro verdadeiro, mensagem inútil.
      throw new Error(`Meta inválida: ${valor}. Esperado número >= 0.`);
    }
    const updatedBy = await getCurrentUserId();
    const { data, error } = await supabase
      .from('tenant_goals')
      .upsert(
        { tenant_id: tenantId, monthly_target: valor, updated_by: updatedBy },
        { onConflict: 'tenant_id' },
      )
      .select('monthly_target')
      .single();
    return assertWrote(data, error, 'a meta mensal', '[API] Error saving tenant goal:').monthly_target;
  },

  fetchAppointments: async (): Promise<Appointment[]> => {
    const tenantId = getActiveTenantId();
    if (!tenantId) return [];
    const { data, error } = await supabase
      .from('appointments')
      .select(`id, title, date, time, duration, type, description, attendees, contact_id, metadata, contact:contacts(id, name, phone_number)`)
      .eq('tenant_id', tenantId)
      .order('date', { ascending: true })
      .order('time', { ascending: true });

    if (error) { console.error('[API] Error fetching appointments:', error); return []; }
    if (!data || data.length === 0) return [];

    return data.map(a => ({
      id: a.id,
      title: a.title,
      date: a.date,
      time: a.time,
      duration: a.duration,
      type: a.type as 'demo' | 'meeting' | 'support' | 'followup',
      description: a.description ?? undefined,
      attendees: a.attendees || [],
      contact_id: a.contact_id ?? undefined,
      contact: a.contact ? { id: a.contact.id, name: a.contact.name, phone_number: a.contact.phone_number } : undefined,
      metadata: a.metadata as Appointment['metadata'],
    }));
  },

  createAppointment: async (appointment: {
    title: string;
    description?: string;
    date: string;
    time: string;
    duration?: number;
    type: 'demo' | 'meeting' | 'support' | 'followup';
    attendees?: string[];
    contact_id?: string;
    meeting_url?: string;
  }): Promise<Appointment> => {
    const tenantId = requireActiveTenantId();
    const userId = await getCurrentUserId();
    const { data, error } = await supabase
      .from('appointments')
      .insert({
        title: appointment.title,
        description: appointment.description,
        date: appointment.date,
        time: appointment.time,
        duration: appointment.duration || 60,
        type: appointment.type,
        attendees: appointment.attendees || [],
        contact_id: appointment.contact_id,
        meeting_url: appointment.meeting_url,
        status: 'scheduled',
        user_id: userId,
        tenant_id: tenantId,
      })
      .select('id, title, date, time, duration, type, description, attendees')
      .single();

    if (error) { console.error('[API] Error creating appointment:', error); throw error; }

    return {
      id: data.id,
      title: data.title,
      date: data.date,
      time: data.time,
      duration: data.duration,
      type: data.type as 'demo' | 'meeting' | 'support' | 'followup',
      description: data.description ?? undefined,
      attendees: data.attendees || [],
    };
  },

  updateAppointment: async (id: string, updates: Partial<{
    title: string; description: string; date: string; time: string; duration: number;
    type: 'demo' | 'meeting' | 'support' | 'followup'; attendees: string[]; meeting_url: string; status: string; contact_id: string;
  }>): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('appointments')
      .update(updates)
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'o agendamento', '[API] Error updating appointment:');
  },

  deleteAppointment: async (id: string): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('appointments')
      .delete()
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'o agendamento', '[API] Error deleting appointment:');
  },

  /**
   * A query mais quente do CRM. Três idas ao banco, em SÉRIE: `deals`, depois
   * `conversations`, depois `deal_activities`. O custo em tela é a SOMA das
   * três, não a maior.
   *
   * PARALELIZÁVEL, E DE PROPÓSITO NÃO PARALELIZADO. As duas últimas dependem
   * só do resultado de `deals` — `conversations` precisa dos `contact_id` e
   * `deal_activities` precisa dos `id` —, e **nenhuma das duas depende da
   * outra**. Um `Promise.all` faria o custo virar o maior dos dois em vez da
   * soma. Não foi feito porque é o carregamento mais usado do produto e
   * mudança de concorrência aqui erra em cima de todo mundo ao mesmo tempo.
   * Está como linha de "fora do escopo" no plano.
   *
   * TETO DE URL — o sintoma é 414, não lentidão. As duas queries de apoio
   * usam `.in(...)` com um UUID por linha na query string: `contact_id` numa,
   * `deal_id` na outra. Com algumas centenas de deals isso passa de 7KB e
   * alguns proxies cortam em 8KB, e aí a requisição FALHA em vez de demorar.
   * Por isso o `.in()` vai em LOTES de 200 ids (~7,4KB), em série, e cada lote
   * é paginado também: 200 deals podem ter mais de 1000 atividades abertas.
   *
   * TODOS OS DEALS: `deals` vem por `paginarTudo`. Sem ele o PostgREST corta
   * em 1000 calado e o quadro mostra um número plausível e errado.
   */
  /** Negócios do quadro pela tabela, com as leituras de apoio. Com `dealId`, só
   *  aquele (link direto /pipeline?deal=, que pode estar fora das páginas
   *  carregadas). O quadro em si lê paginado: `fetchPipelinePaginas`. */
  fetchPipeline: async (opcoes: { dealId?: string } = {}): Promise<Deal[]> => {
    // `string` de propósito: o caminho JSON no select estoura o parser de tipos
    // do supabase-js (TS2589); o retorno já era tratado como `any` abaixo.
    const COLUNAS_DO_QUADRO: string = `id, title, company, value, stage, stage_id, owner_id, tags, due_date, priority, contact_id, won_at, lost_at, lost_reason, lost_reason_id, created_at, stage_entered_at, contact:contacts(name, call_name, phone_number, email, qualification_score:client_memory->lead_profile->qualification_score, source), owner:team_members(name, avatar)`;
    const tenantId = getActiveTenantId();
    if (!tenantId) return [];
    let data;
    try {
      data = await paginarTudo((de, ate) => supabase
        .from('deals')
        // `source` entrou aqui em 10/09/2026: é a origem do lead, que o card do
        // Pipeline precisa para mostrar o canal. Coluna nomeada, nunca `*` — o
        // select desta função é o mais quente do CRM e `contacts` tem
        // `client_memory` e campos de qualificação que não têm o que fazer no card.
        // Lentidão no celular (causa 1): `client_memory` inteiro saiu do card —
        // o quadro só usa a nota de qualificação (painel do negócio), lida pelo
        // caminho JSON. Com 2.200 negócios a memória pesava mais que o resto.
        .select(COLUNAS_DO_QUADRO)
        .eq('tenant_id', tenantId)
        .match(opcoes.dealId ? { id: opcoes.dealId } : {})
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(de, ate));
    } catch (error) { console.error('[API] Error fetching pipeline:', error); return []; }

    // Mesmo formato da `pipeline_lista` (plano), para um montador só.
    const linhas = (data as any[]).map((d) => ({
      ...d,
      contact_name: d.contact?.name ?? null, contact_call_name: d.contact?.call_name ?? null,
      contact_phone_number: d.contact?.phone_number ?? null, contact_email: d.contact?.email ?? null,
      contact_source: d.contact?.source ?? null, qualification_score: d.contact?.qualification_score ?? null,
      owner_name: d.owner?.name ?? null, owner_avatar: d.owner?.avatar ?? null,
    }));
    return montarDealsDoQuadro(tenantId, linhas);
  },

  /**
   * Responsável e IA das conversas DOS CONTATOS PEDIDOS, para o selo do card
   * do Pipeline (§8 143: só os da página aberta, não o tenant inteiro). Lotes
   * de 200 ids, juntos; `paginarTudo` em cada lote (um contato pode ter mais de
   * uma conversa). Lança em erro: quem chama decide o que mostrar.
   */
  fetchConversationOwners: async (contactIds: string[]): Promise<{ contact_id: string; assigned_user_id: string | null; status: string }[]> => {
    const tenantId = getActiveTenantId();
    if (!tenantId || contactIds.length === 0) return [];
    const lotes = Array.from({ length: Math.ceil(contactIds.length / 200) }, (_, i) => contactIds.slice(i * 200, (i + 1) * 200));
    const partes = await Promise.all(lotes.map((lote) => paginarTudo<{ contact_id: string; assigned_user_id: string | null; status: string }>((de, ate) => supabase
      .from('conversations')
      .select('contact_id, assigned_user_id, status')
      .eq('tenant_id', tenantId)
      .in('contact_id', lote)
      .order('id', { ascending: true })
      .range(de, ate))));
    return partes.flat();
  },

  /** Totais do quadro com os filtros da tela (`pipeline_resumo`): por etapa e o resumo do topo. */
  fetchPipelineResumo: async (f: FiltrosDoQuadro): Promise<ResumoDoQuadro> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await rpcSemTipo('pipeline_resumo', argsDoQuadro(tenantId, f));
    if (error) throw error;
    const r: Record<string, any> = (Array.isArray(data) ? data[0] : data) ?? {};
    const etapas: ResumoDoQuadro['etapas'] = {};
    for (const e of (Array.isArray(r.etapas) ? r.etapas : [])) etapas[e.stage_id] = { negocios: Number(e.negocios ?? 0), valor: Number(e.valor ?? 0) };
    return {
      etapas, total: Number(r.total ?? 0), emAberto: Number(r.em_aberto ?? 0), valorEmAberto: Number(r.valor_em_aberto ?? 0),
      ganhoValor: Number(r.ganho_valor ?? 0), conversao: Number(r.conversao ?? 0), semResponsavel: Number(r.sem_responsavel ?? 0),
    };
  },

  /** Páginas do quadro (`pipeline_lista`), uma por pedido (etapa, início, quantos),
   *  todas juntas; as leituras de apoio saem uma vez para todos os ids. */
  fetchPipelinePaginas: async (f: FiltrosDoQuadro, pedidos: { stageId: string; offset: number; limit: number }[]): Promise<Deal[]> => {
    const tenantId = requireActiveTenantId();
    const paginas = await Promise.all(pedidos.map(async (pd) => {
      const { data, error } = await rpcSemTipo('pipeline_lista', {
        ...argsDoQuadro(tenantId, f), p_stage_id: pd.stageId, p_limit: Math.min(200, Math.max(1, pd.limit)), p_offset: Math.max(0, pd.offset),
      });
      if (error) throw error;
      return (data ?? []) as LinhaDoQuadro[];
    }));
    return montarDealsDoQuadro(tenantId, paginas.flat());
  },

  fetchPipelineStages: async (): Promise<KanbanColumn[]> => {
    const tenantId = getActiveTenantId();
    if (!tenantId) return [];
    const { data, error } = await supabase
      .from('pipeline_stages')
      .select('id, title, color, position, is_system, is_active, is_ai_managed, ai_trigger_criteria, kind')
      .eq('is_active', true)
      .eq('tenant_id', tenantId)
      .order('position', { ascending: true });

    if (error) { console.error('Error fetching pipeline stages:', error); throw error; }

    return data.map(stage => ({
      id: stage.id,
      title: stage.title,
      color: stage.color,
      position: stage.position,
      // `?? false`: as duas colunas são NULLABLE no banco e KanbanColumn as
      // declara boolean. Só apareceu quando o retorno deixou de ser `any[]`.
      isSystem: stage.is_system ?? false,
      isActive: stage.is_active ?? false,
      isAiManaged: stage.is_ai_managed || false,
      aiTriggerCriteria: stage.ai_trigger_criteria,
      kind: stage.kind,
    }));
  },

  /** #4 (PORT-A2, e51 rodada 3): abertura do Pipeline numa chamada só (`pipeline_inicial`,
   *  mesma RPC de `fetchPipelineStages`+`fetchPipelineResumo`+`fetchPipelinePaginas` juntas,
   *  1ª página de cada etapa). Mesmo formato dessas três (os cards passam por
   *  `montarDealsDoQuadro`). Nunca lança: `{ ok: false, codigo }` e quem chama cai no caminho
   *  antigo (as três chamadas separadas). Log só com o código. */
  fetchPipelineInicial: async (f: FiltrosDoQuadro): Promise<
    { ok: true; etapas: KanbanColumn[]; resumo: ResumoDoQuadro; deals: Deal[] } | { ok: false; codigo: string }
  > => {
    try {
      const tenantId = requireActiveTenantId();
      const { data, error } = await rpcSemTipo('pipeline_inicial', { ...argsDoQuadro(tenantId, f), p_limit: CARDS_POR_PAGINA });
      if (error) {
        const codigo = String((error as { code?: unknown })?.code ?? 'erro');
        console.error('[API] pipeline_inicial falhou:', { codigo });
        return { ok: false, codigo };
      }
      if (!data || typeof data !== 'object' || !Array.isArray((data as any).etapas) || !(data as any).listas || typeof (data as any).listas !== 'object') {
        console.error('[API] pipeline_inicial falhou:', { codigo: 'formato' });
        return { ok: false, codigo: 'formato' };
      }
      const etapas: KanbanColumn[] = ((data as any).etapas as Record<string, any>[]).map((stage) => ({
        id: stage.id,
        title: stage.title,
        color: stage.color,
        position: stage.position,
        isSystem: stage.is_system ?? false,
        isActive: stage.is_active ?? false,
        isAiManaged: stage.is_ai_managed || false,
        aiTriggerCriteria: stage.ai_trigger_criteria,
        kind: stage.kind,
      }));
      const r: Record<string, any> = (data as any).resumo ?? {};
      const porEtapa: ResumoDoQuadro['etapas'] = {};
      for (const e of (Array.isArray(r.etapas) ? r.etapas : [])) porEtapa[e.stage_id] = { negocios: Number(e.negocios ?? 0), valor: Number(e.valor ?? 0) };
      const resumo: ResumoDoQuadro = {
        etapas: porEtapa, total: Number(r.total ?? 0), emAberto: Number(r.em_aberto ?? 0), valorEmAberto: Number(r.valor_em_aberto ?? 0),
        ganhoValor: Number(r.ganho_valor ?? 0), conversao: Number(r.conversao ?? 0), semResponsavel: Number(r.sem_responsavel ?? 0),
      };
      const listas = (data as any).listas as Record<string, unknown>;
      const linhas = etapas.flatMap((e) => (Array.isArray(listas[e.id]) ? (listas[e.id] as LinhaDoQuadro[]) : []));
      const deals = await montarDealsDoQuadro(tenantId, linhas);
      return { ok: true, etapas, resumo, deals };
    } catch {
      console.error('[API] pipeline_inicial falhou:', { codigo: 'excecao' });
      return { ok: false, codigo: 'excecao' };
    }
  },

  /** #5 (PORT-A2, e60): de qual anúncio veio o lead, pela RPC `anuncios_dos_negocios`
   *  (20261118230000) — para os negócios dados (até 100 por chamada; a RPC recusa 101 com
   *  22023), da empresa ativa, só os que têm anúncio: plataforma, nome (o da sincronização
   *  mais recente) e campanha. Nunca lança; log só com o código. */
  fetchAnunciosDosNegocios: async (dealIds: string[]): Promise<
    { ok: true; anuncios: Record<string, AnuncioDoNegocio> } | { ok: false; codigo: string }
  > => {
    try {
      if (dealIds.length === 0) return { ok: true, anuncios: {} };
      if (dealIds.length > 100) return { ok: false, codigo: 'ids_demais' };
      const tenantId = getActiveTenantId();
      if (!tenantId) return { ok: false, codigo: 'sem_empresa' };
      const { data, error } = await rpcSemTipo('anuncios_dos_negocios', { p_tenant_id: tenantId, p_deal_ids: dealIds });
      if (error) {
        console.error('[API] anuncios_falhou', (error as { code?: string }).code ?? 'sem_codigo');
        return { ok: false, codigo: 'anuncios_falhou' };
      }
      const anuncios: Record<string, AnuncioDoNegocio> = {};
      for (const l of (Array.isArray(data) ? data : []) as { deal_id: string; ad_platform: string | null; nome_anuncio: string | null; nome_campanha: string | null }[]) {
        anuncios[l.deal_id] = {
          plataforma: l.ad_platform,
          campanha: l.nome_campanha?.trim() || null,
          nome: l.nome_anuncio?.trim() || null,
        };
      }
      return { ok: true, anuncios };
    } catch {
      console.error('[API] anuncios_falhou', 'excecao');
      return { ok: false, codigo: 'anuncios_falhou' };
    }
  },

  /** Criar e apagar etapa é só da plataforma: as policies de INSERT e DELETE de
   *  `pipeline_stages` são `is_platform_admin()` (20260923040000:618-630). A
   *  tela pergunta ao banco para não oferecer ação que ele sempre recusa. */
  isPlatformAdmin: async (): Promise<boolean> => {
    const { data, error } = await supabase.rpc('is_platform_admin');
    if (error) { console.error('[API] is_platform_admin:', error); return false; }
    return data === true;
  },

  // W05 · arquivar / restaurar empresa (só a equipe Wolf; a tranca é o
  // `is_platform_admin()` dentro das RPCs). Arquivar vai pela Edge `archive-tenant`
  // (a RPC com o JWT de quem chama + logout do WhatsApp); restaurar segue pela RPC,
  // com erro lançado para a tela usar `mensagemDaRpc`.
  /** Números do "Arquivar empresa": saúde da plataforma (D22) + donos da empresa. */
  fetchArchivePreview: async (tenantId: string) => {
    const [saude, membros] = await Promise.all([
      supabase.rpc('platform_tenant_health', { p_tenant_id: tenantId }),
      supabase.rpc('list_tenant_members', { p_tenant_id: tenantId }),
    ]);
    if (saude.error) throw saude.error;
    const s = (saude.data ?? {}) as {
      // `conversas` é um objeto por status ({ nina: 3, human: 1, ... }): a tela mostra o total.
      contagens?: { contatos_ativos?: number; conversas?: Record<string, number>; deals_abertos?: number; membros?: number };
      canal?: { provider?: string | null; connection_status?: string | null };
    };
    return {
      contatos: s.contagens?.contatos_ativos ?? 0,
      conversas: Object.values(s.contagens?.conversas ?? {}).reduce((total, n) => total + (Number(n) || 0), 0),
      negociosAbertos: s.contagens?.deals_abertos ?? 0,
      membros: s.contagens?.membros ?? 0,
      whatsappProvider: s.canal?.provider ?? null,
      whatsappStatus: s.canal?.connection_status ?? null,
      donos: (membros.data ?? []).filter((m) => m.role === 'owner').map((m) => m.full_name || m.email || 'Sem nome'),
    };
  },

  /** Pela Edge `archive-tenant`. Erro (!2xx) = nada arquivado: lança `ErroAoArquivar`
   *  com a frase da tela. 200 = arquivada; falha no logout do WhatsApp vem em `whatsapp.aviso`. */
  archiveTenant: async (tenantId: string, nomeDigitado: string) => {
    const { data, error } = await supabase.functions.invoke<unknown>('archive-tenant', {
      body: { tenant_id: tenantId, confirm_name: nomeDigitado },
    });
    if (error) {
      const { codigo } = await lerErroDaEdge(error);
      console.error('[API] archive-tenant falhou:', { codigo });
      throw erroDoArquivar(codigo);
    }
    const r = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const w = (r.whatsapp && typeof r.whatsapp === 'object' ? r.whatsapp : null) as Record<string, unknown> | null;
    return {
      purge_after: typeof r.purge_after === 'string' ? r.purge_after : null,
      whatsapp: w
        ? {
            provider: typeof w.provider === 'string' ? w.provider : null,
            desconectado: w.desconectado === true,
            ...(typeof w.aviso === 'string' ? { aviso: w.aviso } : {}),
          } as DesconexaoDoWhatsapp
        : null,
    };
  },

  restoreTenant: async (tenantId: string) => {
    const { data, error } = await supabase.rpc('restore_tenant', { p_tenant_id: tenantId });
    if (error) throw error;
    return data as { tenant_id: string; restaurada_em: string; ia: 'desligada' };
  },

  listArchivedTenants: async () => {
    const { data, error } = await supabase.rpc('list_archived_tenants');
    if (error) throw error;
    return (data ?? []).map((t) => ({
      id: t.tenant_id,
      nome: t.name,
      arquivadaEm: t.deleted_at,
      arquivadaPor: t.deleted_by_name,
      excluirApos: t.purge_after,
      prontaParaExcluir: t.pronta_para_excluir,
      dono: t.dono,
    }));
  },

  createPipelineStage: async (stage: { title: string; color: string; isAiManaged?: boolean; aiTriggerCriteria?: string }): Promise<any> => {
    const tenantId = requireActiveTenantId();
    const userId = await getCurrentUserId();

    const { data: stages } = await supabase
      .from('pipeline_stages')
      .select('position')
      .eq('is_active', true)
      .eq('tenant_id', tenantId)
      .order('position', { ascending: false })
      .limit(1);

    const nextPosition = stages && stages.length > 0 ? stages[0].position + 1 : 0;

    const { data, error } = await supabase
      .from('pipeline_stages')
      .insert({
        title: stage.title,
        color: stage.color,
        position: nextPosition,
        is_system: false,
        is_active: true,
        is_ai_managed: stage.isAiManaged || false,
        ai_trigger_criteria: stage.aiTriggerCriteria || null,
        user_id: userId,
        tenant_id: tenantId,
      })
      .select('id, title, color, position, is_system, is_active, is_ai_managed, ai_trigger_criteria')
      .single();

    if (error) { console.error('Error creating pipeline stage:', error); throw error; }
    clearStagesCache();

    return {
      id: data.id,
      title: data.title,
      color: data.color,
      position: data.position,
      isSystem: data.is_system,
      isActive: data.is_active,
      isAiManaged: data.is_ai_managed || false,
      aiTriggerCriteria: data.ai_trigger_criteria,
    };
  },

  /* `updates` era `any`: nada checava o que entrava, e uma chave com grafia
     errada (`isAIManaged`, `aiCriteria`) passava batido — o `if` dela nunca
     era verdadeiro e a gravação saía silenciosamente sem o campo. As seis
     chaves abaixo são exatamente as que o corpo sabe traduzir. */
  updatePipelineStage: async (id: string, updates: Partial<{
    title: string;
    color: string;
    position: number;
    isActive: boolean;
    isAiManaged: boolean;
    aiTriggerCriteria: string;
  }>): Promise<void> => {
    const dbUpdates: any = {};
    if (updates.title !== undefined) dbUpdates.title = updates.title;
    if (updates.color !== undefined) dbUpdates.color = updates.color;
    if (updates.position !== undefined) dbUpdates.position = updates.position;
    if (updates.isActive !== undefined) dbUpdates.is_active = updates.isActive;
    if (updates.isAiManaged !== undefined) dbUpdates.is_ai_managed = updates.isAiManaged;
    if (updates.aiTriggerCriteria !== undefined) dbUpdates.ai_trigger_criteria = updates.aiTriggerCriteria;

    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('pipeline_stages')
      .update(dbUpdates)
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'o estágio', 'Error updating pipeline stage:');
    clearStagesCache();
  },

  deletePipelineStage: async (id: string, moveToStageId?: string): Promise<void> => {
    const tenantId = requireActiveTenantId();
    if (moveToStageId) {
      // SEM `assertWrote` de propósito: este UPDATE mira o CONJUNTO de deals do
      // estágio, e estágio vazio é caso normal — zero linhas aqui é resposta
      // legítima, não falha. Guarda de linha única daria erro falso justo no
      // caminho mais comum (apagar coluna que ninguém usou).
      const { error: moveError } = await supabase
        .from('deals')
        .update({ stage_id: moveToStageId })
        .eq('stage_id', id)
        .eq('tenant_id', tenantId);
      if (moveError) { console.error('Error moving deals:', moveError); throw moveError; }
    }
    // O DELETE mira UMA linha por `id` + `tenant_id`, e `pipeline_stages` tem
    // tranca por papel no banco ("Owners admins manage tenant pipeline_stages",
    // 20260715032122:233-235). Sem `.select()`, `agent` e `viewer` recebiam
    // `{ error: null }` com zero linhas apagadas: a coluna sumia da tela até o
    // próximo refetch e voltava depois, sem mensagem nenhuma.
    const { data, error } = await supabase
      .from('pipeline_stages')
      .delete()
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'o estágio', 'Error deleting pipeline stage:');
    clearStagesCache();
  },

  /**
   * Reordenar é N UPDATEs INDIVIDUAIS, um por estágio — não é chamada em lote.
   * Cada um mira uma linha por `id` + `tenant_id`, então "zero linhas" nunca é
   * resposta parcial legítima aqui: é linha de outro tenant, id que não existe,
   * ou o RLS por papel barrando. Por isso cada um leva a mesma guarda.
   *
   * A GUARDA CONSERTA "SUCESSO SILENCIOSO", NÃO ATOMICIDADE. São N requisições
   * sem transação: se a terceira falhar, as duas primeiras já gravaram e a ordem
   * fica pela metade — a diferença é que agora isso APARECE em vez de passar por
   * sucesso. Ordem toda-ou-nada exigiria uma função no banco (`supabase/`), que
   * é outra trilha; registrado, não feito.
   */
  reorderPipelineStages: async (stageIds: string[]): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const results = await Promise.all(
      stageIds.map((id, index) =>
        supabase
          .from('pipeline_stages')
          .update({ position: index })
          .eq('id', id)
          .eq('tenant_id', tenantId)
          .select('id')
          .single()
      )
    );
    results.forEach((r, index) =>
      assertWrote(r.data, r.error, `o estágio ${stageIds[index]}`, 'Error reordering stages:')
    );
  },

  createDeal: async (deal: {
    contact_id: string; title: string; company?: string; value?: number;
    stage?: string; stage_id?: string; priority?: string; tags?: string[];
    due_date?: string; owner_id?: string; notes?: string;
  }): Promise<Deal> => {
    const tenantId = requireActiveTenantId();
    const userId = await getCurrentUserId();

    const dealData: any = { ...deal, user_id: userId, tenant_id: tenantId };
    if (!dealData.stage_id) delete dealData.stage_id;

    const { data, error } = await supabase.from('deals').insert([dealData]).select('id, title, company, value, stage, stage_id, tags, due_date, priority, created_at, stage_entered_at').single();
    if (error) { console.error('[API] Error creating deal:', error); throw error; }

    return {
      id: data.id,
      title: data.title,
      company: data.company || 'Sem empresa',
      value: Number(data.value) || 0,
      stage: data.stage ?? '',
      stageId: data.stage_id,
      ownerAvatar: 'https://ui-avatars.com/api/?name=NA&background=334155&color=fff',
      tags: data.tags || [],
      dueDate: data.due_date ?? undefined,
      priority: (data.priority ?? 'medium') as 'low' | 'medium' | 'high',
      // Deal recém-criado também entra no funil (e na etapa) AGORA: sem isto, o
      // card novo seria o único sem o tempo na etapa até a próxima recarga.
      createdAt: data.created_at ?? undefined,
      stageEnteredAt: data.stage_entered_at ?? undefined,
    };
  },

  /**
   * UPDATE que FALHA ALTO quando não escreve nada.
   *
   * Sem `.select().single()`, um UPDATE do supabase-js devolve
   * `{ error: null }` mesmo tendo casado ZERO linhas — é o que acontece
   * quando a policy de RLS filtra tudo, quando o `id` não existe, ou quando
   * o deal é de outro tenant. A tela então mostrava "salvo" sem ter salvo.
   * Mesmo defeito que consertamos no onboarding.
   *
   * `.select().single()` inverte isso: zero linhas vira erro PGRST116, que
   * sobe. Devolve a linha gravada para quem chamou reconciliar o estado
   * local com o que o banco realmente aceitou, em vez de com o que foi
   * enviado (trigger ou default podem ter mudado o valor).
   */
  updateDeal: async (id: string, updates: Partial<{
    title: string; company: string; value: number | null; stage: string; priority: string;
    tags: string[]; due_date: string; owner_id: string | null; notes: string; lost_reason: string;
  }>) => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('deals')
      .update(updates)
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('title, company, value, priority, tags, due_date, owner_id')
      .single();

    return assertWrote(data, error, 'o deal', '[API] Error updating deal:');
  },

  /**
   * Mesmo contrato do updateDeal: `.select().single()`, erro alto em zero
   * linhas, devolve a linha gravada.
   *
   * `phone_number` NÃO está na assinatura de propósito. É a chave que amarra
   * a conversa do WhatsApp: o inbound casa o contato por `phone_number`
   * (zapi-webhook), e o outbound envia para `whatsapp_id || phone_number`
   * (whatsapp-sender). Editar o número aqui desconectaria o lead do canal —
   * contato errado se resolve criando outro contato, não reescrevendo este.
   */
  updateContact: async (contactId: string, updates: Partial<{
    name: string; call_name: string; email: string;
  }>) => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('contacts')
      .update(updates)
      .eq('id', contactId)
      .eq('tenant_id', tenantId)
      .select('name, email')
      .single();

    return assertWrote(data, error, 'o contato', '[API] Error updating contact:');
  },

  // D21: apagar contato e SO pela RPC `delete_contact` (owner/admin): marca
  // `deleted_at`, os deals abertos viram Perdido (motivo `contato_apagado`) e as
  // conversas ficam. Nao ha DELETE fisico (o cascade apagaria as conversas).
  deleteContact: async (contactId: string): Promise<{ deleted_at: string; deals_perdidos: number }> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase.rpc('delete_contact', { p_tenant_id: tenantId, p_contact_id: contactId });
    if (error) {
      console.error('[API] Error deleting contact:', error);
      throw error;
    }
    return data as { deleted_at: string; deals_perdidos: number };
  },

  // D14: papel e remocao de membro SO pelas RPCs (owner/admin). Ninguem muda o
  // proprio papel nem se remove; admin nao mexe em dono (nem promove a dono); o
  // ultimo dono nunca sai. Erros vem como `codigo: texto` (mensagemDaRpc).
  setMemberRole: async (userId: string, role: 'owner' | 'admin' | 'agent' | 'viewer'): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const { error } = await supabase.rpc('set_member_role', { p_tenant_id: tenantId, p_user_id: userId, p_role: role });
    if (error) {
      console.error('[API] Error setting member role:', error);
      throw error;
    }
  },

  removeMember: async (userId: string): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const { error } = await supabase.rpc('remove_member', { p_tenant_id: tenantId, p_user_id: userId });
    if (error) {
      console.error('[API] Error removing member:', error);
      throw error;
    }
  },

  // D32: link de rastreio pela RPC `create_tracking_link` (owner/admin). O
  // `destination_phone` vem do WhatsApp conectado (sem ele: `invalid_input`); o
  // codigo e gerado no banco e a `short_url` usa a base do Vault. A mensagem vai
  // SEM o `[NX-<codigo>]`: o redirect (D33) acrescenta.
  createTrackingLink: async (input: {
    name: string;
    channel: 'meta_ads' | 'google_ads' | 'instagram' | 'site' | 'email' | 'other';
    messageText: string;
    campaignName?: string | null;
    utm?: { utm_source?: string; utm_medium?: string; utm_campaign?: string; utm_content?: string } | null;
  }): Promise<{ id: string; code: string; short_url: string }> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase.rpc('create_tracking_link', {
      p_tenant_id: tenantId,
      p_name: input.name,
      p_channel: input.channel,
      p_message_text: input.messageText,
      p_campaign_name: input.campaignName ?? undefined,
      p_utm: input.utm ?? undefined,
    });
    if (error) {
      console.error('[API] Error creating tracking link:', error);
      throw error;
    }
    const linha = (data ?? [])[0];
    if (!linha) throw new Error('create_tracking_link nao devolveu o link');
    return linha;
  },

  // D35: relatorio de links (`tracking_links_report`). Periodo em DIAS no fuso do
  // tenant ('YYYY-MM-DD', pontas inclusivas; null = sem ponta), as mesmas regras
  // dos relatorios da D22. Uma linha por link, arquivados inclusive (`active`).
  fetchTrackingLinksReport: async (filtro: { from?: string | null; to?: string | null; channel?: string | null } = {}) => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase.rpc('tracking_links_report', {
      p_tenant_id: tenantId,
      p_from: filtro.from ?? undefined,
      p_to: filtro.to ?? undefined,
      p_channel: filtro.channel ?? undefined,
    });
    if (error) {
      console.error('[API] Error fetching tracking links report:', error);
      throw error;
    }
    return data ?? [];
  },

  deleteDeal: async (id: string): Promise<void> => {
    const tenantId = requireActiveTenantId();
    // `deals` é `is_tenant_member` (20260715032122:212-214), então aqui não há
    // tranca por papel para mascarar: o silêncio cobria id inexistente e linha
    // de outro tenant. Mesmo defeito, gravidade menor.
    const { data, error } = await supabase
      .from('deals')
      .delete()
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'o deal', '[API] Error deleting deal:');
  },

  moveDealStage: async (id: string, newStageId: string): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const { ganhoId, perdidoId } = await getSystemStageIds();

    // DESTINO TERMINAL DELEGA — NAO EXISTE UM SEGUNDO UPDATE AQUI.
    //
    // Arrastar o card para Ganho gravava so `stage_id`: `won_at` ficava nulo e o
    // Dashboard, que conta por essa data, nao via a venda. O botao "marcar como
    // ganho" fazia certo, entao o MESMO deal contava ou nao dependendo de por
    // onde a pessoa passou — e ninguem via o erro, porque o card estava na
    // coluna certa nas duas vezes.
    //
    // Escrever `won_at` tambem aqui teria consertado o sintoma e criado o
    // problema declarado do projeto: dois escritores da mesma verdade, livres
    // para divergir no dia em que um deles ganhar uma coluna a mais (foi assim
    // que `stage` textual e `lost_reason` ficaram de fora deste caminho). O
    // arrasto passa a ser um ATALHO para a operacao que ja existe.
    //
    // D20: Perdido sem motivo e recusado pela `close_deal` (a tela exige o
    // motivo; o arrasto do Kanban abre o modal antes de chegar aqui).
    if (ganhoId && newStageId === ganhoId) return api.markDealWon(id);
    if (perdidoId && newStageId === perdidoId) return api.markDealLost(id, null);

    // Daqui para baixo o destino NAO e terminal. A limpeza deixou de ser
    // condicional porque os dois casos terminais ja retornaram acima.
    // `lost_reason_id` entra na limpeza junto com o resto. Sem ele, sair de
    // Perdido zeraria o texto e o trigger `deals_deriva_lost_reason` o traria de
    // volta no mesmo UPDATE, a partir da referencia que ficou — o card sairia de
    // Perdido carregando o motivo da perda anterior.
    const updates: Record<string, any> = {
      stage_id: newStageId,
      won_at: null,
      lost_at: null,
      lost_reason_id: null,
      lost_reason: null,
      stage: 'in_progress',
    };
    const { data, error } = await supabase
      .from('deals')
      .update(updates)
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'o deal', '[API] Error moving deal stage:');
  },

  // D20: Ganho e Perdido sao da RPC `close_deal` (escritor unico da tela): a
  // etapa sai do `kind`, grava `won_at`/`lost_at`, zera o outro e o motivo, e o
  // historico e do trigger. Deal de outro tenant ou fora do agent: erro 42501.
  // `value` (AT-1 parte 2): o valor perguntado na hora do Ganho; sem ele, a
  // `close_deal` mantém o `value` que o deal já tem (`coalesce`).
  // `itens` (11/11): os produtos vendidos (`p_items` da `close_deal`, que confere
  // empresa, ativo e repetição e grava em `deal_items`); vazio = sem produto, como antes.
  markDealWon: async (dealId: string, value?: number, itens: ItemDaVenda[] = []): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const args = {
      p_tenant_id: tenantId, p_deal_id: dealId, p_outcome: 'won',
      ...(value === undefined ? {} : { p_value: value }),
      ...(itens.length ? { p_items: itens } : {}),
    };
    // `p_items` não está nos tipos gerados (types.ts não regenerado): tipado em `ItemDaVenda`.
    const { error } = await supabase.rpc('close_deal', args as any);
    if (error) {
      console.error('[API] Error marking deal as won:', error);
      throw error;
    }
  },

  // O SEGUNDO ARGUMENTO AGORA E O `id` DE UM MOTIVO DA LISTA DO TENANT
  // (`deal_lost_reasons`), nao mais texto livre. Era texto livre que produzia
  // "sem interesse" e "Sem interesse" como dois motivos diferentes no Dashboard.
  //
  // NAO se escreve `lost_reason` (texto) aqui: ele e derivado de `lost_reason_id`
  // pelo trigger `deals_deriva_lost_reason`. Mandar os dois recriaria os dois
  // escritores da mesma verdade.
  //
  // D20: nulo e recusado pela `close_deal` (`invalid_input`), porque a tela
  // exige o motivo (`LostReasonModal`). Motivo de outro cliente: a RPC recusa
  // (42501) e a FK composta com `tenant_id` tambem.
  markDealLost: async (dealId: string, lostReasonId: string | null = null): Promise<void> => {
    // A GUARDA EXISTE PORQUE O TIPO NAO PEGA ESTE ERRO. O parametro era texto
    // livre e continua sendo `string | null`, entao quem passar o rotulo digitado
    // ("sem interesse") compila igual — o `tsc` nao ve diferenca entre um rotulo e
    // um id. Sem esta linha o erro so aparece no banco, como violacao de FK, e o
    // chamador nao tem como saber que o problema e o FORMATO do argumento.
    //
    // Enquanto o modal do Kanban (`Kanban.tsx:320-348`) ainda mandar texto, e
    // ESTA mensagem que vai para o console de quem for investigar.
    if (lostReasonId !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(lostReasonId)) {
      throw new Error(
        `Motivo de perda inválido: "${lostReasonId}". Esperado o id de um motivo da lista do workspace ` +
        `(api.fetchDealLostReasons), não o texto do motivo.`
      );
    }
    const tenantId = requireActiveTenantId();
    const { error } = await supabase.rpc('close_deal', {
      p_tenant_id: tenantId, p_deal_id: dealId, p_outcome: 'lost', p_lost_reason_id: lostReasonId,
    });
    if (error) {
      console.error('[API] Error marking deal as lost:', error);
      throw error;
    }
  },

  // --------------------------------------------------------------------------
  // MOTIVOS DE PERDA — a lista fechada do tenant (Configurações)
  // --------------------------------------------------------------------------
  // QUEM PODE O QUÊ NÃO SE DECIDE AQUI: a RLS de `deal_lost_reasons` deixa todo
  // membro LER (para escolher ao marcar perdido) e só owner/admin GERENCIAR. As
  // quatro funções abaixo são as mesmas para todos; quem não pode escrever recebe
  // erro do banco, não uma tela que esconde o botão — esconder não é permissão.

  fetchDealLostReasons: async (): Promise<Array<{ id: string; label: string; systemKey: string | null; position: number }>> => {
    const tenantId = getActiveTenantId();
    if (!tenantId) return [];
    const { data, error } = await supabase
      .from('deal_lost_reasons')
      .select('id, label, system_key, position')
      .eq('tenant_id', tenantId)
      .eq('is_active', true)
      .order('position', { ascending: true })
      .order('label', { ascending: true });
    if (error) { console.error('[API] Error fetching deal lost reasons:', error); throw error; }
    return (data || []).map(r => ({
      id: r.id,
      label: r.label,
      // Não-nulo = de fábrica: pode renomear, não pode apagar. É esta flag que a
      // tela usa para esconder o botão de excluir — e o banco recusa de todo
      // jeito, por trigger, se alguém tentar por outro caminho.
      systemKey: r.system_key,
      position: r.position,
    }));
  },

  createDealLostReason: async (label: string): Promise<{ id: string; label: string }> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('deal_lost_reasons')
      .insert({ tenant_id: tenantId, label: label.trim(), position: 100 })
      .select('id, label')
      .single();
    if (error) {
      // 23505 = unique violada. Só há um unique alcançável por este caminho: o de
      // `lower(btrim(label))`, que é exatamente a regra que impede "Sem interesse"
      // e "sem interesse" de voltarem a coexistir. A mensagem tem que dizer isso,
      // não "erro ao salvar".
      if (error.code === '23505') throw new Error('Já existe um motivo com esse nome.');
      console.error('[API] Error creating deal lost reason:', error);
      throw error;
    }
    return data;
  },

  renameDealLostReason: async (reasonId: string, label: string): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('deal_lost_reasons')
      .update({ label: label.trim() })
      .eq('id', reasonId)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    if (error?.code === '23505') throw new Error('Já existe um motivo com esse nome.');
    // Renomear vale para os de fábrica também: a identidade deles é `system_key`,
    // não o rótulo. O trigger `deal_lost_reasons_propaga_rename` atualiza os deals
    // já fechados com esse motivo, para o Dashboard não mostrar duas barras.
    assertWrote(data, error, 'o motivo de perda', '[API] Error renaming deal lost reason:');
  },

  deleteDealLostReason: async (reasonId: string): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('deal_lost_reasons')
      .delete()
      .eq('id', reasonId)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    if (error) {
      // As duas recusas previstas, cada uma com o seu motivo — sem isso as duas
      // virariam "não foi possível excluir" e ninguém saberia o que fazer.
      if (error.code === '23001') throw new Error('Este motivo é de fábrica e não pode ser excluído. Você pode renomeá-lo.');
      if (error.code === '23503') throw new Error('Este motivo já foi usado em negócios perdidos e não pode ser excluído.');
      console.error('[API] Error deleting deal lost reason:', error);
      throw error;
    }
    assertWrote(data, null, 'o motivo de perda', '[API] Error deleting deal lost reason:');
  },

  // ---- Horário de funcionamento por dia da semana (nina_business_hours) ----
  // Uma linha por weekday (0=domingo..6=sábado). O banco só aceita duas formas:
  // fechado com as duas horas NULL, ou aberto com as duas preenchidas e
  // closes_at > opens_at. Não atravessa meia-noite.
  fetchBusinessHours: async (
    tenantIdArg?: string
  ): Promise<Array<{ weekday: number; opensAt: string | null; closesAt: string | null; isClosed: boolean }>> => {
    const tenantId = tenantIdArg ?? requireActiveTenantId();
    const { data, error } = await supabase
      .from('nina_business_hours')
      .select('weekday, opens_at, closes_at, is_closed')
      .eq('tenant_id', tenantId)
      .order('weekday', { ascending: true });
    // Erro de rede/RLS NÃO pode virar "tenant sem horário": quem chama precisa
    // mostrar erro, senão a tela preencheria o padrão 09-18 por cima do real.
    if (error) { console.error('[API] Error fetching business hours:', error); throw error; }
    return (data || []).map(r => ({
      weekday: r.weekday,
      // `time` do Postgres volta como 'HH:MM:SS'; a tela usa 'HH:MM'.
      opensAt: r.opens_at ? String(r.opens_at).substring(0, 5) : null,
      closesAt: r.closes_at ? String(r.closes_at).substring(0, 5) : null,
      isClosed: r.is_closed,
    }));
  },

  saveBusinessHours: async (
    rows: Array<{ weekday: number; opensAt: string | null; closesAt: string | null; isClosed: boolean }>,
    tenantIdArg?: string
  ): Promise<void> => {
    const tenantId = tenantIdArg ?? requireActiveTenantId();
    const payload = rows.map(r => ({
      tenant_id: tenantId,
      weekday: r.weekday,
      // Mandar hora junto de is_closed=true é recusado pelo banco: aqui o dia
      // fechado sai sempre com as duas horas NULL.
      is_closed: r.isClosed,
      opens_at: r.isClosed ? null : r.opensAt,
      closes_at: r.isClosed ? null : r.closesAt,
      updated_at: new Date().toISOString(),
    }));
    const { data, error } = await supabase
      .from('nina_business_hours')
      .upsert(payload, { onConflict: 'tenant_id,weekday' })
      .select('id');
    if (error) { console.error('[API] Error saving business hours:', error); throw error; }
    assertWrote(data, null, 'o horário de funcionamento', '[API] Error saving business hours:');
  },

  updateDealOwner: async (dealId: string, ownerId: string): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('deals')
      .update({ owner_id: ownerId })
      .eq('id', dealId)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'o deal', '[API] Error updating deal owner:');
  },

  /**
   * Devolve `DealActivity` (camelCase), não a linha crua do banco.
   *
   * Era `Promise<any[]>` com `return data || []`: linha em snake_case
   * entregue a um componente que lê `activity.createdAt`,
   * `activity.isCompleted` e `activity.createdByName`. Os três chegavam
   * `undefined`, e cada um produziu um sintoma diferente — `new Date(undefined)`
   * é o "Invalid Date" da lista, `isCompleted` undefined é a bolinha que
   * nunca ficava marcada mesmo gravando certo, e o autor nunca aparecia.
   * O `any[]` no retorno é o que escondeu os três do compilador; é por isso
   * que o tipo agora é o contrato, e não `any`. Mesmo formato das outras
   * leituras deste arquivo (fetchPipeline, fetchAppointments), que já mapeiam.
   */
  fetchDealActivities: async (dealId: string): Promise<DealActivity[]> => {
    const tenantId = getActiveTenantId();
    if (!tenantId) return [];
    const { data, error } = await supabase
      .from('deal_activities')
      .select(`id, deal_id, type, title, description, scheduled_at, completed_at, is_completed, created_by, created_at, updated_at, created_by_member:team_members!deal_activities_created_by_fkey(name)`)
      .eq('deal_id', dealId)
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false });
    if (error) { console.error('[API] Error fetching deal activities:', error); throw error; }
    return (data || []).map(toDealActivity);
  },

  /** Leitura do painel de atividades: TODAS as atividades do tenant, com o lead
   *  resolvido e os três contadores já derivados.
   *
   *  Par por tenant da `fetchDealActivities` acima — mesma tabela, mesmo mapper,
   *  filtro por `deal_id` trocado pela janela. Não é RPC: as policies vigentes
   *  de `deal_activities` (conferidas no banco em 06/11, D08) já isolam o tenant
   *  e o papel — owner/admin: tudo, com `has_tenant_role(owner, admin)`; agent:
   *  tudo nos deals que vê, com `has_tenant_role(agent)` e
   *  `agent_sees_deal_id(tenant_id, deal_id)`; viewer: só leitura. Então o
   *  PostgREST com RLS já isola, e um `SECURITY DEFINER` aqui seria um bypass de
   *  RLS a mais para auditar sem ganho nenhum. O `.eq('tenant_id')` explícito continua: é o mesmo cinto e
   *  suspensório das outras leituras deste arquivo, e é ele que segura se a
   *  policy for afrouxada algum dia.
   *
   *  JANELA — não é a tabela inteira. Não concluídas vêm todas, sem limite de
   *  data (uma tarefa de três meses atrás ainda está atrasada e o painel tem que
   *  mostrar). Concluídas vêm só as dos últimos `completedSinceDays` dias, por
   *  `completed_at`: o histórico de concluídas cresce sem teto e não é o que o
   *  painel serve. Consequência a dizer para a tela: `counters.completed` é a
   *  contagem DENTRO da janela, não o total histórico.
   *
   *  O `or` trata `is_completed` NULL como não concluída porque a coluna é
   *  `BOOLEAN DEFAULT false` e nullable — `is_completed.is.false` sozinho
   *  deixaria linha antiga de fora, invisível. Concluída com `completed_at` NULL
   *  fica fora da janela: `updateDealActivity` grava os dois juntos, então isso
   *  só existe em linha posta à mão por SQL.
   *
   *  FUSO: vem de `nina_settings.timezone` via `fetchMarketingSettings`, nunca
   *  do navegador. Se o tenant não tem linha de settings, isto LANÇA em vez de
   *  cair para o fuso local — contador de "hoje" no fuso errado é a tela mentindo
   *  calada. */
  fetchTenantActivities: async (filters?: {
    completedSinceDays?: number;
  }): Promise<{ activities: TenantActivity[]; counters: ActivityCounters; timezone: string }> => {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { activities: [], counters: { todayPending: 0, overdue: 0, completed: 0 }, timezone: 'UTC' };

    const days = filters?.completedSinceDays ?? 30;
    const completedSince = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    const { data, error } = await supabase
      .from('deal_activities')
      .select(`
        id, deal_id, type, title, description, scheduled_at, completed_at, is_completed, created_by, created_at, updated_at,
        created_by_member:team_members!deal_activities_created_by_fkey(name),
        deal:deals!inner(title, contact_id, contact:contacts(name, phone_number))
      `)
      .eq('tenant_id', tenantId)
      .or(`is_completed.is.false,is_completed.is.null,and(is_completed.is.true,completed_at.gte.${completedSince})`)
      // Ascendente: o mais atrasado primeiro, que é a ordem em que o painel se lê.
      // `nullsFirst: false` põe a `note` sem lembrete no fim, e não no topo.
      .order('scheduled_at', { ascending: true, nullsFirst: false });

    if (error) { console.error('[API] Error fetching tenant activities:', error); throw error; }

    const { timezone } = await api.fetchMarketingSettings();
    if (!timezone) {
      throw new Error(
        'Sem fuso horário configurado em nina_settings para este workspace: o painel de atividades não pode contar "hoje".'
      );
    }

    const activities = (data || []).map(toTenantActivity);
    return { activities, counters: deriveActivityCounters(activities, timezone), timezone };
  },

  /** Feed do tenant ativo desde `desde` (instante ISO), mais recente primeiro.
   *  A RPC prova a membresia (42501) e corta em 500. */
  fetchTenantActivityFeed: async (desde: string, limit = 200): Promise<TenantFeedItem[]> => {
    const { data, error } = await supabase.rpc('tenant_activity_feed', {
      p_tenant_id: requireActiveTenantId(),
      p_desde: desde,
      p_limit: limit,
    });
    if (error) { console.error('[API] Error fetching tenant activity feed:', error); throw error; }
    return (data ?? []) as unknown as TenantFeedItem[];
  },

  createDealActivity: async (activity: {
    dealId: string;
    type: 'note' | 'call' | 'email' | 'meeting' | 'task';
    title: string;
    description?: string;
    scheduledAt?: string;
    createdBy?: string;
  }): Promise<DealActivity> => {
    const tenantId = requireActiveTenantId();
    const userId = await getCurrentUserId();
    const { data, error } = await supabase
      .from('deal_activities')
      .insert({
        deal_id: activity.dealId,
        type: activity.type,
        title: activity.title,
        description: activity.description,
        scheduled_at: activity.scheduledAt,
        created_by: activity.createdBy,
        user_id: userId,
        tenant_id: tenantId,
      })
      .select('id, deal_id, type, title, description, scheduled_at, completed_at, is_completed, created_by, created_at, updated_at')
      .single();
    if (error) { console.error('[API] Error creating deal activity:', error); throw error; }
    if (!data) { throw new Error('Nada foi gravado: o banco não devolveu a atividade criada.'); }
    // Par de ESCRITA do mesmo contrato do fetch acima. Devolvia a linha crua
    // sob `Promise<any>`: quem usasse o retorno para atualizar estado local
    // reintroduziria exatamente os três bugs que a leitura acabou de perder.
    // `assertWrote` NÃO serve aqui: a mensagem de PGRST116 dele fala de linha
    // que não existe, que é diagnóstico de UPDATE, não de INSERT.
    return toDealActivity(data);
  },

  updateDealActivity: async (id: string, updates: {
    title?: string;
    description?: string;
    scheduledAt?: string;
    isCompleted?: boolean;
  }): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const dbUpdates: any = {};
    if (updates.title !== undefined) dbUpdates.title = updates.title;
    if (updates.description !== undefined) dbUpdates.description = updates.description;
    if (updates.scheduledAt !== undefined) dbUpdates.scheduled_at = updates.scheduledAt;
    if (updates.isCompleted !== undefined) {
      dbUpdates.is_completed = updates.isCompleted;
      dbUpdates.completed_at = updates.isCompleted ? new Date().toISOString() : null;
    }
    const { data, error } = await supabase
      .from('deal_activities')
      .update(dbUpdates)
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'a atividade', '[API] Error updating deal activity:');
  },

  deleteDealActivity: async (id: string): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('deal_activities')
      .delete()
      .eq('id', id)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'a atividade', '[API] Error deleting deal activity:');
  },

  // Paginada (11/11): `pagina` 0, 1, 2… de CONVERSAS_POR_PAGINA, por
  // `last_message_at` desc com desempate por `id` desc — sem o desempate, conversas
  // com o mesmo `last_message_at` trocavam de lugar entre páginas (repetiam ou
  // sumiam). Sem argumento = página 0, as mesmas 50 de antes. Página com menos de
  // CONVERSAS_POR_PAGINA itens = última.
  fetchConversations: async (pagina = 0): Promise<UIConversation[]> => {
    const tenantId = getActiveTenantId();
    if (!tenantId) {
      console.warn('[API] fetchConversations: sem tenant ativo');
      return [];
    }
    console.log('[API] Fetching conversations for tenant', tenantId);
    const de = Math.max(0, Math.floor(pagina)) * CONVERSAS_POR_PAGINA;

    // A LISTA NÃO CARREGA MENSAGENS (H03.1). Eram 50 `fetchMessagesPage` de 100
    // mensagens com `metadata`, só para tirar a prévia e o número de não lidas.
    // Os dois vêm agora embutidos NESTA consulta: `ultima` é a mensagem mais
    // recente (mesma ordem `sent_at, id` da página) e `nao_lidas` é a contagem
    // do lead com `status ≠ 'read'` — a mesma regra de transformDBToUIConversation,
    // agora sobre TODAS as mensagens e não só sobre as 100 últimas. A página de
    // 100 só é buscada ao abrir a conversa (useConversations.loadMessages).
    // `as any` no `.from`: os 2 campos de `metadata->>` da última (#20) fazem o compilador
    // explodir (TS2589, "type instantiation excessively deep") — sem eles, compilava normal.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: conversations, error: convError } = await (supabase.from('conversations') as any)
      // Lista nominal = o que transformDBToUIConversation lê. Sem `notes`.
      // #20 (e71): from_type/origem/enviado_por da última, para o prefixo de quem mandou na lista.
      .select(`${COLUNAS_DA_CONVERSA}, ultima:messages(content, from_type, origem:metadata->>origem, enviado_por:metadata->>enviado_por), nao_lidas:messages(count)`)
      .eq('is_active', true)
      .eq('tenant_id', tenantId)
      .eq('ultima.tenant_id', tenantId)
      .order('sent_at', { referencedTable: 'ultima', ascending: false })
      .order('id', { referencedTable: 'ultima', ascending: false })
      .limit(1, { referencedTable: 'ultima' })
      .eq('nao_lidas.tenant_id', tenantId)
      .eq('nao_lidas.from_type', 'user')
      .neq('nao_lidas.status', 'read')
      .order('last_message_at', { ascending: false })
      .order('id', { ascending: false })
      .range(de, de + CONVERSAS_POR_PAGINA - 1);

    if (convError) { console.error('[API] Error fetching conversations:', convError); throw convError; }
    if (!conversations || conversations.length === 0) return [];

    return conversations.map((conv) => {
      const { ultima, nao_lidas, ...resto } = conv as typeof conv & {
        ultima: { content: string | null; from_type: string | null; origem: string | null; enviado_por: string | null }[] | null;
        nao_lidas: { count: number }[] | null;
      };
      const u = ultima?.[0];
      return {
        ...transformDBToUIConversation(resto as unknown as DBConversation, []),
        lastMessage: u?.content || '',
        ultimaDe: u ? { fromType: u.from_type, origem: u.origem, enviadoPor: u.enviado_por } : undefined,
        unreadCount: nao_lidas?.[0]?.count ?? 0,
      };
    });
  },

  // #10 (PORT-A2, e48): a lista de conversas ATIVAS dos contatos que a busca no servidor achou
  // (`searchContactIds`), com as MESMAS colunas, prévia e não lidas do `fetchConversations`
  // acima, até 200. Empresa ativa; sem ids, nada. Nunca lança.
  fetchConversationsOfContacts: async (contactIds: string[]): Promise<UIConversation[]> => {
    if (contactIds.length === 0) return [];
    const tenantId = requireActiveTenantId();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase.from('conversations') as any)
      .select(`${COLUNAS_DA_CONVERSA}, ultima:messages(content, from_type, origem:metadata->>origem, enviado_por:metadata->>enviado_por), nao_lidas:messages(count)`)
      .eq('is_active', true)
      .eq('tenant_id', tenantId)
      .in('contact_id', contactIds)
      .eq('ultima.tenant_id', tenantId)
      .order('sent_at', { referencedTable: 'ultima', ascending: false })
      .order('id', { referencedTable: 'ultima', ascending: false })
      .limit(1, { referencedTable: 'ultima' })
      .eq('nao_lidas.tenant_id', tenantId)
      .eq('nao_lidas.from_type', 'user')
      .neq('nao_lidas.status', 'read')
      .order('last_message_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(200);
    if (error) { console.error('[API] fetchConversationsOfContacts falhou:', codigoDoErro(error)); throw error; }
    if (!data || data.length === 0) return [];
    return data.map((conv: unknown) => {
      const { ultima, nao_lidas, ...resto } = conv as Record<string, unknown> & {
        ultima: { content: string | null; from_type: string | null; origem: string | null; enviado_por: string | null }[] | null;
        nao_lidas: { count: number }[] | null;
      };
      const u = ultima?.[0];
      return {
        ...transformDBToUIConversation(resto as unknown as DBConversation, []),
        lastMessage: u?.content || '',
        ultimaDe: u ? { fromType: u.from_type, origem: u.origem, enviadoPor: u.enviado_por } : undefined,
        unreadCount: nao_lidas?.[0]?.count ?? 0,
      };
    });
  },

  // #47 (e75): estado do negócio MAIS RECENTE de cada contato (etiqueta Ganho/Perdido na lista),
  // pela RPC estado_dos_negocios_dos_contatos — também certo para o agent quando o negócio mais
  // recente é de outro membro (a RLS de deals daria o antigo). Empresa explícita de quem chama;
  // até 500 ids por chamada. Contato sem linha na resposta = o agent não vê / não é da empresa.
  fetchEstadoDosNegocios: async (tenantId: string, contactIds: string[]): Promise<
    { ok: true; estados: Record<string, EstadoDoNegocio> } | { ok: false; codigo: string }
  > => {
    try {
      if (contactIds.length === 0) return { ok: true, estados: {} };
      if (contactIds.length > CONTATOS_POR_CHAMADA) return { ok: false, codigo: 'ids_demais' };
      const { data, error } = await (supabase as any).rpc('estado_dos_negocios_dos_contatos', { p_tenant_id: tenantId, p_contact_ids: contactIds });
      if (error) {
        console.error('[API] estado_dos_negocios_falhou', codigoDoErro(error));
        return { ok: false, codigo: 'estado_dos_negocios_falhou' };
      }
      return { ok: true, estados: paraEstados(data) };
    } catch {
      console.error('[API] estado_dos_negocios_falhou', 'excecao');
      return { ok: false, codigo: 'estado_dos_negocios_falhou' };
    }
  },

  // Conversa ativa mais recente do contato, para /chat?contact= quando ela não
  // está entre as carregadas. Só o id: quem monta a conversa na tela é o mesmo
  // caminho que o realtime usa para conversa nova (fetchAndAddConversation).
  fetchConversationIdByContact: async (contactId: string): Promise<string | null> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('conversations')
      .select('id')
      .eq('contact_id', contactId)
      .eq('tenant_id', tenantId)
      .eq('is_active', true)
      .order('last_message_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) { console.error('[API] Error fetching conversation by contact:', error); throw error; }
    return data?.id ?? null;
  },

  // Deal ABERTO (sem won_at/lost_at) mais recente do contato: é o card em que o
  // Atendimento move etapa, cria atividade e anota. Sem deal aberto: null.
  fetchDealForContact: async (contactId: string): Promise<{ id: string; stageId: string; ownerId: string | null; value: number | null } | null> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('deals')
      .select('id, stage_id, owner_id, value')
      .eq('contact_id', contactId)
      .eq('tenant_id', tenantId)
      .is('won_at', null)
      .is('lost_at', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) { console.error('[API] Error fetching deal for contact:', error); throw error; }
    return data ? { id: data.id, stageId: data.stage_id, ownerId: data.owner_id, value: data.value == null ? null : Number(data.value) } : null;
  },

  // Uma página de mensagens da conversa, da mais antiga para a mais nova.
  // Sem cursor: as MESSAGES_PAGE_SIZE mais recentes. Com cursor: as anteriores
  // à mensagem `beforeMessageId`. A ordem é (sent_at, id), a mesma chave em que
  // a tela ordena; sent_at sozinho perde a mensagem empatada na borda da página.
  // De `metadata` só vêm `erro_envio` e `texto_original` (os campos que a tela lê,
  // types.ts `transformDBToUIMessage`): `metadata.raw` guarda a mídia recebida em base64
  // e chegava a MB por página (H05.1). A mídia vem de `media_url`.
  fetchMessagesPage: async (conversationId: string, beforeMessageId?: string): Promise<DBMessage[]> => {
    const tenantId = requireActiveTenantId();
    // `string` (não literal): com o `->>` o parser de tipos do supabase-js
    // estoura (TS2589); o retorno é convertido abaixo de qualquer forma.
    const colunas: string = 'id, conversation_id, whatsapp_message_id, content, type, from_type, status, media_url, media_type, reply_to_id, processed_by_nina, nina_response_time, erro_envio:metadata->>erro_envio, texto_original:metadata->>texto_original, resposta_a:metadata->resposta_a, sent_at, delivered_at, read_at, created_at';
    let query = supabase
      .from('messages')
      .select(colunas)
      .eq('conversation_id', conversationId)
      .eq('tenant_id', tenantId)
      .order('sent_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(MESSAGES_PAGE_SIZE);

    if (beforeMessageId) {
      const { data: cursor, error: cursorError } = await supabase
        .from('messages')
        .select('sent_at')
        .eq('id', beforeMessageId)
        .eq('tenant_id', tenantId)
        .single();
      if (cursorError) { console.error('[API] Error reading message cursor:', cursorError); throw cursorError; }
      query = query.or(
        `sent_at.lt."${cursor.sent_at}",and(sent_at.eq."${cursor.sent_at}",id.lt.${beforeMessageId})`
      );
    }

    const { data, error } = await query;
    if (error) { console.error('[API] Error fetching messages:', error); throw error; }
    return ((data || []) as unknown as (Omit<DBMessage, 'metadata'> & { erro_envio: string | null; texto_original: string | null; resposta_a: unknown })[])
      .map(({ erro_envio, texto_original, resposta_a, ...m }) => ({
        ...m,
        metadata: { ...(erro_envio ? { erro_envio } : {}), ...(texto_original != null ? { texto_original } : {}), ...(resposta_a ? { resposta_a } : {}) },
      }))
      .reverse();
  },

  // Originais de mensagens respondidas que nao estao na pagina carregada (a previa
  // em cima do balao). So o que a previa usa; filtrado pela empresa ativa.
  fetchMessagesByIds: async (ids: string[]): Promise<DBMessage[]> => {
    if (ids.length === 0) return [];
    const tenantId = requireActiveTenantId();
    const colunas: string = 'id, conversation_id, whatsapp_message_id, content, type, from_type, status, media_url, media_type, reply_to_id, texto_original:metadata->>texto_original, sent_at, created_at';
    const { data, error } = await supabase
      .from('messages')
      .select(colunas)
      .in('id', ids)
      .eq('tenant_id', tenantId);
    if (error) throw new Error(`originais_falhou: ${error.code ?? 'sem_codigo'}`);
    return ((data || []) as unknown as (Omit<DBMessage, 'metadata'> & { texto_original: string | null })[])
      .map(({ texto_original, ...m }) => ({ ...m, metadata: texto_original != null ? { texto_original } : {} }));
  },

  // e57: miniatura (jpegThumbnail do WhatsApp) de VIDEOS marcados que aparecem numa
  // previa. So id + miniatura, so type video, empresa ativa, ate 20 ids. Nunca lanca;
  // log so com codigo. Nao baixa o video: a miniatura ja veio no webhook (metadata.raw).
  // Vem como JSON (`->`), do jeito que esta gravada: o webhook grava objeto de bytes
  // {"0":255,"1":216,...}; texto base64 tambem vale. A tela valida e converte
  // (hooks/miniaturasMarcadas.ts srcDaMiniatura).
  fetchMiniaturasMarcadas: async (ids: string[]): Promise<
    { ok: true; miniaturas: Record<string, unknown> } | { ok: false; codigo: string }
  > => {
    try {
      if (ids.length === 0) return { ok: true, miniaturas: {} };
      if (ids.length > 20) return { ok: false, codigo: 'ids_demais' };
      const tenantId = getActiveTenantId();
      if (!tenantId) return { ok: false, codigo: 'sem_empresa' };
      const colunas: string = 'id, miniatura:metadata->raw->message->videoMessage->jpegThumbnail';
      const { data, error } = await supabase
        .from('messages')
        .select(colunas)
        .in('id', ids)
        .eq('tenant_id', tenantId)
        .eq('type', 'video');
      if (error) {
        console.error('[API] miniaturas_falhou', error.code ?? 'sem_codigo');
        return { ok: false, codigo: 'miniaturas_falhou' };
      }
      const miniaturas: Record<string, unknown> = {};
      for (const l of (data || []) as unknown as { id: string; miniatura: unknown }[]) {
        miniaturas[l.id] = l.miniatura;
      }
      return { ok: true, miniaturas };
    } catch {
      console.error('[API] miniaturas_falhou', 'excecao');
      return { ok: false, codigo: 'miniaturas_falhou' };
    }
  },

  /* Anexo do atendente no bucket privado `chat-media`, no caminho de 3 níveis
   * que o RLS e o whatsapp-sender conferem: <tenant_id>/<conversation_id>/<uuid>.<ext>.
   * Devolve o CAMINHO — é ele que vai para messages/send_queue.media_url, nunca URL. */
  uploadChatMedia: async (conversationId: string, file: File, ext: string, mime: string): Promise<string> => {
    const tenantId = requireActiveTenantId();
    const path = `${tenantId}/${conversationId}/${crypto.randomUUID()}.${ext}`;
    const { error } = await supabase.storage.from('chat-media').upload(path, file, { contentType: mime });
    if (error) throw new Error(`Não foi possível subir o arquivo: ${error.message}`);
    return path;
  },

  /* URL assinada curta para MOSTRAR um anexo na tela. Gerada na hora de exibir
   * e nunca gravada: o RLS do bucket deixa ler só membro do tenant da 1ª pasta. */
  chatMediaSignedUrl: async (path: string): Promise<string> => {
    const { data, error } = await supabase.storage.from('chat-media').createSignedUrl(path, 300);
    if (error || !data?.signedUrl) throw new Error(error?.message ?? 'sem URL assinada');
    return data.signedUrl;
  },

  /** A empresa É API oficial (`nina_settings_public.whatsapp_api_oficial`, 20261113200000:
   *  provider cloud_api E phone_number_id E token), pelo leitor único com cache. O provider
   *  sozinho não serve: o default da coluna é cloud_api para quem nunca configurou. */
  fetchTenantApiOficial: async (tenantId: string): Promise<boolean> => (await lerConfigPublica(tenantId)).apiOficial,

  /** Configura a API oficial (owner/admin; Edge `whatsapp-cloud-setup`). O verify
   *  token vem SÓ nesta resposta; token e segredo nunca voltam. Não lança. */
  configurarApiOficial: async (c: CredenciaisDaApiOficial): Promise<{ ok: true; webhookUrl: string; verifyToken: string } | { ok: false; mensagem: string }> => {
    const tenantId = requireActiveTenantId();
    try {
      const { data, error } = await supabase.functions.invoke<Record<string, unknown>>('whatsapp-cloud-setup', {
        body: {
          tenant_id: tenantId, app_id: c.appId.trim(), app_secret: c.appSecret.trim(), phone_number_id: c.phoneNumberId.trim(),
          waba_id: c.wabaId.trim(), access_token: c.accessToken.trim(),
        },
      });
      if (error) {
        const { codigo } = await lerErroDaEdge(error);
        console.error('[API] whatsapp-cloud-setup falhou:', { codigo });
        return { ok: false, mensagem: mensagemDaApiOficial(codigo, 'configurar') };
      }
      if (!data || data.ok !== true || typeof data.webhook_url !== 'string' || typeof data.verify_token !== 'string') {
        return { ok: false, mensagem: mensagemDaApiOficial(null) };
      }
      // Provedor mudou para cloud_api: nada guardado da empresa vale mais.
      esquecerLeituras();
      return { ok: true, webhookUrl: data.webhook_url, verifyToken: data.verify_token };
    } catch {
      console.error('[API] whatsapp-cloud-setup falhou:', { codigo: null });
      return { ok: false, mensagem: mensagemDaApiOficial(null) };
    }
  },

  /** Modelos de mensagem APROVADOS da empresa (Edge `whatsapp-templates`). Não lança. */
  listarModelosAprovados: async (): Promise<{ ok: true; modelos: ModeloAprovado[] } | { ok: false; mensagem: string }> => {
    const tenantId = requireActiveTenantId();
    try {
      const { data, error } = await supabase.functions.invoke<Record<string, unknown>>('whatsapp-templates', { body: { tenant_id: tenantId } });
      if (error) {
        const { codigo } = await lerErroDaEdge(error);
        console.error('[API] whatsapp-templates falhou:', { codigo });
        return { ok: false, mensagem: mensagemDaApiOficial(codigo, 'modelos') };
      }
      const lista = Array.isArray(data?.templates) ? (data!.templates as Record<string, unknown>[]) : [];
      return {
        ok: true,
        modelos: lista.map((t) => ({
          nome: String(t.nome ?? ''), idioma: String(t.idioma ?? ''), categoria: String(t.categoria ?? ''),
          texto: String(t.texto ?? ''), variaveis: Number(t.variaveis ?? 0) || 0, suportado: t.suportado !== false,
        })),
      };
    } catch {
      console.error('[API] whatsapp-templates falhou:', { codigo: null });
      return { ok: false, mensagem: mensagemDaApiOficial(null) };
    }
  },

  sendMessage: async (
    conversationId: string,
    content: string,
    media?: { type: 'image' | 'document' | 'audio' | 'video'; path: string },
    /** Modelo aprovado da API oficial (fora da janela de 24h): `content` é só a
     *  prévia; o sender monta o texto final no servidor (contrato da sessão B). */
    modelo?: ModeloParaEnviar,
  ): Promise<string> => {
    const tenantId = requireActiveTenantId();

    // Sessão conferida ANTES de gravar: caída, nada é gravado e o texto pode
    // voltar para a caixa. Sem isto a mensagem ficava na fila e o reenvio
    // depois do login mandava duas vezes.
    if (!(await sessaoValida())) throw new SessaoExpiradaError(false);

    const { data: conversation, error: convError } = await supabase
      .from('conversations')
      .select('contact_id, user_id, tenant_id')
      .eq('id', conversationId)
      .eq('tenant_id', tenantId)
      .single();

    // Codex R6 item 6: log só com a operação e o código do PostgREST (nunca o
    // objeto de erro: `details`/`hint` podem trazer valor da linha); a tela
    // recebe uma frase fixa.
    if (convError || !conversation) {
      console.error('[API] sendMessage falhou:', { operacao: 'ler_conversa', codigo: convError?.code ?? null });
      throw new Error(ERRO_DO_ENVIO.conversa);
    }

    const { data: msgData, error: msgError } = await supabase
      .from('messages')
      .insert({
        conversation_id: conversationId,
        content,
        type: media?.type ?? 'text',
        ...(media ? { media_type: media.type, media_url: media.path } : {}),
        from_type: 'human',
        status: 'processing',
        sent_at: new Date().toISOString(),
        user_id: conversation.user_id,
        tenant_id: tenantId,
      })
      .select('id')
      .single();

    if (msgError || !msgData) {
      console.error('[API] sendMessage falhou:', { operacao: 'inserir_mensagem', codigo: msgError?.code ?? null });
      throw new Error(ERRO_DO_ENVIO.mensagem);
    }

    const { error: sendError } = await supabase
      .from('send_queue')
      .insert({
        conversation_id: conversationId,
        contact_id: conversation.contact_id,
        content,
        from_type: 'human',
        message_type: modelo ? 'template' : (media?.type ?? 'text'),
        ...(media ? { media_url: media.path } : {}),
        ...(modelo ? { metadata: { template: { nome: modelo.nome, idioma: modelo.idioma, variaveis: modelo.variaveis } } } : {}),
        priority: 2,
        message_id: msgData.id,
        user_id: conversation.user_id,
        tenant_id: conversation.tenant_id,
      });

    if (sendError) {
      console.error('[API] sendMessage falhou:', { operacao: 'inserir_send_queue', codigo: sendError.code ?? null });
      throw new Error(ERRO_DO_ENVIO.fila);
    }

    /* DISPARO DO ENVIO — via `send-human-message`, não direto no sender.
     *
     * O que estava aqui era `invoke('whatsapp-sender')`, e não funcionava: o
     * sender exige a service role key (`whatsapp-sender/index.ts:28-30`) e o
     * browser manda o JWT do usuário, então a resposta era 401 antes de o
     * código do sender rodar. A mensagem ficava gravada em `processing` e o
     * item da fila em `pending` para sempre — o lead nunca recebia.
     *
     * O erro também era invisível por dois motivos somados: `functions.invoke`
     * NÃO lança em status != 2xx, devolve `{ data, error }` — então o
     * `try/catch` que envolvia a chamada nunca acendia — e o `error` não era
     * lido. Falha silenciosa completa, com a tela mostrando "enviado".
     *
     * `tenant_id` vai explícito no corpo porque é o primeiro degrau do
     * `resolveTenantContext` (`_shared/auth.ts:115-132`): sem ele, um usuário
     * que pertence a duas empresas leva 400 `tenant_id_required`.
     *
     * LANÇA quando o disparo falha. A linha de `messages` e o item de
     * `send_queue` continuam gravados de propósito: o envio pode ser retomado,
     * e apagar aqui perderia uma mensagem que talvez tenha saído. */
    const disparar = async (): Promise<{ httpStatus: number | null; motivo: string } | null> => {
      const { error: dispatchError } = await supabase.functions.invoke('send-human-message', {
        body: { tenant_id: tenantId, conversation_id: conversationId },
      });
      if (!dispatchError) return null;
      // `error.message` num status != 2xx é sempre "Edge Function returned a
      // non-2xx status code". O motivo real (`conversation_not_found`,
      // `sender_failed` + o status do sender) vem no corpo, via `error.context`.
      const context = (dispatchError as { context?: unknown }).context;
      let httpStatus: number | null = null;
      let corpo: unknown = null;
      if (context instanceof Response) {
        httpStatus = context.status;
        corpo = await context.json().catch(() => null);
      }
      // Codex R7 item 1: só o HTTP e o código, e o código só se for da LISTA
      // FIXA da Edge — nunca o corpo nem o objeto de erro (podem trazer dado).
      const bruto = corpo && typeof corpo === 'object' ? (corpo as Record<string, unknown>).error : null;
      const motivo = typeof bruto === 'string' && CODIGOS_DO_DISPARO.has(bruto) ? bruto : '';
      console.error('[API] send-human-message falhou:', { httpStatus, codigo: motivo || null });
      return { httpStatus, motivo };
    };

    let falha = await disparar();
    // Sessão caiu entre a gravação e o disparo: renova e dispara de novo, UMA vez.
    // Sem renovar, a mensagem fica na fila (já gravada) e sai no próximo disparo.
    if (falha?.httpStatus === 401 && falha.motivo === 'unauthorized') {
      if (!(await sessaoValida())) throw new SessaoExpiradaError(true);
      falha = await disparar();
    }
    if (falha) {
      throw new Error(
        `Mensagem gravada, mas o envio não foi disparado${falha.motivo ? ` (${falha.motivo})` : ''}` +
        `${falha.httpStatus ? ` [HTTP ${falha.httpStatus}]` : ''}`
      );
    }

    return msgData.id;
  },

  updateConversationStatus: async (
    conversationId: string,
    status: 'nina' | 'human' | 'paused'
  ): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('conversations')
      .update({ status })
      .eq('id', conversationId)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'a conversa', '[API] Error updating conversation status:');
  },

  markMessagesAsRead: async (conversationId: string): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const { error } = await supabase
      .from('messages')
      .update({ status: 'read', read_at: new Date().toISOString() })
      .eq('conversation_id', conversationId)
      .eq('tenant_id', tenantId)
      .eq('from_type', 'user')
      .in('status', ['sent', 'delivered']);
    if (error) { console.error('[API] Error marking messages as read:', error); throw error; }
  },

  /** e70: alterna `conversations.marcada_nao_lida_em` pela RPC `marcar_conversa_nao_lida`
   *  (escrita só por ela — sem UPDATE direto). 42501 = sem permissão (viewer, ou agent que
   *  não vê a conversa); outra falha vira a frase fixa, nunca o texto crú. Nunca lança. */
  marcarConversaNaoLida: async (conversationId: string, marcar: boolean): Promise<{ ok: true } | { ok: false; permissao: boolean }> => {
    const { error } = await supabase.rpc('marcar_conversa_nao_lida', { p_conversation_id: conversationId, p_marcar: marcar });
    if (error) {
      console.error('[API] marcarConversaNaoLida falhou:', { code: error.code });
      return { ok: false, permissao: error.code === '42501' };
    }
    return { ok: true };
  },

  /* assignConversation REMOVIDO: gravava responsável em dois UPDATEs sem
     transação e sem validar o membro. Único caminho agora é a RPC
     transfer_conversation, por aqui. */

  /* Transferência de responsável — ESCRITOR ÚNICO (Atendimento e Pipeline).
     A RPC faz numa transação: conversa + TODOS os deals do contato no tenant +
     uma linha em conversation_transfers; o trigger de atribuição notifica.
     Tenant é o ativo (seletor); a RPC prova papel e que a conversa e o membro
     são dele (42501). p_to_member_id é team_members.id, nunca auth.users.id;
     nulo desatribui conversa + deals do contato (log com to_member_id nulo). */
  transferConversation: async (conversationId: string, memberId: string | null, reason?: string): Promise<TransferConversationResult> => {
    const { data, error } = await supabase.rpc('transfer_conversation', {
      p_tenant_id: requireActiveTenantId(),
      p_conversation_id: conversationId,
      // types.ts declara string; a RPC aceita nulo (desatribuir).
      p_to_member_id: memberId as string,
      p_reason: reason,
    });
    if (error) { console.error('[API] Error transferring conversation:', error); throw error; }
    return data as unknown as TransferConversationResult;
  },



  toggleContactBlock: async (contactId: string, blocked: boolean, reason?: string): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('contacts')
      .update({
        is_blocked: blocked,
        blocked_at: blocked ? new Date().toISOString() : null,
        blocked_reason: blocked ? reason : null,
      })
      .eq('id', contactId)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'o contato', '[API] Error toggling contact block:');
  },

  fetchTagDefinitions: async () => {
    const tenantId = getActiveTenantId();
    if (!tenantId) return [];
    const { data, error } = await supabase
      .from('tag_definitions')
      .select('id, key, label, color, category, is_active, created_at, updated_at')
      .eq('tenant_id', tenantId)
      .eq('is_active', true)
      .order('category', { ascending: true });
    if (error) { console.error('[API] Error fetching tag definitions:', error); throw error; }
    return data || [];
  },

  updateContactTags: async (contactId: string, tags: string[]): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('contacts')
      .update({ tags })
      .eq('id', contactId)
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    assertWrote(data, error, 'o contato', '[API] Error updating contact tags:');
  },

  createTagDefinition: async (tag: { key: string; label: string; color: string; category: string }) => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('tag_definitions')
      .insert({
        key: tag.key,
        label: tag.label,
        color: tag.color,
        category: tag.category,
        is_active: true,
        user_id: null,
        tenant_id: tenantId,
      })
      .select('id')
      .single();
    if (error) { console.error('[API] Error creating tag definition:', error); throw error; }
    return data;
  },

  fetchConversationMessages: async (conversationId: string, limit: number = 10): Promise<any[]> => {
    const tenantId = getActiveTenantId();
    if (!tenantId) return [];
    const { data, error } = await supabase
      .from('messages')
      .select('id, content, from_type, type, sent_at, media_url')
      .eq('conversation_id', conversationId)
      .eq('tenant_id', tenantId)
      .order('sent_at', { ascending: false })
      .limit(limit);
    if (error) { console.error('[API] Error fetching conversation messages:', error); return []; }
    return (data || []).reverse();
  },

  /* ============================================================
     META ADS — a conta de anúncios que este tenant aponta.

     COLUNA EXPLÍCITA, nunca `select('*')`. `nina_settings` guarda
     `zapi_token`, `zapi_client_token`, `whatsapp_access_token`,
     `elevenlabs_api_key` e `meta_access_token` na MESMA linha: um `*` aqui
     entregaria os cinco ao bundle do navegador para ler um id de conta.
     Os 4 pontos do front que já fazem isso estão na lista "fora do escopo".
     ============================================================ */

  /** Nomes da empresa ABERTA (cabeçalho de Configurações, "Nome da conexão"
   *  do QR, nome da IA no Atendimento), pela view sem credencial. O `tenantId`
   *  vem de quem chama (a empresa atual do `useTenant`) e o filtro é explícito:
   *  a view devolve as linhas de TODAS as empresas de que a pessoa é membro
   *  (`is_tenant_member`), e a Wolf está em todas (§8 127). Sem linha: nulos. */
  fetchCompanyNames: async (tenantId: string): Promise<{ companyName: string | null; sdrName: string | null }> => {
    const { companyName, sdrName } = await lerConfigPublica(tenantId);
    return { companyName, sdrName };
  },

  /** Fuso da empresa (`nina_settings_public.timezone`), pelo mesmo leitor dos nomes. */
  fetchTenantTimezone: async (tenantId: string): Promise<string | null> => (await lerConfigPublica(tenantId)).timezone,

  /** Depois de gravar nome da empresa, nome da IA ou fuso: a próxima leitura vai ao banco. */
  esquecerConfigDaEmpresa: (): void => esquecerLeituras(),

  /* ---------------- Catálogo (§8 132 parte A, só leitura) -----------------
   * Leitura da empresa ABERTA: `products` pelo RLS de membro e as duas RPCs
   * (`catalog_overview`, `search_products`, ambas INVOKER), sempre com o
   * `tenant_id` explícito. Nomes neutros de propósito: a D31 do front novo
   * importa estas mesmas funções, sem segundo leitor. Escrita do catálogo
   * (fonte, sincronizar) fica para quando um cliente trouxer URL (§8). */
  fetchCatalogOverview: async (): Promise<CatalogOverview> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase.rpc('catalog_overview', { p_tenant_id: tenantId });
    if (error) throw error;
    const r: Record<string, any> = (Array.isArray(data) ? data[0] : data) ?? {};
    return {
      totalActive: Number(r.total_active ?? 0),
      totalInactive: Number(r.total_inactive ?? 0),
      categories: Array.isArray(r.categories) ? r.categories : [],
      lastSyncAt: r.last_sync_at ?? null,
      lastSyncStatus: r.last_sync_status ?? 'never',
      lastSyncError: r.last_sync_error ?? null,
      lastSyncCount: r.last_sync_count == null ? null : Number(r.last_sync_count),
    };
  },

  /** Uma página da lista de produtos (ativos primeiro, depois por nome), com o total. */
  fetchProductsPage: async (page: number): Promise<{ items: CatalogProduct[]; total: number }> => {
    const tenantId = requireActiveTenantId();
    const de = Math.max(0, page) * PRODUCTS_PAGE_SIZE;
    const { data, error, count } = await supabase
      .from('products')
      .select('id, external_id, name, price, price_promotional, category, sku, stock, active', { count: 'exact' })
      .eq('tenant_id', tenantId)
      .order('active', { ascending: false })
      .order('name', { ascending: true })
      .order('id', { ascending: true })
      .range(de, de + PRODUCTS_PAGE_SIZE - 1);
    if (error) throw error;
    return { items: (data ?? []).map(paraProdutoDoCatalogo), total: count ?? 0 };
  },

  /** A mesma busca que a IA faz (`search_products`): só ativos, por semelhança. */
  searchProducts: async (query: string, limit = PRODUCTS_PAGE_SIZE): Promise<CatalogProduct[]> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase.rpc('search_products', { p_tenant_id: tenantId, p_query: query, p_limit: limit });
    if (error) throw error;
    return ((data ?? []) as Record<string, unknown>[]).map((r) => paraProdutoDoCatalogo({ ...r, active: true }));
  },

  /** Dashboard · os números do período numa chamada (`dashboard_resumo`): receita, ganhos,
   *  perdidos, leads, conversão, tempo médio, em andamento, sem responsável, motivos de perda,
   *  receita do mês, meta e recuperados — com a visibilidade de quem olha (agent: a carteira
   *  dele). `dias` = datas locais do período (nulo = todo o período). Substitui ler o pipeline
   *  inteiro para fazer as contas no navegador. RPC fora dos tipos gerados. */
  fetchDashboardResumo: async (tenantId: string, dias: { first: string; last: string } | null): Promise<DashboardResumo> => {
    const { data, error } = await (supabase as any).rpc('dashboard_resumo', {
      p_tenant_id: tenantId, p_from: dias?.first ?? null, p_to: dias?.last ?? null,
    });
    if (error) throw error;
    const r: Record<string, any> = (Array.isArray(data) ? data[0] : data) ?? {};
    return {
      receita: Number(r.receita ?? 0),
      ganhos: Number(r.ganhos ?? 0),
      perdidos: Number(r.perdidos ?? 0),
      leads: Number(r.leads ?? 0),
      conversao: Number(r.conversao ?? 0),
      tempoMedioDias: Number(r.tempo_medio_dias ?? 0),
      emAndamento: Number(r.em_andamento ?? 0),
      semResponsavel: Number(r.sem_responsavel ?? 0),
      motivosPerda: Array.isArray(r.motivos_perda)
        ? r.motivos_perda.map((m: any) => ({ motivo: String(m.motivo ?? ''), n: Number(m.n ?? 0) }))
        : [],
      receitaMes: Number(r.receita_mes ?? 0),
      metaMensal: r.meta_mensal == null ? null : Number(r.meta_mensal),
      recuperados: Number(r.recuperados ?? 0),
    };
  },

  /** Dashboard · "Mais vendidos" (`report_mais_vendidos`): produtos de negócio ganho no
   *  período, no fuso da empresa (`dias` = datas locais do Dashboard, inclusivas; nulo =
   *  todo o período). Empresa explícita: quem mostra marca a leitura com ela
   *  (`daEmpresaAberta`). RPC fora dos tipos gerados: tipada em `MaisVendido`. */
  fetchMaisVendidos: async (tenantId: string, dias: { first: string; last: string } | null, limite = 20): Promise<MaisVendido[]> => {
    const { data, error } = await (supabase as any).rpc('report_mais_vendidos', {
      p_tenant_id: tenantId, p_from: dias?.first ?? null, p_to: dias?.last ?? null, p_limit: limite,
    });
    if (error) throw error;
    return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
      productId: String(r.product_id),
      nome: String(r.nome ?? ''),
      imageUrl: typeof r.image_url === 'string' && r.image_url.trim() !== '' ? r.image_url : null,
      quantidade: Number(r.quantidade ?? 0),
      receita: Number(r.receita ?? 0),
      vendas: Number(r.vendas ?? 0),
    }));
  },

  /* Catálogo pela planilha (§8 132 parte B; contrato: docs/provas/CATALOGO-CSV.md
   * seção 5). Owner/admin: quem tranca é o banco e a Edge (`forbidden`), não a
   * tela. Erro de RPC é lançado como veio; a tela usa `mensagemDoCatalogo`. */

  /** A fonte salva da empresa aberta (só endereço e formato; o segredo do
   *  cabeçalho nunca sai da tabela). Sem fonte = null. */
  fetchCatalogSource: async (): Promise<CatalogSource | null> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('catalog_sources_public')
      .select('source_url, format')
      .eq('tenant_id', tenantId)
      .maybeSingle();
    if (error) throw error;
    return data ? { sourceUrl: data.source_url ?? null, format: data.format ?? null } : null;
  },

  /** Salva o link da planilha publicada como CSV. No CSV não vão `items_path` nem `field_map`. */
  saveCatalogSourceCsv: async (sourceUrl: string): Promise<void> => {
    const tenantId = requireActiveTenantId();
    const { error } = await supabase.rpc('save_catalog_source', {
      p_tenant_id: tenantId,
      p_patch: { source_url: sourceUrl.trim(), format: 'csv' },
    });
    if (error) throw error;
  },

  /** `catalog-sync`: `test` lê e devolve 3 sem gravar; `manual` sincroniza agora.
   *  O resultado (ok ou erro de leitura) vem como a Edge mandou; recusa HTTP
   *  (sem_fonte, conflict, forbidden…) vira `{ ok: false, mensagem }`. Não lança. */
  runCatalogSync: async (trigger: 'test' | 'manual'): Promise<{ ok: true; resultado: CatalogSyncResult } | { ok: false; mensagem: string }> => {
    const tenantId = requireActiveTenantId();
    try {
      const { data, error } = await supabase.functions.invoke<Record<string, unknown>>('catalog-sync', {
        body: { tenant_id: tenantId, trigger },
      });
      if (error) {
        const { codigo, message } = await lerErroDaEdge(error);
        console.error('[API] catalog-sync falhou:', { trigger, codigo });
        return { ok: false, mensagem: mensagemDaSincronizacao(codigo, message) };
      }
      if (!data || typeof data !== 'object') return { ok: false, mensagem: mensagemDaSincronizacao(null) };
      return { ok: true, resultado: paraResultadoDaSincronizacao(data) };
    } catch (e) {
      console.error('[API] catalog-sync falhou:', { trigger, codigo: null });
      return { ok: false, mensagem: mensagemDaSincronizacao(null) };
    }
  },

  /** O catálogo atual em CSV no formato da planilha modelo (ativos e inativos). */
  exportCatalogCsv: async (): Promise<string> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase.rpc('export_catalog_csv', { p_tenant_id: tenantId });
    if (error) throw error;
    return typeof data === 'string' ? data : '';
  },

  /** "Importar com IA" (Edge `catalog-ai-import`, contrato em docs/05-BACKEND.md):
   *  PDF (base64) OU link https → a planilha modelo em CSV (7 colunas + `conferir`)
   *  para conferir e colar. NÃO grava nada. Owner/admin: quem tranca é a Edge
   *  (`has_tenant_role` com o JWT de quem chamou). Recusa vira `{ ok: false, mensagem }`
   *  com a `message` pronta da Edge. Não lança. */
  importarCatalogoComIa: async (entrada: { pdfBase64: string } | { url: string }): Promise<
    | { ok: true; csv: string; itens: number; conferir: number; descartados: number; aviso: string | null }
    | { ok: false; mensagem: string }
  > => {
    const tenantId = requireActiveTenantId();
    const body = 'pdfBase64' in entrada ? { tenant_id: tenantId, pdf_base64: entrada.pdfBase64 } : { tenant_id: tenantId, url: entrada.url.trim() };
    try {
      const { data, error } = await supabase.functions.invoke<Record<string, unknown>>('catalog-ai-import', { body });
      if (error) {
        const { codigo, message } = await lerErroDaEdge(error);
        console.error('[API] catalog-ai-import falhou:', { tipo: 'pdfBase64' in entrada ? 'pdf' : 'link', codigo });
        return { ok: false, mensagem: mensagemDaImportacao(codigo, message) };
      }
      if (!data || data.ok !== true || typeof data.csv !== 'string') return { ok: false, mensagem: mensagemDaImportacao(null) };
      const n = (v: unknown) => (typeof v === 'number' ? v : Number(v ?? 0) || 0);
      return {
        ok: true, csv: data.csv, itens: n(data.itens), conferir: n(data.conferir), descartados: n(data.descartados),
        aviso: typeof data.aviso === 'string' && data.aviso.trim() ? data.aviso : null,
      };
    } catch {
      console.error('[API] catalog-ai-import falhou:', { tipo: 'pdfBase64' in entrada ? 'pdf' : 'link', codigo: null });
      return { ok: false, mensagem: mensagemDaImportacao(null) };
    }
  },

  /** "Importar do site", passo 1 (Edge `catalog-site-import`, `acao: 'descobrir'`;
   *  contrato em docs/provas/CATALOGO-SITE.md). Não grava. Owner/admin: quem tranca é
   *  a Edge. A empresa vai explícita: a leitura em lotes fica presa à empresa em que
   *  começou. Falha vira um código da lista fixa; o log tem só a ação e o código. Não lança. */
  descobrirCatalogoDoSite: async (tenantId: string, url: string): Promise<
    | { ok: true; origem: 'vtex'; total: number; fatias: { fq: string; nome: string; total: number }[] }
    | { ok: true; origem: 'sitemap'; total: number; urls: string[] }
    | { ok: false; codigo: CodigoDoSite }
  > => {
    const r = await chamarCatalogoDoSite({ tenant_id: tenantId, acao: 'descobrir', url });
    if ('codigo' in r) return r;
    const d = r.dados;
    const total = typeof d.total === 'number' ? d.total : 0;
    if (d.origem === 'vtex' && Array.isArray(d.fatias)) {
      const fatias = (d.fatias as Record<string, unknown>[])
        .filter((f) => typeof f?.fq === 'string')
        .map((f) => ({ fq: f.fq as string, nome: typeof f.nome === 'string' ? f.nome : '', total: typeof f.total === 'number' ? f.total : 0 }));
      return { ok: true, origem: 'vtex', total, fatias };
    }
    if (d.origem === 'sitemap' && Array.isArray(d.urls)) {
      return { ok: true, origem: 'sitemap', total, urls: (d.urls as unknown[]).filter((u): u is string => typeof u === 'string') };
    }
    console.error('[API] catalog-site-import falhou:', { acao: 'descobrir', codigo: 'unexpected' });
    return { ok: false, codigo: 'unexpected' };
  },

  /** "Importar do site", passo 2: um lote (VTEX: `fq` + `de`; sitemap: até 10 URLs).
   *  Não grava. Mesmas regras de falha do `descobrirCatalogoDoSite`. */
  lerLoteDoSite: async (tenantId: string, url: string, lote: { fq: string; de: number } | { urls: string[] }): Promise<
    | { ok: true; produtos: ProdutoDoSite[]; proximo: number | null; semProduto: number; bloqueadas: Bloqueadas }
    | { ok: false; codigo: CodigoDoSite }
  > => {
    const r = await chamarCatalogoDoSite({ tenant_id: tenantId, acao: 'ler', url, ...lote });
    if ('codigo' in r) return r;
    const d = r.dados;
    const produtos = (Array.isArray(d.produtos) ? d.produtos : []).map(paraProdutoDoSite).filter((p): p is ProdutoDoSite => p !== null);
    return {
      ok: true, produtos,
      proximo: typeof d.proximo === 'number' ? d.proximo : null,
      // Falha com `motivo` é página bloqueada pelo site (contada em `bloqueadas`); o resto é sem produto.
      semProduto: Array.isArray(d.falhas) ? d.falhas.filter((f) => !(f as { motivo?: unknown } | null)?.motivo).length : 0,
      bloqueadas: paraBloqueadas(d.bloqueadas),
    };
  },

  /** "Importar do site", passo 3: um bloco (até 500) pela RPC `apply_catalog_import`
   *  (DEFINER, owner/admin; não desativa nada, foto vazia não apaga a atual). O
   *  erro P0001 traz o código na `message`: só ele é lido, e só se for da lista
   *  fixa; o log tem só o código. Não lança. */
  salvarBlocoDoSite: async (tenantId: string, itens: ProdutoDoSite[]): Promise<
    { ok: true; inseridos: number; atualizados: number } | { ok: false; codigo: CodigoDoSite }
  > => {
    try {
      const { data, error } = await rpcSemTipo('apply_catalog_import', { p_tenant_id: tenantId, p_itens: itens.map(paraRpc) });
      if (error) {
        const codigo = codigoDoSite((error as { code?: string }).code === 'P0001' ? (error as { message?: string }).message : null);
        console.error('[API] apply_catalog_import falhou:', { codigo });
        return { ok: false, codigo };
      }
      const d = (data ?? {}) as Record<string, unknown>;
      return { ok: true, inseridos: Number(d.inseridos) || 0, atualizados: Number(d.atualizados) || 0 };
    } catch {
      console.error('[API] apply_catalog_import falhou:', { codigo: 'unexpected' });
      return { ok: false, codigo: 'unexpected' };
    }
  },

  /** Leitor ÚNICO das duas colunas de `nina_settings` que o Marketing usa —
   *  consumido pela tela e pelo modal de troca de conta. Uma ida ao banco, duas
   *  colunas nomeadas. O `timezone` está aqui porque `synced_at` tem que ser
   *  exibido no fuso do workspace, nunca no do navegador.
   *
   *  Agora é também a fonte do fuso de `fetchTenantActivities` (o painel de
   *  atividades precisa do limite de dia). Segundo consumidor de propósito:
   *  abrir um segundo leitor de `nina_settings.timezone` seria caminho paralelo
   *  para a mesma coluna. Se um terceiro aparecer, o nome "Marketing" é que está
   *  errado — renomear está na lista "fora do escopo". */
  fetchMarketingSettings: async (): Promise<MarketingSettings> => {
    const tenantId = requireActiveTenantId();
    // Sem `.limit(1)`: duas linhas de settings para o MESMO tenant é defeito de
    // dado, e `maybeSingle()` o transforma em erro. `.limit(1)` escolheria uma
    // sem ordem definida e a tela mentiria calada — o defeito da linha 28 da
    // lista "fora do escopo", em `useCompanySettings`.
    //
    // DUAS FONTES: o `timezone` vem de `nina_settings_public` (qualquer membro
    // lê, 20260927170000). W06: as contas vêm de `tenant_ad_accounts` (fonte
    // única; só as ATIVAS; membro lê pela RLS) — `nina_settings.meta_ad_account_id`
    // foi aposentada. Agent e viewer passam a ver a conta (antes, nulo).
    const [contas, publico] = await Promise.all([
      // Contas também pelo leitor por empresa: o boot chamava esta função 3 vezes.
      // Conectar/desconectar conta esquece (connectMetaAdAccount e afins).
      lerPorEmpresa('tenant_ad_accounts', tenantId, async () => {
        const r = await supabase.from('tenant_ad_accounts').select('ad_account_id')
          .eq('tenant_id', tenantId).is('disconnected_at', null).order('connected_at', { ascending: true });
        if (r.error) throw r.error; // erro não fica guardado
        return r;
      }).catch((e) => { console.error('[API] fetchMarketingSettings falhou:', { leitura: 'tenant_ad_accounts', codigo: (e as { code?: string })?.code ?? null }); throw e; }),
      lerConfigPublica(tenantId).catch((e) => { console.error('[API] fetchMarketingSettings falhou:', { leitura: 'nina_settings_public', codigo: (e as { code?: string })?.code ?? null }); throw e; }),
    ]);
    const adAccountIds = (contas.data ?? []).map((c: { ad_account_id: string }) => c.ad_account_id);
    return {
      adAccountId: adAccountIds[0] ?? null,
      adAccountIds,
      timezone: publico.timezone,
    };
  },

  /** Registra a conta escolhida. NÃO é mais `update` daqui.
   *
   *  O `update` direto gravava só `nina_settings.meta_ad_account_id`, e o
   *  vínculo em `tenant_ad_accounts` era posto à mão por SQL, antes. Com o
   *  travamento, as duas escritas passaram a ter que acontecer JUNTAS — e duas
   *  chamadas do supabase-js são duas transações em autocommit: falhando a
   *  segunda, o tenant ficaria apontando para uma conta SEM vínculo, que é
   *  exatamente o estado em que a `meta-ads-sync` responde 403 e a tela fica
   *  vazia com o travamento já gasto. A RPC faz as duas no mesmo BEGIN, e o
   *  `WHERE meta_ad_account_id IS NULL` do UPDATE dela é o teste E a trava na
   *  mesma instrução — é o que fecha o TOCTOU de dois cliques simultâneos.
   *
   *  UNIÃO, não `throw`, pela mesma razão do `fetchMetaAdAccounts`: cada erro
   *  pede uma frase diferente, e um deles — `ad_account_already_set` — NÃO é
   *  falha. É o segundo clique encontrando a porta já fechada, e a tela tem que
   *  poder dizer isso sem pintar de vermelho. */
  updateMetaAdAccountId: async (accountId: string): Promise<MetaClaimResult> => {
    const tenantId = requireActiveTenantId();

    // W06: a `claim_meta_ad_account` saiu da API (cliente não escolhe mais a
    // conta). Este caminho, usado pela tela antiga, passa a ser o "conectar" da
    // equipe Wolf: para quem não é da Wolf a RPC recusa com `forbidden`.
    const { data, error } = await supabase.rpc('connect_meta_ad_account', {
      p_tenant_id: tenantId,
      p_ad_account_id: accountId,
    });
    esquecerLeituras();

    if (error) {
      // `code` é o SQLSTATE (PT400/PT403/PT404/PT409) e `message` é o nome que
      // a RPC levantou. Leio o NOME, não o status: PT400 cobre duas causas
      // diferentes (`ad_account_id_invalid` e `tenant_id_missing`), e o status
      // sozinho as juntaria.
      const nome = typeof error.message === 'string' ? error.message.trim() : '';
      const CONHECIDOS: MetaClaimErrorCode[] = [
        'ad_account_already_set',
        'forbidden',
        'ad_account_id_invalid',
        'tenant_id_missing',
        'tenant_settings_not_found',
      ];
      const code = (CONHECIDOS as string[]).includes(nome)
        ? (nome as MetaClaimErrorCode)
        : 'desconhecido';
      // `ad_account_already_set` sai como `warn`: é fluxo esperado, e um
      // `error` no console mandaria alguém investigar o que não quebrou.
      const log = code === 'ad_account_already_set' ? console.warn : console.error;
      log('[API] claim_meta_ad_account:', { sqlstate: error.code, code, detalhe: error.details });
      return { status: 'erro', code, message: nome };
    }

    // A RPC devolve o que FICOU gravado, não o que foi pedido. Divergir aqui
    // significaria que a linha do tenant tem outra conta — e seguir em frente
    // faria a tela anunciar uma conta que a sync não vai ler.
    const gravado = typeof data === 'string' ? data : '';
    if (gravado !== accountId) {
      console.error('[API] claim_meta_ad_account devolveu conta diferente da escolhida:', {
        escolhida: accountId,
        gravada: gravado || '(vazio)',
      });
      return { status: 'erro', code: 'divergencia', message: gravado };
    }
    // A SYNC DISPARA AQUI, E SEM `await` DE PROPOSITO.
    //
    // Ate hoje escolher a conta não iniciava nada: a `meta-ads-sync` não tinha
    // invocador — nem cron, nem botão — e quem rodava era uma pessoa com o
    // `scripts/sync-meta.sh`. A tela ficava vazia até alguém lembrar.
    //
    // Sem `await` porque uma sync completa fala com a Graph em cinco janelas e
    // demora; esperá-la aqui deixaria o modal preso. E porque o claim JÁ ESTÁ
    // COMMITADO — a conta é do tenant a partir do `RETURNING` da RPC. Falha da
    // sync não pode desfazer isso nem virar erro de escolha da conta: são dois
    // fatos diferentes, e juntá-los faria a tela dizer "não consegui salvar a
    // conta" quando a conta está salva.
    //
    // O `.catch` existe porque promessa solta que rejeita vira unhandled
    // rejection no console do navegador, sem dono.
    api.syncMetaAds().then(
      (r) => console.info('[API] sync pós-claim:', r.status, r.status === 'erro' ? r.code : ''),
      (e) => console.error('[API] sync pós-claim falhou fora do contrato:', e),
    );

    return { status: 'ok', accountId: gravado };
  },

  /**
   * Dispara a `meta-ads-sync` para a empresa ATIVA.
   *
   * PORTA DE JWT. A function tem duas: `service_role` (o `sync-meta.sh` e o
   * cron) e JWT de usuário, que é esta. O `tenant_id` vai no corpo como
   * SELETOR; a function prova com o JWT que quem chama é owner/admin dele
   * (403 `forbidden`). Sem tenant válido: 400 `tenant_id_invalido`.
   *
   * NÃO LANÇA. Os desfechos são resposta, não exceção, porque cada um pede
   * uma frase diferente na tela e um `throw` os igualaria.
   */
  syncMetaAds: async (adAccountId?: string): Promise<MetaSyncResult> => {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { status: 'erro', code: 'tenant_id_invalido', detail: 'nenhuma empresa ativa' };
    // W06: sem `adAccountId`, a function sincroniza TODAS as contas ativas da
    // empresa (com uma só, o corpo é o de antes; com várias, `{ok, contas,
    // remaining}`); com ele, só aquela conta.
    const { data, error } = await supabase.functions.invoke('meta-ads-sync', {
      body: adAccountId ? { tenant_id: tenantId, ad_account_id: adAccountId } : { tenant_id: tenantId },
    });

    if (!error) return { status: 'ok', resumo: data };

    // `functions.invoke` devolve o corpo do erro dentro de `context`, não em
    // `data` — sem isto, um 429 da guarda de intervalo chega como "non-2xx"
    // genérico e a tela não sabe dizer "tente daqui a pouco".
    let code = 'desconhecido';
    let detail = '';
    try {
      const corpo = await (error as { context?: Response }).context?.clone().json();
      if (corpo && typeof corpo.error === 'string') code = corpo.error;
      if (corpo && typeof corpo.detail === 'string') detail = corpo.detail;
    } catch {
      // Corpo ilegível: fica `desconhecido`, que é honesto. Não inventamos
      // motivo a partir do status.
    }

    if (code === 'sync_muito_recente') {
      console.warn('[API] meta-ads-sync recusada pela guarda de intervalo:', detail);
    } else {
      console.error('[API] meta-ads-sync falhou:', { code, detail });
    }
    return { status: 'erro', code, detail };
  },

  /** Lista as contas de anúncio visíveis pelo token da Meta.
   *
   *  JWT do usuário logado, sempre: a function RECUSA `service_role` de
   *  propósito (`meta-list-adaccounts/index.ts:75-79`) e confere
   *  `is_tenant_member` sobre o `tenant_id` do CORPO — por isso o tenant ativo
   *  vai explícito, e não implícito no JWT.
   *
   *  Devolve união em vez de lançar: cada código de erro pede uma frase
   *  diferente na tela, e um `Error` já formatado apagaria a distinção. */
  fetchMetaAdAccounts: async (): Promise<MetaAdAccountsResult> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase.functions.invoke<unknown>('meta-list-adaccounts', {
      body: { tenant_id: tenantId },
    });

    if (error) {
      const context = (error as { context?: unknown }).context;
      let httpStatus: number | null = null;
      let corpo: unknown = null;
      if (context instanceof Response) {
        httpStatus = context.status;
        corpo = await context.json().catch(() => null);
      }

      // 409 `account_locked` NÃO é erro: é "este tenant já escolheu, e a
      // listagem não existe mais para ele" (meta-list-adaccounts:184-190). Sai
      // ANTES do galho de erro de propósito — deixá-lo cair em `desconhecido`
      // faria a tela mandar o operador olhar o console por causa do
      // funcionamento normal do travamento.
      const nome = (corpo && typeof corpo === 'object')
        ? (corpo as Record<string, unknown>).error
        : undefined;
      if (httpStatus === 409 && nome === 'account_locked') {
        console.warn('[API] meta-list-adaccounts: conta já definida para este tenant — listagem travada');
        return { status: 'travada' };
      }

      const code = readMetaErrorCode(corpo);
      console.error('[API] meta-list-adaccounts falhou:', { httpStatus, code, error });
      return { status: 'erro', code, httpStatus };
    }

    const page = parseMetaAdAccountsPage(data);
    if (!page) {
      console.error('[API] meta-list-adaccounts: 200 fora do contrato', data);
      return { status: 'erro', code: 'contrato_invalido', httpStatus: 200 };
    }
    return { status: 'ok', page };
  },

  /* ------------------------------------------------------------------
     W06 · contas de anúncio da empresa (`tenant_ad_accounts`, fonte única).
     Ler: qualquer membro (RLS). Conectar/desconectar: SÓ a equipe Wolf — a
     tranca é a RPC (`is_platform_admin()`), não esconder o botão.
     ------------------------------------------------------------------ */

  /** Contas da empresa ativa, ativas primeiro; `incluirDesconectadas` traz o histórico. */
  fetchTenantMetaAdAccounts: async (incluirDesconectadas = false): Promise<MetaAdAccountLink[]> => {
    const tenantId = requireActiveTenantId();
    let q = supabase.from('tenant_ad_accounts')
      .select('ad_account_id, connected_at, disconnected_at')
      .eq('tenant_id', tenantId);
    if (!incluirDesconectadas) q = q.is('disconnected_at', null);
    const { data, error } = await q.order('connected_at', { ascending: true });
    if (error) { console.error('[API] tenant_ad_accounts:', { code: error.code }); throw error; }
    return ((data ?? []) as Array<{ ad_account_id: string; connected_at: string; disconnected_at: string | null }>)
      .map((c) => ({ adAccountId: c.ad_account_id, connectedAt: c.connected_at, disconnectedAt: c.disconnected_at }))
      .sort((a, b) => Number(a.disconnectedAt !== null) - Number(b.disconnectedAt !== null));
  },

  /** Equipe Wolf: conecta (ou reconecta) uma conta na empresa ativa. */
  connectMetaAdAccount: async (adAccountId: string): Promise<MetaAccountChangeResult> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase.rpc('connect_meta_ad_account', { p_tenant_id: tenantId, p_ad_account_id: adAccountId });
    esquecerLeituras();
    if (error) return erroDeContaMeta('connect_meta_ad_account', error);
    return { status: 'ok', accountId: String(data ?? '') };
  },

  /** Equipe Wolf: desconecta uma conta da empresa ativa. Campanhas e insights dela ficam (escondidos da visão padrão). */
  disconnectMetaAdAccount: async (adAccountId: string): Promise<MetaAccountChangeResult> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase.rpc('disconnect_meta_ad_account', { p_tenant_id: tenantId, p_ad_account_id: adAccountId });
    esquecerLeituras();
    if (error) return erroDeContaMeta('disconnect_meta_ad_account', error);
    return { status: 'ok', accountId: String(data ?? '') };
  },

  /* ------------------------------------------------------------------
     As duas leituras da tela de Marketing.

     FILTRO PELA CONTA, além do tenant: a sync NUNCA deleta e a conta faz parte
     da chave do upsert (`meta-ads-sync/index.ts:18-21`). Trocar a conta do
     tenant deixa as linhas da conta anterior na tabela, com `synced_at` velho —
     sem este `.eq('ad_account_id', …)` a tela somaria dois conjuntos de
     campanhas como se fossem um, sem erro e sem sinal.

     `.eq('tenant_id', …)` continua explícito mesmo com a RLS filtrando: é o
     invariante do projeto, e a UNIQUE composta que começa em `tenant_id` é o
     índice que serve esta query.
     ------------------------------------------------------------------ */

  fetchMetaCampaigns: async (adAccountId: string): Promise<MetaCampaign[]> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('meta_campaigns')
      // `leads` VOLTOU porque a coluna existe: migration 20260831140000,
      // aplicada e verificada no banco de construção em 31/08, com as 15
      // campanhas da conta Cliente F gravadas pela meta-ads-sync.
      //
      // O QUE ACONTECEU ANTES, e que não pode se repetir: esta linha nomeou
      // `leads` enquanto a coluna ainda não existia, e o PostgREST respondeu 400
      // (`column meta_campaigns.leads does not exist`) — coluna inexistente não
      // degrada para NULL, ela DERRUBA a leitura inteira, e a tela de Marketing
      // foi para a faixa vermelha com zero campanhas e zero anúncios. O `tsc`
      // não pegou porque `src/integrations/supabase/types.ts` já declarava a
      // coluna: o arquivo gerado estava ADIANTE do banco, e é ele que tipa o
      // `select`. A ordem é migration aplicada -> tipo gerado -> `select`, e
      // nunca ao contrário.
      .select('id, campaign_id, name, objective, status, effective_status, daily_budget, spend, impressions, clicks, leads, insights_date_start, insights_date_stop, synced_at')
      .eq('tenant_id', tenantId)
      .eq('ad_account_id', metaAccountPath(adAccountId))
      .order('spend', { ascending: false, nullsFirst: false });
    if (error) { console.error('[API] Error fetching meta_campaigns:', error); throw error; }

    return (data || []).map((row) => ({
      id: row.id,
      campaignId: row.campaign_id,
      name: row.name,
      objective: row.objective,
      status: row.status,
      effectiveStatus: row.effective_status,
      dailyBudget: row.daily_budget,
      spend: row.spend,
      impressions: row.impressions,
      clicks: row.clicks,
      // `leads` passa CRU, sem virar 0: NULL aqui é "não houve insight na
      // janela", o mesmo estado de spend/impressions/clicks, e 0 é "houve
      // insight e nenhum lead". Medido nas 15 campanhas da Cliente F: 12 sem
      // insight (NULL), 1 com insight e zero lead (CP01), 2 com lead.
      leads: row.leads,
      // CTR, CPC e CPL são derivados AQUI, uma vez, e não na marcação: divisor
      // zero ou nulo devolve `null`, que a tela mostra como "—". Um `0` no
      // lugar seria afirmar que houve zero cliques em impressões que não
      // existiram — métrica que o dado não sustenta.
      ctr: row.impressions && row.impressions > 0 && row.clicks !== null
        ? (row.clicks / row.impressions) * 100
        : null,
      cpc: row.clicks && row.clicks > 0 && row.spend !== null
        ? row.spend / row.clicks
        : null,
      // CPL DERIVADO, NÃO GRAVADO. A medição de 31/08 na conta Cliente F fechou a
      // questão: `cost_per_action_type[lead]` da Meta é gasto ÷ leads até a
      // quarta casa — CP10, spend 1807.47 e 36 leads, deu 50.2075 nos dois
      // caminhos. Sendo o mesmo número, guardá-lo criaria um terceiro escritor
      // da mesma verdade, e é assim que duas colunas da mesma linha passam a
      // discordar. Mesma forma de `cpc`: divisor 0 ou NULL devolve `null`.
      cpl: row.leads && row.leads > 0 && row.spend !== null
        ? row.spend / row.leads
        : null,
      insightsDateStart: row.insights_date_start,
      insightsDateStop: row.insights_date_stop,
      syncedAt: row.synced_at,
    }));
  },

  fetchMetaAds: async (adAccountId: string): Promise<MetaAd[]> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase
      .from('meta_ads')
      .select('id, ad_id, campaign_id, name, status, effective_status, creative_id, thumbnail_url, synced_at, format, video_id')
      .eq('tenant_id', tenantId)
      .eq('ad_account_id', metaAccountPath(adAccountId))
      .order('name', { ascending: true, nullsFirst: false });
    if (error) { console.error('[API] Error fetching meta_ads:', error); throw error; }

    return (data || []).map((row) => ({
      id: row.id,
      adId: row.ad_id,
      campaignId: row.campaign_id,
      name: row.name,
      status: row.status,
      effectiveStatus: row.effective_status,
      creativeId: row.creative_id,
      thumbnailUrl: row.thumbnail_url,
      syncedAt: row.synced_at,
      // CHECK meta_ads_format_check (20260926180100) fecha em image|video|other.
      format: row.format as MetaAd['format'],
      videoId: row.video_id,
    }));
  },

  /* ------------------------------------------------------------------
     AS SEIS JANELAS DA CONTA — totais E lista por campanha.

     UMA CHAMADA POR TABELA, NÃO UMA POR JANELA: `last_14d − last_7d` é a
     variação vs. período anterior, e as duas parcelas têm que vir da MESMA
     leitura. Duas chamadas podem cair em lados diferentes de uma rodada da
     sync, e o delta sai de dois estados do banco — errado sem erro nenhum.

     A SEGUNDA LEITURA É DE IDENTIDADE, NÃO DE MÉTRICA. `meta_campaign_window_
     insights` não tem nome, status nem objetivo — e não vai ter, porque eles
     têm dono único em `meta_campaigns` (`meta-ads-sync/index.ts:921-923`). O
     casamento é por `campaign_id`, em memória, e o `select` da identidade
     nomeia SÓ colunas de identidade: é o que impede o `spend` de 30 dias
     daquela tabela de vazar para uma janela de 7. Ver
     `MetaCampaignWindowCampaign`.

     AS DUAS VÃO EM PARALELO e não em sequência: são independentes, e
     sequenciá-las dobraria a latência da tela sem comprar nada. `Promise.all`
     rejeita na primeira, que aqui é o certo — sem identidade não há card, sem
     janela não há número, e as duas falham pelo mesmo motivo (RLS, conta,
     rede). Quem chama já trata a exceção.

     O filtro por conta vale nas duas pela mesma razão de `fetchMetaCampaigns`
     (`api.ts:3928`): a conta está na chave do upsert, a sync não deleta, e sem
     ele a soma junta duas contas num total que não é de conta nenhuma.

     Volume é limitado pela chave do upsert — (tenant, conta, campanha, janela)
     —, então é campanhas × 6, não uma linha por rodada. As 15 campanhas da
     Cliente F dão 90. Não pagina de propósito: paginar aqui esconderia o dia em
     que esse número passar do teto do PostgREST. É a mesma conta que a dívida
     da view (`20260831160000:68-71`) vai reabrir quando uma conta pesar.
     ------------------------------------------------------------------ */

  fetchMetaCampaignWindow: async (adAccountId: string): Promise<MetaCampaignWindows> => {
    const tenantId = requireActiveTenantId();
    const accountPath = metaAccountPath(adAccountId);

    const [janelaRes, identidadeRes] = await Promise.all([
      supabase
        .from('meta_campaign_window_insights')
        .select('campaign_id, date_preset, spend, impressions, clicks, leads, conversas_iniciadas, reach, frequency, date_start, date_stop, synced_at')
        .eq('tenant_id', tenantId)
        .eq('ad_account_id', accountPath),
      /* SÓ IDENTIDADE. Nenhuma coluna de métrica aqui, nem `spend`, nem as
         datas de insight: elas são do `last_30d` aninhado e não têm o que
         fazer numa janela de 7 dias. `campaign_id` é a chave da junção — o
         `id` uuid é da linha e não casa nada. */
      supabase
        .from('meta_campaigns')
        .select('campaign_id, name, objective, status, effective_status')
        .eq('tenant_id', tenantId)
        .eq('ad_account_id', accountPath),
    ]);

    if (janelaRes.error) {
      console.error('[API] Error fetching meta_campaign_window_insights:', janelaRes.error);
      throw janelaRes.error;
    }
    if (identidadeRes.error) {
      console.error('[API] Error fetching meta_campaigns (identidade da janela):', identidadeRes.error);
      throw identidadeRes.error;
    }

    const data = janelaRes.data;
    type Linha = NonNullable<typeof data>[number];

    /* Identidade por `campaign_id`. Campanha repetida na tabela não existe —
       a UNIQUE (tenant, conta, campanha) garante —, então o `Map` não perde
       linha. */
    const identidade = new Map(
      (identidadeRes.data || []).map((c) => [c.campaign_id, c] as const),
    );

    // 1. AGRUPA POR JANELA. Preset fora do `CHECK` vigente não entra em grupo
    //    nenhum: é linha de contrato antigo, e somá-la seria pior que ignorá-la.
    const porJanela = new Map<MetaWindowPreset, Linha[]>();
    for (const linha of data || []) {
      const preset = linha.date_preset as MetaWindowPreset;
      if (!(META_WINDOW_PRESETS as readonly string[]).includes(linha.date_preset)) continue;
      const grupo = porJanela.get(preset);
      if (grupo) grupo.push(linha);
      else porJanela.set(preset, [linha]);
    }

    const janelas: MetaCampaignWindows = {};

    for (const [preset, linhas] of porJanela) {
      /* 2. LINHA CORRENTE, POR JANELA. O máximo é calculado DENTRO do grupo,
            nunca sobre a tabela toda: uma janela que falhou na última rodada
            tem carimbo mais velho, e um máximo global descartaria ela inteira
            — a tela perderia a janela em vez de mostrá-la com a idade que tem.

            Compara em milissegundos e não como texto porque `timestamptz`
            chega do PostgREST com o offset embutido; duas grafias do mesmo
            instante ordenam errado em comparação de string. */
      const carimbos = linhas.map((l) => Date.parse(l.synced_at));
      const corrente = Math.max(...carimbos);
      const atuais = linhas.filter((_, i) => carimbos[i] === corrente);
      if (atuais.length === 0) continue;

      /* 3. SOMA das aditivas. Começa em `null` e só vira número quando alguma
            linha traz valor: janela em que o campo veio NULL em todas as
            campanhas correntes sai `null` (ausência de leitura), e não `0`. */
      const somar = (campo: 'spend' | 'impressions' | 'clicks' | 'leads'): number | null => {
        let total: number | null = null;
        for (const linha of atuais) {
          const valor = linha[campo];
          if (valor === null) continue;
          total = (total ?? 0) + valor;
        }
        return total;
      };

      // `date` chega como 'YYYY-MM-DD', que ordena certo como texto — ao
      // contrário do `synced_at` acima.
      const extremo = (campo: 'date_start' | 'date_stop', lado: 'min' | 'max'): string | null => {
        const valores = atuais.map((l) => l[campo]).filter((v): v is string => v !== null);
        if (valores.length === 0) return null;
        return valores.reduce((a, b) => (lado === 'min' ? (b < a ? b : a) : (b > a ? b : a)));
      };

      const spend = somar('spend');
      const impressions = somar('impressions');
      const clicks = somar('clicks');
      const leads = somar('leads');

      /* 4. AS TRÊS RAZÕES, uma função só. Mesma regra de divisor de
            `fetchMetaCampaigns` (`api.ts:3982`): divisor 0 ou NULL devolve
            `null`, que a tela mostra como "—". Vira função porque agora são
            DOIS lugares que as calculam — o total e cada campanha — e duas
            cópias da mesma conta é como os dois números da tela passam a
            discordar por um arredondamento. */
      const razao = (
        numerador: number | null,
        divisor: number | null,
        fator = 1,
      ): number | null =>
        divisor !== null && divisor > 0 && numerador !== null
          ? (numerador / divisor) * fator
          : null;

      /* 5. A LISTA POR CAMPANHA — a conta INTEIRA, não só quem veiculou.

            A UNIÃO DAS DUAS TABELAS, e cada lado entra por um motivo próprio:

              * campanha da conta SEM linha corrente nesta janela entra com as
                métricas em `null` e `ranInWindow: false`. Ela PRECISA estar na
                lista: é ela que alimenta o "mostrar N pausadas ou sem dado" da
                tela. Deixá-la de fora faria a campanha sumir do Marketing ao
                trocar de período, em vez de cair atrás do botão.
              * campanha com linha corrente e SEM identidade entra com nome
                nulo e `ranInWindow: true`. Acontece de verdade: `/campaigns`
                trunca em 250 (MAX_PAGES × PAGE_LIMIT_CAMPAIGNS) e `/insights`
                não, então uma conta grande tem insight de campanha que não
                está em `meta_campaigns`. Descartá-la faria a soma das
                campanhas não bater com o total da janela, sem sinal nenhum.

            A soma de `spend` das que têm `ranInWindow: true` é EXATAMENTE o
            `spend` do total acima — as duas saem do mesmo `atuais`. É a
            invariante que a prova desta mudança confere. */
      const correntePorCampanha = new Map(atuais.map((l) => [l.campaign_id, l] as const));
      const idsDaJanela = [...new Set([...identidade.keys(), ...correntePorCampanha.keys()])];

      const campaigns = idsDaJanela
        // Ordem ESTÁVEL por `campaign_id`: sem `order by` o PostgREST não
        // promete ordem, e lista que muda de ordem entre dois carregamentos
        // faz a tela remontar sem nada ter mudado. Quem exibe reordena como
        // quiser — o contrato aqui é só ser determinístico.
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .map((campaignId) => {
          const ident = identidade.get(campaignId);
          const linha = correntePorCampanha.get(campaignId);

          const cSpend = linha?.spend ?? null;
          const cImpressions = linha?.impressions ?? null;
          const cClicks = linha?.clicks ?? null;
          const cLeads = linha?.leads ?? null;

          return {
            campaignId,
            name: ident?.name ?? null,
            objective: ident?.objective ?? null,
            status: ident?.status ?? null,
            effectiveStatus: ident?.effective_status ?? null,
            // `linha` ausente = estado 1 do COMMENT da tabela. Tudo `null`
            // abaixo, e NUNCA `0` — o `?? null` acima é o que garante isso.
            ranInWindow: linha !== undefined,
            spend: cSpend,
            impressions: cImpressions,
            clicks: cClicks,
            leads: cLeads,
            conversasIniciadas: linha?.conversas_iniciadas ?? null,
            reach: linha?.reach ?? null,
            frequency: linha?.frequency ?? null,
            ctr: razao(cClicks, cImpressions, 100),
            cpc: razao(cSpend, cClicks),
            cpl: razao(cSpend, cLeads),
            dateStart: linha?.date_start ?? null,
            dateStop: linha?.date_stop ?? null,
          };
        });

      janelas[preset] = {
        preset,
        spend,
        impressions,
        clicks,
        leads,
        ctr: razao(clicks, impressions, 100),
        cpc: razao(spend, clicks),
        cpl: razao(spend, leads),
        dateStart: extremo('date_start', 'min'),
        dateStop: extremo('date_stop', 'max'),
        syncedAt: new Date(corrente).toISOString(),
        campaigns,
      };
    }

    return janelas;
  },

  /**
   * Reinício de histórico de um contato — TUDO acontece dentro da RPC
   * `reiniciar_historico_do_contato`, que apaga mensagens, conversas, filas e a
   * memória da IA e devolve o card ao primeiro estágio na MESMA transação.
   * O front não faz nenhum delete: um delete parcial pelo browser deixaria o
   * contato num estado que ninguém consegue descrever. Permissão é do banco
   * (owner/admin); `42501` sobe para a tela dizer a frase certa.
   */
  reiniciarHistoricoDoContato: async (
    contactId: string
  ): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; code: string; message: string }> => {
    // Cast pontual: `reiniciar_historico_do_contato` ainda não está em
    // `types.ts` porque a regeneração exige `SUPABASE_ACCESS_TOKEN`, que não
    // existe neste ambiente. Ao rodar
    // `supabase gen types typescript --linked > src/integrations/supabase/types.ts`
    // o cast pode cair.
    const { data, error } = await (supabase as any).rpc('reiniciar_historico_do_contato', {
      _contact_id: contactId,
    });

    if (error) {
      console.error('[API] reiniciar_historico_do_contato:', { sqlstate: error.code, message: error.message });
      return { ok: false, code: error.code ?? 'desconhecido', message: error.message ?? '' };
    }

    return { ok: true, data: (data ?? {}) as Record<string, unknown> };
  },
  /* ---------- D17 · onboarding Passo 1 ---------- */

  /** Cria/garante a instância Evolution e devolve o QR (data URL). Já conectado: sem QR. */
  whatsappStart: async (): Promise<
    | { ok: true; status: 'connecting'; qr: string }
    | { ok: true; status: 'connected'; phone: string | null }
    | OnboardingFalha
  > => semLancar('whatsappStart', async () => {
    const r = await chamarWhatsappConnect({ action: 'start' });
    if ('error' in r) return r;
    if (r.dados.status === 'connected') return { ok: true, status: 'connected', phone: textoOuNull(r.dados.phone) };
    const qr = textoOuNull(r.dados.qr_base64);
    return qr ? { ok: true, status: 'connecting', qr } : { ok: false, error: 'unknown' };
  }),

  /** Código de pareamento para digitar no celular. `phone` com DDD, em qualquer formato. */
  whatsappPairingCode: async (phone: string): Promise<
    | { ok: true; status: 'connecting'; code: string }
    | { ok: true; status: 'connected'; phone: string | null }
    | OnboardingFalha
  > => semLancar('whatsappPairingCode', async () => {
    const r = await chamarWhatsappConnect({ action: 'pairing_code', phone });
    if ('error' in r) return r;
    if (r.dados.status === 'connected') return { ok: true, status: 'connected', phone: textoOuNull(r.dados.phone) };
    const code = textoOuNull(r.dados.code);
    return code ? { ok: true, status: 'connecting', code } : { ok: false, error: 'unknown' };
  }),

  /** Estado ao vivo na Evolution (o mesmo valor fica em `whatsapp_connection_status`).
   *  `comQr: true` é o poll da tela do QR: devolve QR novo e recria a instância
   *  ausente. Sem ele, nunca recria nem devolve QR. */
  whatsappStatus: async (opcoes: { comQr?: boolean } = {}): Promise<
    | { ok: true; status: WhatsappConnectionStatus; phone?: string; qr?: string }
    | OnboardingFalha
  > => semLancar('whatsappStatus', async () => {
    const r = await chamarWhatsappConnect({ action: 'status', com_qr: opcoes.comQr === true });
    if ('error' in r) return r;
    const status = comoStatus(r.dados.status);
    if (!status) return { ok: false, error: 'unknown' };
    const phone = textoOuNull(r.dados.phone);
    const qr = textoOuNull(r.dados.qr_base64);
    return { ok: true, status, ...(phone ? { phone } : {}), ...(qr ? { qr } : {}) };
  }),

  /** Testa credenciais Z-API ANTES de salvar (não grava nada). A recusa da Z-API
   *  chega como `invalid_input`, com o texto dela em `message`. */
  validateZapi: async (c: { instance: string; token: string; clientToken: string; phone: string }): Promise<
    { ok: true } | OnboardingFalha
  > => semLancar('validateZapi', async () => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase.functions.invoke<unknown>('validate-setup', {
      body: { tenant_id: tenantId, provider: 'zapi', credentials: c },
    });
    if (error) {
      const { codigo, message } = await lerErroDaEdge(error);
      console.error('[API] validate-setup (zapi) falhou:', { codigo });
      if (codigo === 'zapi_refused') return { ok: false, error: 'invalid_input', message };
      return { ok: false, error: paraOnboardingErro(codigo) };
    }
    return (data as { ok?: unknown } | null)?.ok === true ? { ok: true } : { ok: false, error: 'unknown' };
  }),

  /** Onde a empresa ativa está no onboarding. Duas leituras, as duas por tenant. */
  fetchOnboardingState: async (): Promise<
    | { ok: true; onboardingCompletedAt: string | null; whatsappStatus: WhatsappConnectionStatus }
    | OnboardingFalha
  > => semLancar('fetchOnboardingState', async () => {
    const tenantId = requireActiveTenantId();
    const [t, n] = await Promise.all([
      supabase.from('tenants').select('onboarding_completed_at').eq('id', tenantId).maybeSingle(),
      supabase.from('nina_settings_public').select('whatsapp_connection_status').eq('tenant_id', tenantId).maybeSingle(),
    ]);
    if (t.error || n.error || !t.data) {
      console.error('[API] fetchOnboardingState falhou:', { tenants: t.error, nina_settings_public: n.error });
      return { ok: false, error: 'unknown' };
    }
    return {
      ok: true,
      onboardingCompletedAt: t.data.onboarding_completed_at,
      // Sem linha em nina_settings ainda: nada conectado.
      whatsappStatus: comoStatus(n.data?.whatsapp_connection_status) ?? 'disconnected',
    };
  }),
  /* ---------- D17.2 · onboarding Passo 2 (Sua IA) ---------- */

  /** O que já está salvo do Passo 2. Perfil vazio ({}) → campos vazios e os padrões. */
  fetchAgentStep: async (): Promise<{ ok: true; form: AgentStepForm } | PassoFalha> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase.from('nina_settings_public')
      .select('company_name, sdr_name, agent_profile').eq('tenant_id', tenantId).maybeSingle();
    if (error) {
      console.error('[API] fetchAgentStep falhou:', error);
      return { ok: false, error: 'unknown' };
    }
    const perfil = (data?.agent_profile && typeof data.agent_profile === 'object' ? data.agent_profile : {}) as Record<string, unknown>;
    const tom = texto(perfil.tone);
    const acao = texto(perfil.conversion_action);
    return {
      ok: true,
      form: {
        companyName: data?.company_name ?? '',
        aiName: data?.sdr_name ?? '',
        role: texto(perfil.role),
        products: texto(perfil.products),
        differentials: texto(perfil.differentials),
        conversionAction: (Object.hasOwn(ROTULO_ACAO, acao) ? acao : 'passar_para_equipe') as AcaoDeCompra,
        tone: (Object.hasOwn(ROTULO_TOM, tom) ? tom : 'consultivo') as TomDeVoz,
        personality: texto(perfil.personality),
        neverSay: texto(perfil.never_say),
      },
    };
  },

  /** Lê o playbook (Edge `extract-playbook`); NÃO grava nada. Campo que o
   *  playbook não tinha volta em `missing`; deduzido, em `inferred`. */
  readPlaybook: async (playbook: string): Promise<
    | {
        ok: true;
        fields: Partial<Record<'companyName' | 'aiName' | 'role' | 'products' | 'differentials' | 'conversionAction' | 'tone' | 'personality' | 'neverSay', string>>;
        missing: string[];
        inferred: string[];
        qualificationQuestions: string[];
      }
    | PassoFalha
  > => {
    const tenantId = requireActiveTenantId();
    if (playbook.trim().length < 100) return { ok: false, error: 'invalid_input', message: 'Cole o playbook inteiro (mínimo 100 caracteres).' };
    const { data, error } = await supabase.functions.invoke<unknown>('extract-playbook', {
      body: { tenant_id: tenantId, playbook },
      timeout: TETO_IA_MS,
    });
    if (error) {
      if (ehTimeout(error)) return { ok: false, error: 'timeout' };
      const { codigo } = await lerErroDaEdge(error);
      console.error('[API] extract-playbook falhou:', { codigo });
      return { ok: false, error: codigo === 'forbidden' ? 'forbidden' : 'unknown' };
    }
    const corpo = (data ?? {}) as Record<string, unknown>;
    const f = (corpo.fields ?? {}) as Record<string, unknown>;
    // Nomes da Edge → nomes do formulário. Tom e ação vêm em texto livre:
    // o front escolhe o cartão; aqui só passa o texto.
    const mapa: Record<string, string> = {
      company_name: 'companyName', sdr_name: 'aiName', role: 'role', products: 'products',
      differentials: 'differentials', conversion_action: 'conversionAction', tone: 'tone',
      personality: 'personality', prohibited_terms: 'neverSay',
    };
    const fields: Record<string, string> = {};
    for (const [daEdge, doForm] of Object.entries(mapa)) {
      const v = f[daEdge];
      if (typeof v === 'string' && v.trim() !== '') fields[doForm] = v;
    }
    const nomes = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string' && Object.hasOwn(mapa, n)).map((n) => mapa[n]) : []);
    const perguntas = Array.isArray(corpo.qualification_questions)
      ? corpo.qualification_questions.filter((q): q is string => typeof q === 'string')
      : [];
    return { ok: true, fields, missing: nomes(corpo.missing), inferred: nomes(corpo.inferred), qualificationQuestions: perguntas };
  },

  /** "Continuar" do Passo 2, nesta ordem: 1) `generate-prompt` (não grava
   *  nada; falhou → nada foi salvo); 2) `save_agent_profile`; 3)
   *  `save_agent_prompt`. Se 2 ou 3 falharem, repetir tudo é seguro. */
  saveAgentStep: async (form: AgentStepForm): Promise<{ ok: true } | PassoFalha> => {
    const tenantId = requireActiveTenantId();
    const linhas = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean);

    const { data, error } = await supabase.functions.invoke<unknown>('generate-prompt', {
      body: {
        tenant_id: tenantId,
        sdr_name: form.aiName.trim(),
        role: form.role.trim(),
        company_name: form.companyName.trim(),
        personality: form.personality.trim(),
        tone: ROTULO_TOM[form.tone],
        prohibited_terms: linhas(form.neverSay).join(', '),
        lead_talk_percentage: LEAD_TALK_PERCENTAGE_PADRAO,
        products: form.products.trim(),
        differentials: form.differentials.trim(),
        conversion_action: ROTULO_ACAO[form.conversionAction],
      },
      timeout: TETO_IA_MS,
    });
    if (error) {
      if (ehTimeout(error)) return { ok: false, error: 'timeout' };
      const context = (error as { context?: unknown }).context;
      const status = context instanceof Response ? context.status : null;
      const { codigo } = await lerErroDaEdge(error);
      console.error('[API] generate-prompt falhou:', { status, codigo });
      if (codigo === 'forbidden') return { ok: false, error: 'forbidden' };
      if (status === 400) return { ok: false, error: 'invalid_input', message: 'Preencha os campos obrigatórios.' };
      return { ok: false, error: 'unknown' };
    }
    const prompt = textoOuNull((data as { prompt?: unknown } | null)?.prompt);
    if (!prompt) return { ok: false, error: 'unknown' };

    const perfil = await supabase.rpc('save_agent_profile', {
      p_tenant_id: tenantId,
      p_company_name: form.companyName,
      p_sdr_name: form.aiName,
      p_profile: {
        role: form.role,
        products: form.products,
        differentials: form.differentials,
        conversion_action: form.conversionAction,
        tone: form.tone,
        personality: form.personality,
        never_say: form.neverSay,
      },
    });
    if (perfil.error) {
      console.error('[API] save_agent_profile falhou:', { code: perfil.error.code });
      return paraPassoFalha(perfil.error);
    }

    const salvo = await supabase.rpc('save_agent_prompt', { p_tenant_id: tenantId, p_prompt: prompt });
    if (salvo.error) {
      console.error('[API] save_agent_prompt falhou:', { code: salvo.error.code });
      return paraPassoFalha(salvo.error);
    }
    return { ok: true };
  },

  /* ---------- D17.3 · onboarding Passo 3 (Atendimento) ---------- */

  /** Perguntas (na ordem), as duas mensagens e o fuso. O horário da equipe é
   *  `fetchBusinessHours`/`saveBusinessHours`. */
  fetchAtendimentoStep: async (): Promise<
    | { ok: true; questions: string[]; offHoursMessage: string; handoffMessage: string; timezone: string | null }
    | PassoFalha
  > => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase.from('nina_settings_public')
      .select('qualification_questions, off_hours_message, handoff_message, timezone').eq('tenant_id', tenantId).maybeSingle();
    if (error) {
      console.error('[API] fetchAtendimentoStep falhou:', error);
      return { ok: false, error: 'unknown' };
    }
    const lista = Array.isArray(data?.qualification_questions) ? data.qualification_questions : [];
    const questions = lista
      .map((q) => (q && typeof q === 'object' ? texto((q as Record<string, unknown>).question) : ''))
      .filter((q) => q !== '');
    return {
      ok: true,
      questions,
      offHoursMessage: data?.off_hours_message ?? '',
      handoffMessage: data?.handoff_message ?? '',
      timezone: data?.timezone ?? null,
    };
  },

  /** Grava 0 a 5 perguntas, na ordem do array (todas `required`). */
  saveQualificationQuestions: async (perguntas: string[]): Promise<{ ok: true } | PassoFalha> => {
    const tenantId = requireActiveTenantId();
    const limpas = perguntas.map((q) => q.trim()).filter(Boolean);
    if (limpas.length > 5) return { ok: false, error: 'invalid_input', message: 'No máximo 5 perguntas.' };
    const chaves = chavesDasPerguntas(limpas);
    const { error } = await supabase.rpc('update_tenant_qualification_questions', {
      p_tenant_id: tenantId,
      p_questions: limpas.map((question, i) => ({ key: chaves[i], question, required: true })),
    });
    if (error) {
      console.error('[API] update_tenant_qualification_questions falhou:', { code: error.code });
      return paraPassoFalha(error);
    }
    return { ok: true };
  },

  /** Grava as duas mensagens; '' apaga (volta ao texto padrão da IA). Não
   *  mexe no nome da IA. Até 500 caracteres cada (CHECK no banco). */
  saveAtendimentoMessages: async (m: { offHoursMessage: string; handoffMessage: string }): Promise<{ ok: true } | PassoFalha> => {
    const tenantId = requireActiveTenantId();
    const { error } = await supabase.rpc('update_nina_client_settings', {
      p_tenant_id: tenantId,
      p_off_hours_message: m.offHoursMessage,
      p_handoff_message: m.handoffMessage,
      p_sdr_name: null,
    });
    if (error) {
      console.error('[API] update_nina_client_settings falhou:', { code: error.code });
      return paraPassoFalha(error);
    }
    return { ok: true };
  },

  /** Fuso da empresa (IANA, ex.: America/Sao_Paulo). Owner/admin (RLS). */
  saveTimezone: async (timezone: string): Promise<{ ok: true } | PassoFalha> => {
    const tenantId = requireActiveTenantId();
    if (!Intl.supportedValuesOf('timeZone').includes(timezone)) {
      return { ok: false, error: 'invalid_input', message: 'Fuso horário desconhecido.' };
    }
    const { data, error } = await supabase.from('nina_settings')
      .update({ timezone }).eq('tenant_id', tenantId).select('tenant_id');
    if (error) {
      console.error('[API] saveTimezone falhou:', { code: error.code });
      return paraPassoFalha(error);
    }
    // RLS sem permissão não dá erro: devolve zero linhas.
    if (!data || data.length === 0) return { ok: false, error: 'forbidden' };
    esquecerLeituras();
    return { ok: true };
  },
  /* ---------- D17.4 · onboarding Passo 4 (Testar e ativar) ---------- */

  /** Uma rodada da IA sem efeito nenhum (Edge `agent-preview`, D13b): nada é
   *  gravado nem enviado, só `agent_tested_at`. O front guarda o histórico e
   *  manda a conversa inteira; a última mensagem é do contato. A resposta traz
   *  `qualificacao`: o front a guarda na mensagem `ai` desse turno e a reenvia.
   *  Até a D13b publicar a Edge, devolve `unknown`. */
  previewChat: async (messages: MensagemDoTeste[]): Promise<
    | { ok: true; texto: string; handoff: boolean; motivo: string | null; produtos: string[]; qualificacao: string[] }
    | PreviewFalha
  > => {
    const tenantId = requireActiveTenantId();
    if (messages.length === 0 || messages.length > MAX_MENSAGENS_TESTE) {
      return { ok: false, error: 'invalid_input', message: `De 1 a ${MAX_MENSAGENS_TESTE} mensagens.` };
    }
    if (messages.some((m) => (m.role !== 'contact' && m.role !== 'ai') || m.content.trim() === '')) {
      return { ok: false, error: 'invalid_input', message: 'Mensagem vazia.' };
    }
    if (messages.some((m) => m.content.length > MAX_CARACTERES_MENSAGEM_TESTE)) {
      return { ok: false, error: 'invalid_input', message: `Cada mensagem tem até ${MAX_CARACTERES_MENSAGEM_TESTE} caracteres.` };
    }
    if (messages[messages.length - 1].role !== 'contact') {
      return { ok: false, error: 'invalid_input', message: 'A última mensagem tem que ser do cliente.' };
    }
    const { data, error } = await supabase.functions.invoke<unknown>('agent-preview', {
      body: { tenant_id: tenantId, action: 'chat', messages },
      timeout: TETO_IA_MS,
    });
    if (error) {
      if (ehTimeout(error)) return { ok: false, error: 'timeout' };
      const { codigo, message } = await lerErroDaEdge(error);
      console.error('[API] agent-preview falhou:', { codigo });
      if (codigo === 'forbidden') return { ok: false, error: 'forbidden' };
      if (codigo === 'invalid_input') return { ok: false, error: 'invalid_input', message };
      if (codigo === 'rate_limited') {
        return { ok: false, error: 'rate_limited', message: 'Você fez 30 testes nesta hora. Tente de novo daqui a pouco.' };
      }
      return { ok: false, error: 'unknown' };
    }
    const corpo = (data ?? {}) as Record<string, unknown>;
    // Texto vazio so acontece com handoff (a IA so passou para a equipe).
    const texto = typeof corpo.reply === 'string' ? corpo.reply : null;
    if (texto === null || typeof corpo.would_handoff !== 'boolean') return { ok: false, error: 'unknown' };
    return {
      ok: true,
      texto,
      handoff: corpo.would_handoff,
      motivo: textoOuNull(corpo.handoff_reason),
      produtos: Array.isArray(corpo.products_used) ? corpo.products_used.filter((n): n is string => typeof n === 'string') : [],
      qualificacao: Array.isArray(corpo.qualificacao) ? corpo.qualificacao.filter((k): k is string => typeof k === 'string') : [],
    };
  },

  /** O que falta para ativar, na ordem da tela. Lista vazia = pode ativar.
   *  A regra é do servidor (`onboarding_pendencias`); a tela só mostra. */
  fetchActivationBlockers: async (): Promise<
    | { ok: true; pendencias: { motivo: string; passo: PassoDaPendencia }[] }
    | PassoFalha
  > => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase.rpc('onboarding_pendencias', { p_tenant_id: tenantId });
    if (error) {
      console.error('[API] onboarding_pendencias falhou:', { code: error.code });
      return paraPassoFalha(error);
    }
    return {
      ok: true,
      pendencias: (data ?? []).map((p) => ({ motivo: p.motivo, passo: p.passo as PassoDaPendencia })),
    };
  },

  /** "Ativar a IA": o servidor confere as pendências e recusa com o motivo
   *  (`invalid_input` + `message`); sem pendência, conclui o onboarding e liga
   *  a IA (tira a pausa). Idempotente. */
  activateAgent: async (): Promise<{ ok: true; onboardingCompletedAt: string } | PassoFalha> => {
    const tenantId = requireActiveTenantId();
    const { data, error } = await supabase.rpc('activate_agent', { p_tenant_id: tenantId });
    if (error) {
      console.error('[API] activate_agent falhou:', { code: error.code });
      return paraPassoFalha(error);
    }
    return typeof data === 'string' ? { ok: true, onboardingCompletedAt: data } : { ok: false, error: 'unknown' };
  },

  /** Relatórios (aba única, 11/11) · `relatorio_periodo` da sessão M: resumo, funil, tráfego e
   *  vendedores do período (dias do fuso da empresa, pontas inclusivas). Empresa explícita: a tela
   *  marca a leitura com ela (`daEmpresaAberta`). RPC fora dos tipos gerados; a leitura tolerante
   *  fica em `paraRelatorioPeriodo` (contrato proposto até o da M chegar). Lança no erro. */
  fetchRelatorioPeriodo: async (tenantId: string, de: string, ate: string): Promise<RelatorioPeriodo> => {
    const { data, error } = await (supabase as any).rpc('relatorio_periodo', { p_tenant_id: tenantId, p_from: de, p_to: ate });
    if (error) throw error;
    const r = paraRelatorioPeriodo(data);
    if (!r) throw new Error('relatorio_periodo fora do contrato');
    return r;
  },

  /** #22 (e73) · `relatorio_anuncios` (migration 20261119170000): leads/vendas/retorno por
   *  campanha e anúncio no período. RPC fora dos tipos gerados, igual à de cima. Lança no erro;
   *  'sem_acesso' = os 4 blocos nulos (agent — a tela não mostra a seção). */
  fetchRelatorioAnuncios: async (tenantId: string, de: string, ate: string): Promise<RelatorioAnuncios | 'sem_acesso'> => {
    const { data, error } = await (supabase as any).rpc('relatorio_anuncios', { p_tenant_id: tenantId, p_from: de, p_to: ate });
    if (error) throw error;
    const r = paraRelatorioAnuncios(data);
    if (!r) throw new Error('relatorio_anuncios fora do contrato');
    return r;
  },

  /* ---------- Insights com IA (contrato: docs/05-BACKEND.md `ai_insights` e `insights-generate`) ----------
   * Empresa explícita: a tela marca cada leitura com ela (`daEmpresaAberta`). Quem tranca é o banco
   * (RLS: só owner/admin leem `ai_insights`) e a Edge (`forbidden`), não o menu. */

  /** Relatórios da empresa, do mais novo ao mais velho (até `limite`), e o fuso dela (data de geração). */
  fetchInsights: async (tenantId: string, limite = 12): Promise<{ relatorios: RelatorioInsights[]; timezone: string }> => {
    const [lista, fuso] = await Promise.all([
      supabase.from('ai_insights')
        .select('id, period_from, period_to, trigger, status, insights, amostra, created_at, finished_at')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(limite),
      supabase.from('nina_settings_public').select('timezone').eq('tenant_id', tenantId).maybeSingle(),
    ]);
    if (lista.error) throw lista.error;
    return {
      relatorios: ((lista.data ?? []) as Record<string, unknown>[])
        .map(paraRelatorio)
        .filter((r): r is RelatorioInsights => r !== null),
      timezone: fuso.data?.timezone || 'America/Sao_Paulo',
    };
  },

  /** "Gerar agora" (`insights-generate`): 7, 30 ou 90 dias até ontem no fuso da empresa. Nunca lança:
   *  a falha volta com o código e a mensagem da Edge (a tela usa `mensagemDoGerar`). */
  gerarInsights: async (tenantId: string, dias: DiasInsights): Promise<
    | { ok: true; id: string; status: string }
    | { ok: false; codigo: string | null; message?: string }
  > => {
    try {
      const { data, error } = await supabase.functions.invoke<unknown>('insights-generate', {
        body: { tenant_id: tenantId, dias },
        timeout: TETO_INSIGHTS_MS,
      });
      if (error) {
        if (ehTimeout(error)) return { ok: false, codigo: 'timeout' };
        const { codigo, message } = await lerErroDaEdge(error);
        console.error('[API] insights-generate falhou:', { codigo });
        return { ok: false, codigo, message };
      }
      const d = data as { ok?: unknown; id?: unknown; status?: unknown } | null;
      return d?.ok === true && typeof d.id === 'string'
        ? { ok: true, id: d.id, status: typeof d.status === 'string' ? d.status : '' }
        : { ok: false, codigo: null };
    } catch (e) {
      console.error('[API] insights-generate lançou:', e instanceof Error ? e.name : 'erro');
      return { ok: false, codigo: null };
    }
  },

  /** As conversas de um card, na ordem do card, com o contato (para abrir o Atendimento). */
  fetchConversasDoInsight: async (tenantId: string, conversationIds: string[]): Promise<ConversaDoInsight[]> => {
    if (conversationIds.length === 0) return [];
    const conv = await supabase.from('conversations').select('id, contact_id')
      .eq('tenant_id', tenantId).in('id', conversationIds);
    if (conv.error) throw conv.error;
    const linhas = (conv.data ?? []) as { id: string; contact_id: string }[];
    const contatos = linhas.length === 0 ? { data: [], error: null } : await supabase.from('contacts').select('id, name, call_name')
      .eq('tenant_id', tenantId).in('id', [...new Set(linhas.map((l) => l.contact_id))]);
    if (contatos.error) throw contatos.error;
    const nomes = new Map(((contatos.data ?? []) as { id: string; name: string | null; call_name: string | null }[])
      .map((c) => [c.id, c.name?.trim() || c.call_name?.trim() || 'Sem nome']));
    const porId = new Map(linhas.map((l) => [l.id, l]));
    return conversationIds
      .map((id) => porId.get(id))
      .filter((l): l is { id: string; contact_id: string } => !!l)
      .map((l) => ({ conversationId: l.id, contactId: l.contact_id, nome: nomes.get(l.contact_id) ?? 'Sem nome' }));
  },
};

// #35 (PORT-A2, e89, migration 20261124220000_filtro_por_anuncio): opções do filtro por
// campanha/anúncio (Pipeline e Contatos). `filtro` é opaco — vai direto em `p_anuncio` das
// 5 RPCs acima, nunca montado nem mostrado.
export async function fetchAnunciosOpcoes(from: string | null, to: string | null): Promise<
  { ok: true; opcoes: OpcoesDeAnuncio } | { ok: false; codigo: string }
> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, codigo: 'sem_empresa' };
    const { data, error } = await rpcSemTipo('anuncios_opcoes', { p_tenant_id: tenantId, p_from: from, p_to: to });
    if (error) {
      const codigo = codigoDoErro(error) ?? 'sem_codigo';
      console.error('[API] anuncios_opcoes falhou:', codigo);
      return { ok: false, codigo };
    }
    if (!data || typeof data !== 'object' || !Array.isArray(data.campanhas) || !data.sem_anuncio) return { ok: false, codigo: 'formato' };
    return { ok: true, opcoes: data as OpcoesDeAnuncio };
  } catch (e) {
    console.error('[API] anuncios_opcoes falhou:', codigoDoErro(e) ?? 'excecao');
    return { ok: false, codigo: 'excecao' };
  }
}

// #36 (PORT-A2, e83, docs/contratos/e83-relatorio-compartilhado.md): compartilhar
// relatório por link público. Recusa das 3 RPCs vem no `hint` ("codigo: frase" na
// message, que a tela nunca lê) — sem hint, `codigoDoErro`; nunca o texto do servidor.
// Front novo · funções soltas (fora do objeto `api`): o mesmo padrão de
// fetchOrigemDoContato/pausarIa, que o checador de tipos narrowa sem ambiguidade.

/** Compartilha o relatório (`compartilhar_relatorio`, owner/admin). O `token` só vem
 *  aqui, uma vez: a tela monta o link e mostra uma vez; nunca vai para log. `insightId`/
 *  `cards` só com o bloco `recomendacoes` (posições no array bruto `ai_insights.insights`);
 *  validade 1–90 (null = 30). */
export async function compartilharRelatorio(p: {
  from: string | null; to: string | null; blocos: BlocoDoRelatorio[];
  insightId?: string | null; cards?: number[] | null; validadeDias?: number | null;
}): Promise<{ ok: true; id: string; token: string; expiraEm: string } | { ok: false; codigo: string }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, codigo: 'sem_empresa' };
    const { data, error } = await rpcSemTipo('compartilhar_relatorio', {
      p_tenant_id: tenantId, p_from: p.from, p_to: p.to, p_blocos: p.blocos,
      p_insight_id: p.insightId ?? null, p_cards: p.cards ?? null, p_validade_dias: p.validadeDias ?? null,
    });
    if (error) {
      const codigo = codigoDaRecusa(error);
      console.error('[API] compartilhar_relatorio falhou:', codigo);
      return { ok: false, codigo };
    }
    if (!data || typeof data.id !== 'string' || typeof data.token !== 'string' || typeof data.expires_at !== 'string') {
      return { ok: false, codigo: 'formato' };
    }
    return { ok: true, id: data.id, token: data.token, expiraEm: data.expires_at };
  } catch (e) {
    console.error('[API] compartilhar_relatorio falhou:', codigoDoErro(e) ?? 'excecao');
    return { ok: false, codigo: 'excecao' };
  }
}

/** Desativa um link (`desativar_relatorio_compartilhado`, owner/admin; idempotente).
 *  Link de outra empresa ou inexistente: `link_nao_encontrado`. */
export async function desativarRelatorioCompartilhado(id: string): Promise<
  { ok: true; id: string; desativadoEm: string } | { ok: false; codigo: string }
> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, codigo: 'sem_empresa' };
    const { data, error } = await rpcSemTipo('desativar_relatorio_compartilhado', { p_tenant_id: tenantId, p_id: id });
    if (error) {
      const codigo = codigoDaRecusa(error);
      console.error('[API] desativar_relatorio_compartilhado falhou:', codigo);
      return { ok: false, codigo };
    }
    if (!data || typeof data.id !== 'string' || typeof data.desativado_em !== 'string') return { ok: false, codigo: 'formato' };
    return { ok: true, id: data.id, desativadoEm: data.desativado_em };
  } catch (e) {
    console.error('[API] desativar_relatorio_compartilhado falhou:', codigoDoErro(e) ?? 'excecao');
    return { ok: false, codigo: 'excecao' };
  }
}

/** Os links da empresa ativa (`relatorios_compartilhados`, RLS: só owner/admin), mais
 *  novo primeiro. Colunas explícitas: nunca `token_hash` (sem grant) nem `retrato` (a
 *  lista não usa). Ativo = `desativadoEm` null e `expiraEm` no futuro. */
export async function fetchRelatoriosCompartilhados(): Promise<{ ok: true; links: RelatorioCompartilhado[] } | { ok: false; codigo: string }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, codigo: 'sem_empresa' };
    // `relatorios_compartilhados` (migration 20261123150000) ainda não está nos tipos gerados.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase as any).from('relatorios_compartilhados')
      .select('id, period_from, period_to, blocos, versao, tenant_nome, expires_at, desativado_em, criado_por, created_at')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false });
    if (error) {
      const codigo = codigoDaRecusa(error);
      console.error('[API] relatorios_compartilhados falhou:', codigo);
      return { ok: false, codigo };
    }
    return {
      ok: true,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      links: ((data ?? []) as Record<string, any>[]).map((r) => ({
        id: r.id, de: r.period_from, ate: r.period_to, blocos: r.blocos ?? [], versao: r.versao, empresa: r.tenant_nome,
        expiraEm: r.expires_at, desativadoEm: r.desativado_em, criadoPor: r.criado_por, criadoEm: r.created_at,
      })),
    };
  } catch (e) {
    console.error('[API] relatorios_compartilhados falhou:', codigoDoErro(e) ?? 'excecao');
    return { ok: false, codigo: 'excecao' };
  }
}

// ===== Front novo =====
// Funções que fazem exatamente o que o front antigo já faz (regra de 09/11/2026): mesma
// tabela, mesmos eventos. Cada uma cita a origem na origin/main.

export type CanalDoAtendimento = 'conectado' | 'caiu';

/** igual a src/hooks/useConversations.ts:265-382: canais do Supabase com
 *  INSERT e UPDATE em `messages` e em `conversations`, cancelados com `unsubscribe` (F45).
 *  Duas restrições da D23.1: `messages` só da conversa aberta (`conversation_id`), e o
 *  evento só avisa quem chama (`aoMudar`), que relê pelo `api`; da linha só se lê o
 *  `tenant_id`, como a trava `belongsToActiveTenant` do antigo (no `messages` ela traz a
 *  mídia em base64, §8 item 13). `aoCanal` recebe
 *  'caiu' em CHANNEL_ERROR, TIMED_OUT ou CLOSED e 'conectado' quando todos voltam a
 *  SUBSCRIBED: o polling de reserva é de quem chama. Nunca lança (D23.1c, D24.2a-c):
 *  devolve `{ ok: true, cancelar }` ou `{ ok: false, error: 'unknown' }` sem canal nenhum
 *  aberto (a exceção nunca volta com a mensagem crua, CX1111; sem empresa ativa, com a
 *  `message` 'sem empresa ativa'); `cancelar` também não lança (repetido ou com o canal
 *  já caído). */
// Front novo · igual a src/hooks/useConversations.ts:265-382
export function assinarAtendimento(opcoes: {
  conversaAberta: string | null;
  aoMudar: (oQue: 'conversas' | 'mensagens') => void;
  aoCanal: (estado: CanalDoAtendimento) => void;
}): { ok: true; cancelar: () => void } | { ok: false; error: 'unknown'; message?: string } {
  // CX1313: o corpo inteiro no try (nada fora dele lança).
  try {
    // `ativo` barra o CLOSED que o próprio cancelar provoca ao sair do canal.
    let ativo = true;
    const canais: ReturnType<typeof supabase.channel>[] = [];
    const remover = () => {
      ativo = false;
      for (const canal of canais.splice(0)) {
        // F45: `unsubscribe` (sai do canal e o tira da lista), e não `removeChannel` como o
        // antigo: o `removeChannel` do último canal desconecta o socket, e o canal da empresa
        // nova, criado logo depois, cai na janela "desconectando", em que o realtime-js 2.84
        // ignora o `connect()` — e nunca entra (como o `assinarEquipe` da S2, d35f02b).
        try {
          void canal.unsubscribe().catch(() => undefined);
        } catch {
          console.error('[Realtime] unsubscribe do Atendimento falhou');
        }
      }
    };
    try {
      const tenantId = getActiveTenantId();
      if (!tenantId) return { ok: false, error: 'unknown', message: 'sem empresa ativa' };
      const estados = new Map<string, string>();
      const doTenant = (linha: unknown) => (linha as { tenant_id?: string } | null)?.tenant_id === tenantId;
      const aoStatus = (canal: string) => (status: string) => {
        if (!ativo) return;
        estados.set(canal, status);
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          console.error('[Realtime] Falha no canal do Atendimento:', { status });
          opcoes.aoCanal('caiu');
        } else if (status === 'SUBSCRIBED' && [...estados.values()].every((s) => s === 'SUBSCRIBED')) {
          opcoes.aoCanal('conectado');
        }
      };

      canais.push(
        supabase
          .channel(`conversations-realtime-${tenantId}`)
          .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'conversations', filter: `tenant_id=eq.${tenantId}` }, (p) => {
            if (doTenant(p.new)) opcoes.aoMudar('conversas');
          })
          .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'conversations', filter: `tenant_id=eq.${tenantId}` }, (p) => {
            if (doTenant(p.new)) opcoes.aoMudar('conversas');
          }),
      );
      if (opcoes.conversaAberta) {
        const filtro = `conversation_id=eq.${opcoes.conversaAberta}`;
        canais.push(
          supabase
            .channel(`messages-realtime-${tenantId}-${opcoes.conversaAberta}`)
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: filtro }, (p) => {
              if (doTenant(p.new)) opcoes.aoMudar('mensagens');
            })
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages', filter: filtro }, (p) => {
              if (doTenant(p.new)) opcoes.aoMudar('mensagens');
            }),
        );
      }
      for (const canal of canais) {
        estados.set(canal.topic, 'JOINING');
        canal.subscribe(aoStatus(canal.topic));
      }
    } catch {
      remover();
      console.error('[Realtime] Atendimento sem canal');
      return { ok: false, error: 'unknown' };
    }

    return { ok: true, cancelar: remover };
  } catch {
    console.error('[Realtime] Atendimento sem canal');
    return { ok: false, error: 'unknown' };
  }
}

/** igual ao canal de `deals` do Kanban.tsx da origin/main (e65): evento chega em rajada
 *  (importação, IA movendo vários cards, o eco do próprio arrasto) — quem chama debounça.
 *  Além disso, canal fora (CHANNEL_ERROR, TIMED_OUT, CLOSED) e sem reserva nenhuma: o que
 *  mudou nesse meio só chega de volta por uma releitura, que `aoCanal('conectado')` dispara
 *  UMA vez só quando volta de uma queda (não na primeira conexão). Nunca lança. */
// Front novo · igual a src/components/Kanban.tsx:275-305 (origin/main)
export function assinarPipeline(opcoes: { aoMudar: () => void; aoCanal: (estado: CanalDoAtendimento) => void }): { ok: true; cancelar: () => void } | { ok: false; error: 'unknown' } {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    let caiu = false;
    const canal = supabase
      .channel(`deals-changes-${tenantId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'deals', filter: `tenant_id=eq.${tenantId}` }, () => opcoes.aoMudar())
      .subscribe((status) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          console.error('[Realtime] Falha no canal do Pipeline:', { status });
          caiu = true;
          opcoes.aoCanal('caiu');
        } else if (status === 'SUBSCRIBED' && caiu) {
          caiu = false;
          opcoes.aoCanal('conectado');
        }
      });
    return {
      ok: true,
      cancelar: () => {
        try {
          void canal.unsubscribe().catch(() => undefined);
        } catch {
          console.error('[Realtime] unsubscribe do Pipeline falhou');
        }
      },
    };
  } catch {
    console.error('[Realtime] Pipeline sem canal');
    return { ok: false, error: 'unknown' };
  }
}

export type ModoDaIa = 'flash' | 'pro' | 'pro3' | 'adaptive';
export interface Followup {
  ligado: boolean;
  horas: number;
  tentativas: number;
}

/** igual a src/components/settings/AiPauseToggle.tsx:37-48 (origin/main): o
 *  estado da IA pela view `nina_settings_public` (nunca a tabela). Sem linha = estado
 *  desconhecido (`null`), nunca "ligada". Nunca lança. */
// Front novo · igual a src/components/settings/AiPauseToggle.tsx:37-48
export async function fetchEstadoDaIa(): Promise<{ ok: true; ativa: boolean | null } | { ok: false; error: 'unknown' }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { data, error } = await supabase.from('nina_settings_public').select('is_active').eq('tenant_id', tenantId).maybeSingle();
    if (error) {
      console.error('[API] fetchEstadoDaIa falhou:', { code: error.code });
      return { ok: false, error: 'unknown' };
    }
    return { ok: true, ativa: data ? (data.is_active ?? null) : null };
  } catch {
    console.error('[API] fetchEstadoDaIa: falha de rede');
    return { ok: false, error: 'unknown' };
  }
}

/** igual a src/components/settings/AiPauseToggle.tsx:72-93 (origin/main): RPC
 *  `set_ai_paused` (owner e admin; os outros levam 42501). O retorno precisa ser do
 *  tenant ativo, como o antigo confere. Nunca lança. */
// Front novo · igual a src/components/settings/AiPauseToggle.tsx:72-93
export async function pausarIa(pausar: boolean): Promise<{ ok: true; pausada: boolean } | { ok: false; error: 'forbidden' | 'recusada' | 'unknown'; message?: string }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { data, error } = await supabase.rpc('set_ai_paused', { p_tenant_id: tenantId, p_paused: pausar });
    if (error) {
      console.error('[API] set_ai_paused falhou:', { code: error.code });
      if (error.code === '42501') return { ok: false, error: 'forbidden', message: error.message.replace(/^[a-z_]+:\s*/, '') };
      // #17 (PORT-A2, F181): 22023 (sem_prompt / ia_nunca_ativada) vira frase fixa pelo
      // código — nunca o texto do servidor (mensagemDoErroDaPausa, lib/pausaDaIA.ts).
      if (error.code === '22023') return { ok: false, error: 'recusada', message: mensagemDoErroDaPausa(error) };
      return { ok: false, error: 'unknown' };
    }
    const ret = data as { tenant_id?: string; ai_paused?: boolean } | null;
    if (!ret || ret.tenant_id !== tenantId || typeof ret.ai_paused !== 'boolean') {
      console.error('[API] set_ai_paused: retorno de outro tenant ou sem estado');
      return { ok: false, error: 'unknown' };
    }
    return { ok: true, pausada: ret.ai_paused };
  } catch {
    console.error('[API] pausarIa: falha de rede');
    return { ok: false, error: 'unknown' };
  }
}

/** igual a src/components/settings/AgentSettings.tsx:237-268 (origin/main):
 *  modo da IA e follow-up pela view. Sem valor, os padrões das colunas (pro, desligado,
 *  26 h, 3). Nunca lança. */
// Front novo · igual a src/components/settings/AgentSettings.tsx:237-268
export async function fetchModoEFollowup(): Promise<{ ok: true; modo: ModoDaIa; followup: Followup } | { ok: false; error: 'unknown' }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { data, error } = await supabase
      .from('nina_settings_public')
      .select('ai_model_mode, followup_enabled, followup_delay_hours, followup_max_attempts')
      .eq('tenant_id', tenantId)
      .maybeSingle();
    if (error) {
      console.error('[API] fetchModoEFollowup falhou:', { code: error.code });
      return { ok: false, error: 'unknown' };
    }
    const modo = data?.ai_model_mode;
    return {
      ok: true,
      modo: modo === 'flash' || modo === 'pro' || modo === 'pro3' || modo === 'adaptive' ? modo : 'pro',
      followup: {
        ligado: data?.followup_enabled ?? false,
        horas: data?.followup_delay_hours ?? 26,
        tentativas: data?.followup_max_attempts ?? 3,
      },
    };
  } catch {
    console.error('[API] fetchModoEFollowup: falha de rede');
    return { ok: false, error: 'unknown' };
  }
}

// AgentSettings.tsx:70-73 (origin/main): o 23514 traz o nome da constraint.
const CHECK_DO_FOLLOWUP: Record<string, string> = {
  nina_settings_followup_delay_hours_check: 'O intervalo do follow-up precisa estar entre 1 e 720 horas.',
  nina_settings_followup_max_attempts_check: 'O máximo de tentativas de follow-up precisa estar entre 1 e 10.',
  nina_settings_ai_model_mode_check: 'Modo da IA inválido: escolha uma das opções da lista.',
};

/** igual a src/components/settings/AgentSettings.tsx:334-368 (origin/main):
 *  UPDATE direto em `nina_settings` só das colunas que mudaram, mais `updated_at`
 *  (GRANT por coluna da B6.2; a linha só abre para owner e admin). `.select('id')`
 *  confirma a gravação sem trazer a linha. Nunca lança. */
// Front novo · igual a src/components/settings/AgentSettings.tsx:334-368
export async function salvarModoEFollowup(mudancas: { modo?: ModoDaIa; followup?: Partial<Followup> }): Promise<{ ok: true } | PassoFalha> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const colunas: Record<string, unknown> = {};
    if (mudancas.modo !== undefined) colunas.ai_model_mode = mudancas.modo;
    if (mudancas.followup?.ligado !== undefined) colunas.followup_enabled = mudancas.followup.ligado;
    if (mudancas.followup?.horas !== undefined) colunas.followup_delay_hours = mudancas.followup.horas;
    if (mudancas.followup?.tentativas !== undefined) colunas.followup_max_attempts = mudancas.followup.tentativas;
    if (Object.keys(colunas).length === 0) return { ok: true };
    const { data, error } = await supabase
      .from('nina_settings')
      .update({ ...colunas, updated_at: new Date().toISOString() })
      .eq('tenant_id', tenantId)
      .select('id')
      .single();
    if (error || !data) {
      console.error('[API] salvarModoEFollowup falhou:', { code: error?.code });
      if (error?.code === '23514') {
        const chave = Object.keys(CHECK_DO_FOLLOWUP).find((k) => error.message?.includes(k));
        return { ok: false, error: 'invalid_input', message: chave ? CHECK_DO_FOLLOWUP[chave] : 'Valor fora do limite.' };
      }
      // Sem linha (PGRST116) = a policy não deixou ver: owner e admin só.
      if (!error || error.code === '42501' || error.code === 'PGRST116') return { ok: false, error: 'forbidden' };
      return { ok: false, error: 'unknown' };
    }
    return { ok: true };
  } catch {
    console.error('[API] salvarModoEFollowup: falha de rede');
    return { ok: false, error: 'unknown' };
  }
}

/** igual a src/components/settings/PromptGeneratorSheet.tsx:239-262 +
 *  AgentSettings.tsx:292-297 (origin/main): Edge `generate-prompt` e RPC
 *  `save_agent_prompt`, sem tocar no perfil. Diferença de fonte, decidida em 10/11: o
 *  antigo mandava os campos digitados no gerador; aqui vai o perfil SALVO (o `form` do
 *  `fetchAgentStep`), com o mesmo corpo do `saveAgentStep`. `clienteFala` (0 a 10) vai
 *  só nesta geração, não é gravado. 400 da Edge = perfil sem os campos obrigatórios
 *  (`invalid_input`). Nunca lança. */
// Front novo · igual a src/components/settings/PromptGeneratorSheet.tsx:239-262
export async function gerarPromptDeNovo(form: AgentStepForm, clienteFala: number): Promise<{ ok: true } | PassoFalha> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const linhas = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean);
    const { data, error } = await supabase.functions.invoke<unknown>('generate-prompt', {
      body: {
        tenant_id: tenantId,
        sdr_name: form.aiName.trim(),
        role: form.role.trim(),
        company_name: form.companyName.trim(),
        personality: form.personality.trim(),
        tone: ROTULO_TOM[form.tone],
        prohibited_terms: linhas(form.neverSay).join(', '),
        lead_talk_percentage: Math.min(10, Math.max(0, Math.round(clienteFala))),
        products: form.products.trim(),
        differentials: form.differentials.trim(),
        conversion_action: ROTULO_ACAO[form.conversionAction],
      },
      timeout: TETO_IA_MS,
    });
    if (error) {
      if (ehTimeout(error)) return { ok: false, error: 'timeout' };
      const context = (error as { context?: unknown }).context;
      const status = context instanceof Response ? context.status : null;
      const { codigo } = await lerErroDaEdge(error);
      console.error('[API] generate-prompt falhou:', { status, codigo });
      if (codigo === 'forbidden' || status === 403) return { ok: false, error: 'forbidden' };
      if (status === 400) return { ok: false, error: 'invalid_input' };
      return { ok: false, error: 'unknown' };
    }
    const prompt = textoOuNull((data as { prompt?: unknown } | null)?.prompt);
    if (!prompt) return { ok: false, error: 'unknown' };
    const salvo = await supabase.rpc('save_agent_prompt', { p_tenant_id: tenantId, p_prompt: prompt });
    if (salvo.error) {
      console.error('[API] save_agent_prompt falhou:', { code: salvo.error.code });
      return paraPassoFalha(salvo.error);
    }
    return { ok: true };
  } catch {
    console.error('[API] gerarPromptDeNovo: falha de rede');
    return { ok: false, error: 'unknown' };
  }
}

/** Um evento do histórico do contato, como a RPC `get_lead_timeline` devolve. */
export interface ItemDoHistorico {
  kind: 'note' | 'activity' | 'stage_move' | 'deal_event' | 'transfer';
  occurred_at: string;
  actor_name: string | null;
  title: string | null;
  body: string | null;
  meta: Record<string, unknown> | null;
}

/** igual a src/components/lead/LeadTimeline.tsx:67-79 (origin/main): RPC
 *  `get_lead_timeline(p_contact_id, p_limit: 50)`, do mais recente ao mais antigo. A RPC
 *  é SECURITY DEFINER e confere o membro e, para o agent, o que a RLS dele vê (42501
 *  para contato que ele não enxerga). Nunca lança. */
// Front novo · igual a src/components/lead/LeadTimeline.tsx:67-79
export async function fetchHistoricoDoContato(
  contactId: string,
): Promise<{ ok: true; itens: ItemDoHistorico[] } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    const { data, error } = await supabase.rpc('get_lead_timeline' as never, { p_contact_id: contactId, p_limit: 50 } as never);
    if (error) {
      console.error('[API] get_lead_timeline falhou:', { code: (error as { code?: string }).code });
      return { ok: false, error: (error as { code?: string }).code === '42501' ? 'forbidden' : 'unknown' };
    }
    return { ok: true, itens: Array.isArray(data) ? (data as unknown as ItemDoHistorico[]) : [] };
  } catch {
    console.error('[API] fetchHistoricoDoContato: falha de rede');
    return { ok: false, error: 'unknown' };
  }
}

/** igual a src/components/Kanban.tsx:747-751 e
 *  src/components/lead/LeadStageSelect.tsx:46-50 (origin/main): RPC `move_deal_stage`.
 *  Mesma limpeza do UPDATE do `moveDealStage`, mas recusa com o motivo (42501 papel ou
 *  outra empresa; 22023 etapa de sistema: Ganho e Perdido são da `close_deal`). Nunca
 *  lança; `message` é o texto cru da RPC. */
// Front novo · igual a src/components/Kanban.tsx:747-751
export async function moverNegocio(
  dealId: string,
  stageId: string,
): Promise<{ ok: true; entrouEm: string | null } | { ok: false; error: 'forbidden' | 'invalid_input' | 'unknown'; message?: string }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { data, error } = await supabase.rpc('move_deal_stage', { p_tenant_id: tenantId, p_deal_id: dealId, p_stage_id: stageId });
    if (error) {
      console.error('[API] move_deal_stage falhou:', { code: error.code });
      return {
        ok: false,
        error: error.code === '42501' ? 'forbidden' : error.code === '22023' ? 'invalid_input' : 'unknown',
        message: error.message,
      };
    }
    const ret = data as { stage_entered_at?: string | null } | null;
    return { ok: true, entrouEm: ret?.stage_entered_at ?? null };
  } catch {
    console.error('[API] moverNegocio: falha de rede');
    return { ok: false, error: 'unknown' };
  }
}

/** a MESMA consulta do `fetchPipeline` acima (que é a do
 *  src/services/api.ts da origin/main), com outro tratamento de erro: a falha da leitura
 *  dos negócios volta como `{ ok: false }` em vez de `[]` (o antigo mostrava funil
 *  vazio). As leituras de apoio (conversa, próxima atividade) seguem como lá: falhou, o
 *  card sai sem o dado. PLANO-FRONT F22: apagar esta cópia quando o `fetchPipeline` da
 *  main devolver o erro. Nunca lança. */
// Front novo · igual a src/services/api.ts:1882
export async function fetchPipelineOuErro(): Promise<{ ok: true; negocios: Deal[] } | { ok: false; error: 'unknown' }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    let data;
    try {
      data = await paginarTudo((de, ate) => supabase
        .from('deals')
        .select(`id, title, company, value, stage, stage_id, owner_id, tags, due_date, priority, contact_id, won_at, lost_at, lost_reason, lost_reason_id, created_at, stage_entered_at, contact:contacts(name, call_name, phone_number, email, client_memory, source), owner:team_members(name, avatar)`)
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(de, ate));
    } catch (error) {
      console.error('[API] fetchPipelineOuErro: leitura dos negócios falhou:', { code: (error as { code?: string } | null)?.code });
      return { ok: false, error: 'unknown' };
    }

    const emLotes = (ids: string[]) =>
      Array.from({ length: Math.ceil(ids.length / 200) }, (_, i) => ids.slice(i * 200, (i + 1) * 200));
    const lerEmLotes = async <T>(ids: string[], pagina: (lote: string[], de: number, ate: number) => PromiseLike<{ data: T[] | null; error: unknown }>) => {
      const todas: T[] = [];
      try {
        for (const lote of emLotes(ids)) todas.push(...await paginarTudo<T>((de, ate) => pagina(lote, de, ate)));
      } catch (error) {
        console.error('[API] fetchPipelineOuErro: leitura de apoio falhou:', { code: (error as { code?: string } | null)?.code });
      }
      return todas;
    };

    const contactIds = data.map((d) => d.contact_id).filter((id): id is string => id !== null);
    const conversations = await lerEmLotes<{ id: string; contact_id: string }>(contactIds, (lote, de, ate) => supabase
      .from('conversations')
      .select('id, contact_id')
      .eq('tenant_id', tenantId)
      .in('contact_id', lote)
      .order('id', { ascending: true })
      .range(de, ate));
    const convMap = new Map(conversations.map((c) => [c.contact_id, c.id]));

    const dealIds = data.map((d) => d.id);
    const nextActivities = await lerEmLotes<{ deal_id: string; scheduled_at: string | null }>(dealIds, (lote, de, ate) => supabase
      .from('deal_activities')
      .select('deal_id, scheduled_at')
      .eq('tenant_id', tenantId)
      .in('deal_id', lote)
      .eq('is_completed', false)
      .not('scheduled_at', 'is', null)
      .order('scheduled_at', { ascending: true })
      .order('id', { ascending: true })
      .range(de, ate));
    const nextActivityMap = new Map<string, string>();
    for (const a of nextActivities) {
      if (a.deal_id && a.scheduled_at && !nextActivityMap.has(a.deal_id)) nextActivityMap.set(a.deal_id, a.scheduled_at);
    }

    const negocios = (data || []).map((d: any) => ({
      id: d.id,
      title: d.title,
      company: d.company || d.contact?.name || d.contact?.call_name || 'Sem empresa',
      value: Number(d.value) || 0,
      stage: d.stage,
      stageId: d.stage_id,
      ownerAvatar: d.owner?.avatar || 'https://ui-avatars.com/api/?name=NA&background=334155&color=fff',
      ownerId: d.owner_id,
      ownerName: d.owner?.name,
      tags: d.tags || [],
      dueDate: d.due_date,
      priority: (d.priority || 'medium') as 'low' | 'medium' | 'high',
      contactId: d.contact_id,
      contactName: d.contact?.name || d.contact?.call_name,
      contactPhone: d.contact?.phone_number,
      contactEmail: d.contact?.email,
      contactSource: d.contact?.source ?? null,
      wonAt: d.won_at,
      lostAt: d.lost_at,
      lostReason: d.lost_reason,
      lostReasonId: d.lost_reason_id ?? null,
      clientMemory: d.contact?.client_memory || null,
      conversationId: convMap.get(d.contact_id) ?? undefined,
      nextActivityAt: nextActivityMap.get(d.id) ?? undefined,
      createdAt: d.created_at ?? undefined,
      stageEnteredAt: d.stage_entered_at ?? undefined,
    }));
    return { ok: true, negocios };
  } catch {
    console.error('[API] fetchPipelineOuErro: falha de rede');
    return { ok: false, error: 'unknown' };
  }
}

/** F58 (D24.2b): os totais do quadro são o `fetchPipelineResumo` da main
 *  (`pipeline_resumo`, com busca, responsável e período; 05-BACKEND §4.5). Fica só o
 *  envelope `{ ok }`, porque a da main lança. Nunca lança. */
// Front novo · envelope de fetchPipelineResumo (api.ts:1965)
export async function lerResumoDoQuadro(f: FiltrosDoQuadro): Promise<{ ok: true; resumo: ResumoDoQuadro } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    return { ok: true, resumo: await api.fetchPipelineResumo(f) };
  } catch (e) {
    const code = codigoDoErro(e);
    console.error('[API] lerResumoDoQuadro falhou:', { code });
    return { ok: false, error: code === '42501' ? 'forbidden' : 'unknown' };
  }
}

/** F58 (D24.2b): os cards são o `fetchPipelinePaginas` da main
 *  (`pipeline_lista`, uma página por pedido, com os mesmos filtros do resumo; conversa e
 *  próxima atividade lidas só dos cards da página). Fica só o envelope `{ ok }`. Como lá,
 *  falha numa leitura de apoio só tira aquele dado do card. Nunca lança. */
// Front novo · envelope de fetchPipelinePaginas (api.ts:1980)
export async function lerPaginasDoQuadro(
  f: FiltrosDoQuadro,
  pedidos: { stageId: string; offset: number; limit: number }[],
): Promise<{ ok: true; negocios: Deal[] } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    if (pedidos.length === 0) return { ok: true, negocios: [] };
    return { ok: true, negocios: await api.fetchPipelinePaginas(f, pedidos) };
  } catch (e) {
    const code = codigoDoErro(e);
    console.error('[API] lerPaginasDoQuadro falhou:', { code });
    return { ok: false, error: code === '42501' ? 'forbidden' : 'unknown' };
  }
}

/** #4 (PORT-A2): resumo + 1ª página de cada etapa numa chamada só (`fetchPipelineInicial`),
 *  no lugar de `lerResumoDoQuadro` + `lerPaginasDoQuadro` separados — só para a carga FRESCA do
 *  quadro (abertura ou troca de filtro), nunca para "manter" (reabrir com o tanto que já estava
 *  aberto) nem para "Ver mais", que seguem como estão. Descarta as etapas que vêm na resposta
 *  (o front já as tem pelo `fetchPipelineStages` da carga base) e usa só resumo + cards. Nunca
 *  lança; quem chama cai no caminho antigo se vier `{ ok: false }`. */
// Front novo · envelope de fetchPipelineInicial (api.ts:2021)
export async function lerQuadroInicial(f: FiltrosDoQuadro): Promise<{ ok: true; resumo: ResumoDoQuadro; negocios: Deal[] } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    const r = await api.fetchPipelineInicial(f);
    if ('codigo' in r) return { ok: false, error: r.codigo === '42501' ? 'forbidden' : 'unknown' };
    return { ok: true, resumo: r.resumo, negocios: r.deals };
  } catch (e) {
    const code = codigoDoErro(e);
    console.error('[API] lerQuadroInicial falhou:', { code });
    return { ok: false, error: code === '42501' ? 'forbidden' : 'unknown' };
  }
}

/** A última decisão de etapa da IA num negócio (`nina_stage_decision_log`, só pela RPC). */
export interface DecisaoDaIa {
  dealId: string;
  decididaEm: string;
  deEtapaId: string | null;
  etapaSugeridaId: string | null;
  /** 0 a 100; null quando a IA não chegou a decidir. */
  confianca: number | null;
  /** Vocabulário fechado no banco (`nina_stage_decision_log_outcome_check`). */
  resultado: string;
  moveu: boolean;
  motivo: string | null;
}

/** contrato item 16 (D24.2b): `ultima_decisao_ia(p_tenant_id, p_deal_ids)`
 *  (05-BACKEND §4.5, migration `20261111150000`): a decisão mais recente de cada negócio
 *  pedido; negócio sem decisão, que a pessoa não vê ou de outra empresa fica de fora.
 *  Sem ids, nada (sem chamar). Nunca lança. */
// Front novo · contrato do backend · contratos-front-1111 item 16
export async function lerUltimaDecisaoDaIa(dealIds: string[]): Promise<{ ok: true; decisoes: DecisaoDaIa[] } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    if (dealIds.length === 0) return { ok: true, decisoes: [] };
    const { data, error } = await rpcSemTipo('ultima_decisao_ia', { p_tenant_id: tenantId, p_deal_ids: dealIds });
    if (error) throw error;
    const linhas = (Array.isArray(data) ? data : []) as Record<string, unknown>[];
    const texto = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);
    return {
      ok: true,
      decisoes: linhas.map((l) => ({
        dealId: String(l.deal_id),
        decididaEm: String(l.decidida_em),
        deEtapaId: texto(l.from_stage_id),
        etapaSugeridaId: texto(l.suggested_stage_id),
        confianca: typeof l.confidence === 'number' && Number.isFinite(l.confidence) ? l.confidence : null,
        resultado: String(l.outcome ?? ''),
        moveu: l.moved === true,
        motivo: texto(l.reasoning),
      })),
    };
  } catch (e) {
    const code = codigoDoErro(e);
    console.error('[API] lerUltimaDecisaoDaIa falhou:', { code });
    return { ok: false, error: code === '42501' ? 'forbidden' : 'unknown' };
  }
}

/** O convite como a RPC `get_invite_by_token` devolve (e-mail mascarado; nunca o token). */
export interface ConviteLido {
  estado: 'inexistente' | 'aceito' | 'cancelado' | 'vencido' | 'pendente';
  empresa: string | null;
  papel: string | null;
  emailMascarado: string | null;
  emailConfere: boolean;
  precisaSenha: boolean;
}

/** igual a src/pages/AcceptInvite.tsx:62-68 (origin/main): RPC
 *  `get_invite_by_token(p_token)`, só com sessão (a RPC recusa anônimo). Diferença
 *  decidida em 11/11: o erro de leitura volta como erro (o antigo o tratava como convite
 *  inexistente). Nunca lança; o log leva só o código. */
// Front novo · igual a src/pages/AcceptInvite.tsx:62-68
export async function lerConvite(token: string): Promise<{ ok: true; convite: ConviteLido } | { ok: false; error: 'unknown' }> {
  try {
    const { data, error } = await supabase.rpc('get_invite_by_token' as never, { p_token: token } as never);
    if (error) {
      console.error('[API] get_invite_by_token falhou:', { code: (error as { code?: string }).code });
      return { ok: false, error: 'unknown' };
    }
    const d = (data ?? {}) as Record<string, unknown>;
    const estados = ['inexistente', 'aceito', 'cancelado', 'vencido', 'pendente'] as const;
    const estado = (estados as readonly unknown[]).includes(d.estado) ? (d.estado as ConviteLido['estado']) : 'inexistente';
    return {
      ok: true,
      convite: {
        estado,
        empresa: textoOuNull(d.empresa),
        papel: textoOuNull(d.papel),
        emailMascarado: textoOuNull(d.email_mascarado),
        emailConfere: d.email_confere === true,
        precisaSenha: d.precisa_senha === true,
      },
    };
  } catch {
    console.error('[API] get_invite_by_token: falha de rede');
    return { ok: false, error: 'unknown' };
  }
}

/** igual a src/pages/AcceptInvite.tsx:144-157 (origin/main): conta nascida
 *  de convite define a senha e o nome no Auth (`senha_definida: true` no metadata, que a
 *  `get_invite_by_token` lê) e grava o nome em `profiles.full_name`, de onde a equipe lê.
 *  Usa a sessão do próprio link (nenhuma chave). Repetir é seguro. Nunca lança. */
// Front novo · igual a src/pages/AcceptInvite.tsx:144-157
export async function definirNomeESenha(nome: string, senha: string): Promise<{ ok: true } | { ok: false; error: 'senha_fraca' | 'sem_sessao' | 'unknown' }> {
  try {
    const nomeLimpo = nome.trim();
    const { data: sessao } = await supabase.auth.getSession();
    const userId = sessao.session?.user.id;
    if (!userId) return { ok: false, error: 'sem_sessao' };
    const { error: senhaErr } = await supabase.auth.updateUser({ password: senha, data: { full_name: nomeLimpo, senha_definida: true } });
    if (senhaErr) {
      console.error('[API] updateUser (convite) falhou:', { code: senhaErr.code, status: senhaErr.status });
      return { ok: false, error: senhaErr.code === 'weak_password' ? 'senha_fraca' : 'unknown' };
    }
    const { data: perfil, error: perfilErr } = await supabase
      .from('profiles')
      .update({ full_name: nomeLimpo })
      .eq('user_id', userId)
      .select('user_id')
      .single();
    if (perfilErr || !perfil) {
      console.error('[API] profiles.full_name (convite) falhou:', { code: perfilErr?.code });
      return { ok: false, error: 'unknown' };
    }
    return { ok: true };
  } catch {
    console.error('[API] definirNomeESenha: falha de rede');
    return { ok: false, error: 'unknown' };
  }
}

export type ErroDoAceite = 'email_mismatch' | 'invalid_or_expired' | 'empresa_arquivada' | 'not_authenticated' | 'unknown';

/** igual a src/pages/AcceptInvite.tsx:160-169 (origin/main): RPC
 *  `accept_tenant_invite(_token)` (exige sessão e o mesmo e-mail do convite); devolve a
 *  empresa em que a pessoa entrou. O erro volta classificado (o texto da tela é de quem
 *  chama, nunca o texto cru do banco). Nunca lança. */
// Front novo · igual a src/pages/AcceptInvite.tsx:160-169
export async function aceitarConvite(token: string): Promise<{ ok: true; tenantId: string } | { ok: false; error: ErroDoAceite }> {
  try {
    const { data, error } = await supabase.rpc('accept_tenant_invite' as never, { _token: token } as never);
    if (error) {
      const msg = (error as { message?: string }).message ?? '';
      console.error('[API] accept_tenant_invite falhou:', { code: (error as { code?: string }).code });
      if (msg.includes('invite_email_mismatch')) return { ok: false, error: 'email_mismatch' };
      if (msg.includes('invalid_or_expired_invite')) return { ok: false, error: 'invalid_or_expired' };
      if (msg.includes('empresa_arquivada')) return { ok: false, error: 'empresa_arquivada' };
      if (msg.includes('not_authenticated')) return { ok: false, error: 'not_authenticated' };
      return { ok: false, error: 'unknown' };
    }
    return typeof data === 'string' && data ? { ok: true, tenantId: data } : { ok: false, error: 'unknown' };
  } catch {
    console.error('[API] accept_tenant_invite: falha de rede');
    return { ok: false, error: 'unknown' };
  }
}

/** As colunas da lista do Atendimento (`fetchConversations`, acima), sem as mensagens. */
// #13 (PORT-A2): sem `metadata`/`nina_context` — `transformDBToUIConversation` (types.ts)
// não lê nenhum dos dois; `DBConversation` continua tipando os campos (ambos opcionais
// agora) pra quem ainda lê a linha inteira por outro caminho (fetchConversaPorId).
const COLUNAS_DA_CONVERSA = `id, contact_id, status, is_active, assigned_user_id, assigned_team, tags, marcada_nao_lida_em, started_at, last_message_at, created_at, updated_at, contact:contacts(id, name, call_name, phone_number, profile_picture_url, email, tags, client_memory)`;

/** igual a src/hooks/useConversations.ts:141-147 (origin/main,
 *  `fetchAndAddConversation`): a conversa pelo id, do tenant ativo, sem filtrar
 *  `is_active`, para abrir `/atendimento/:id` fora das 50 da lista. `conversa: null` =
 *  não existe ou a RLS não deixa ver (D23.2). Nunca lança. */
// Front novo · igual a src/hooks/useConversations.ts:141-147
export async function fetchConversaPorId(id: string): Promise<{ ok: true; conversa: UIConversation | null } | { ok: false; error: 'unknown' }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { data, error } = await supabase.from('conversations').select(COLUNAS_DA_CONVERSA).eq('id', id).eq('tenant_id', tenantId).maybeSingle();
    if (error) {
      console.error('[API] fetchConversaPorId falhou:', { code: error.code });
      return { ok: false, error: 'unknown' };
    }
    return { ok: true, conversa: data ? transformDBToUIConversation(data as unknown as DBConversation, []) : null };
  } catch {
    console.error('[API] fetchConversaPorId: falha de rede');
    return { ok: false, error: 'unknown' };
  }
}

/** a MESMA consulta do `fetchConversations` acima (que é a do
 *  src/services/api.ts da origin/main: mesmas colunas, prévia, não lidas, ordem e limite
 *  de 50; desde a R1, a página 0 do `fetchConversations` paginado da main: `id` desc no
 *  desempate e `range`) + contrato do backend · contratos-front-1111 item 3 (`is_active = true` e
 *  `assigned_user_id is null`): a lista da pasta "Sem responsável" (D23.2). Nunca lança. */
// Front novo · contrato do backend · contratos-front-1111 item 3
export async function fetchSemResponsavel(): Promise<{ ok: true; conversas: UIConversation[] } | { ok: false; error: 'unknown' }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    // `as any` no `.from`: com `assigned_user_id is null` + os 2 campos de `metadata->>` da
    // última, o compilador explode (TS2589, "type instantiation excessively deep") — mesmo
    // formato do fetchConversations acima, sem o `.is()`, compila normal.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase.from('conversations') as any)
      .select(`${COLUNAS_DA_CONVERSA}, ultima:messages(content, from_type, origem:metadata->>origem, enviado_por:metadata->>enviado_por), nao_lidas:messages(count)`)
      .eq('is_active', true)
      .is('assigned_user_id', null)
      .eq('tenant_id', tenantId)
      .eq('ultima.tenant_id', tenantId)
      .order('sent_at', { referencedTable: 'ultima', ascending: false })
      .order('id', { referencedTable: 'ultima', ascending: false })
      .limit(1, { referencedTable: 'ultima' })
      .eq('nao_lidas.tenant_id', tenantId)
      .eq('nao_lidas.from_type', 'user')
      .neq('nao_lidas.status', 'read')
      .order('last_message_at', { ascending: false })
      .order('id', { ascending: false })
      .range(0, CONVERSAS_POR_PAGINA - 1);
    if (error) {
      console.error('[API] fetchSemResponsavel falhou:', { code: error.code });
      return { ok: false, error: 'unknown' };
    }
    const conversas = (data ?? []).map((conv) => {
      const { ultima, nao_lidas, ...resto } = conv as unknown as Record<string, unknown> & {
        ultima: { content: string | null; from_type: string | null; origem: string | null; enviado_por: string | null }[] | null;
        nao_lidas: { count: number }[] | null;
      };
      const u = ultima?.[0];
      return {
        ...transformDBToUIConversation(resto as unknown as DBConversation, []),
        lastMessage: u?.content || '',
        ultimaDe: u ? { fromType: u.from_type, origem: u.origem, enviadoPor: u.enviado_por } : undefined,
        unreadCount: nao_lidas?.[0]?.count ?? 0,
      };
    });
    return { ok: true, conversas };
  } catch {
    console.error('[API] fetchSemResponsavel: falha de rede');
    return { ok: false, error: 'unknown' };
  }
}

/** O contato da conversa aberta: apagado (item 5) e origem (item 6). */
export interface OrigemDoContatoLida {
  apagadoEm: string | null;
  fonte: string | null;
  campanhaDoLink: string | null;
  plataformaDoAnuncio: string | null;
  campanhaDoAnuncio: string | null;
}

// Os tipos gerados (src/integrations) ainda não têm `tracking_link_id` nem
// `tracking_links`: o retorno é lido por este tipo local.
type ContatoComOrigem = { deleted_at: string | null; source: string | null; tracking_link: { campaign_name: string | null } | null };
type NegocioComAnuncio = { ad_platform: string | null; ad_campaign_name: string | null };

/** contrato do backend · contratos-front-1111 itens 5, 6 e 12: o contato por
 *  id (item 12) com `deleted_at` / `deleted_by` (item 5), `source` e
 *  `tracking_link_id` → `tracking_links(campaign_name)` (item 6), e o negócio mais
 *  recente dele com `ad_platform` / `ad_campaign_name` (item 6). `contato: null` = não
 *  existe ou a RLS não deixa ver. Nunca lança. */
// Front novo · contrato do backend · contratos-front-1111 itens 5, 6, 12
export async function fetchOrigemDoContato(contactId: string): Promise<{ ok: true; contato: OrigemDoContatoLida | null } | { ok: false; error: 'unknown' }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const [contato, negocio] = await Promise.all([
      supabase
        .from('contacts')
        .select('id, deleted_at, deleted_by, source, tracking_link_id, tracking_link:tracking_links(campaign_name)' as never)
        .eq('id', contactId)
        .eq('tenant_id', tenantId)
        .maybeSingle(),
      supabase
        .from('deals')
        .select('ad_platform, ad_campaign_name')
        .eq('contact_id', contactId)
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(1),
    ]);
    if (contato.error || negocio.error) {
      console.error('[API] fetchOrigemDoContato falhou:', { code: contato.error?.code ?? negocio.error?.code });
      return { ok: false, error: 'unknown' };
    }
    const c = contato.data as unknown as ContatoComOrigem | null;
    if (!c) return { ok: true, contato: null };
    const n = ((negocio.data ?? []) as unknown as NegocioComAnuncio[])[0];
    return {
      ok: true,
      contato: {
        apagadoEm: c.deleted_at ?? null,
        fonte: textoOuNull(c.source),
        campanhaDoLink: textoOuNull(c.tracking_link?.campaign_name),
        plataformaDoAnuncio: textoOuNull(n?.ad_platform),
        campanhaDoAnuncio: textoOuNull(n?.ad_campaign_name),
      },
    };
  } catch {
    console.error('[API] fetchOrigemDoContato: falha de rede');
    return { ok: false, error: 'unknown' };
  }
}

/** Uma etapa do funil do período, como a tela do Dashboard usa. `tipo` vem do
 *  `pipeline_stages.kind` (Ganho e Perdido por ele, nunca pelo título). */
export interface EtapaDoFunilDoPeriodo {
  id: string;
  nome: string;
  posicao: number;
  /** Entradas na etapa no período (`deal_stage_history.entered_at`). */
  entrou: number;
  tipo: 'open' | 'won' | 'lost';
}

/** RPC `report_funnel(p_tenant_id, p_from, p_to)` (docs/05-BACKEND.md:208; corpo atual
 *  em 20261110040000_d22_codex_funil_sem_apagados_e_nome.sql, que tira do funil inteiro
 *  os perdidos por `contato_apagado`): etapas ativas por `position`, `stage_name` =
 *  `pipeline_stages.title`, `entered` no período. `p_from`/`p_to` são dias no fuso da
 *  empresa, pontas inclusivas; `null` nas duas = histórico inteiro ("Tudo"). O `kind`
 *  vem do join com `pipeline_stages(id, kind)` pelo `stage_id`, para saber Ganho e
 *  Perdido. A RPC é SECURITY DEFINER, aceita owner, admin, agent e viewer e conta a
 *  empresa toda, também para o agent (PLANO-FRONT F33). Nunca lança. */
// Front novo · contrato do backend · contratos-front-1111 item 1
export async function lerFunilDoPeriodo(
  de: string | null,
  ate: string | null,
): Promise<{ ok: true; etapas: EtapaDoFunilDoPeriodo[] } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const [funil, etapas] = await Promise.all([
      // Em "Tudo", `p_from` e `p_to` vão `null` de verdade no corpo (CX1112-D26): sem ponta.
      supabase.rpc('report_funnel', { p_tenant_id: tenantId, p_from: de, p_to: ate } as unknown as { p_tenant_id: string; p_from?: string; p_to?: string }),
      supabase.from('pipeline_stages').select('id, kind').eq('tenant_id', tenantId),
    ]);
    const erro = funil.error ?? etapas.error;
    if (erro) {
      console.error('[API] lerFunilDoPeriodo falhou:', { code: erro.code });
      return { ok: false, error: erro.code === '42501' ? 'forbidden' : 'unknown' };
    }
    const kindPorId = new Map((etapas.data ?? []).map((e) => [e.id, (e as { kind?: string | null }).kind]));
    const linhas = Array.isArray(funil.data) ? funil.data : [];
    return {
      ok: true,
      etapas: linhas.map((l) => {
        const kind = kindPorId.get(l.stage_id);
        return {
          id: l.stage_id,
          nome: l.stage_name,
          posicao: l.position,
          entrou: Number(l.entered) || 0,
          tipo: kind === 'won' || kind === 'lost' ? kind : 'open',
        };
      }),
    };
  } catch (e) {
    // Só o código (ou a classe da falha), nunca a mensagem da exceção.
    console.error('[API] lerFunilDoPeriodo falhou:', { code: codigoDoErro(e) ?? 'lançou' });
    return { ok: false, error: 'unknown' };
  }
}

/** Conversas sem responsável AGORA (não depende de período): `conversations` com
 *  `is_active = true` e `assigned_user_id` nulo, do tenant ativo, contadas pelo PostgREST
 *  (`count: 'exact'`, `head`). Roda com a RLS de quem chama: o agent conta só o que vê.
 *  Recusa da RLS/papel (42501) → `forbidden`. Nunca lança. */
// Front novo · contrato do backend · contratos-front-1111 item 3
export async function contarConversasSemResponsavel(): Promise<{ ok: true; total: number } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { count, error } = await supabase
      .from('conversations')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('is_active', true)
      .is('assigned_user_id', null);
    if (error) {
      console.error('[API] contarConversasSemResponsavel falhou:', { code: error.code });
      return { ok: false, error: error.code === '42501' ? 'forbidden' : 'unknown' };
    }
    // R1: a contagem que não veio (sem Content-Range) é erro, nunca zero (regra da D23.2).
    if (typeof count !== 'number') {
      console.error('[API] contarConversasSemResponsavel: sem a contagem');
      return { ok: false, error: 'unknown' };
    }
    return { ok: true, total: count };
  } catch {
    console.error('[API] contarConversasSemResponsavel falhou: a leitura lançou');
    return { ok: false, error: 'unknown' };
  }
}

/** Código do erro do PostgREST/RPC, sem o objeto (o log nunca leva o erro cru). */
export const codigoDoErro = (e: unknown): string | undefined =>
  e && typeof e === 'object' && 'code' in e ? String((e as { code?: unknown }).code) : undefined;

// #36 (PORT-A2, e83): recusa das RPCs novas de relatório compartilhado — o código vem no
// `hint` ("codigo: frase" na message, que a tela nunca lê); sem hint de código, o `codigoDoErro`.
const codigoDaRecusa = (e: unknown): string => {
  const hint = (e as { hint?: unknown } | null)?.hint;
  return typeof hint === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(hint) ? hint : codigoDoErro(e) ?? 'sem_codigo';
};

/** Um contato da lista de Contatos (D25.1), com o negócio mais recente dele. */
export interface ContatoDaLista {
  id: string;
  nome: string;
  telefone: string | null;
  email: string | null;
  /** `contacts.source` (item 11). */
  origem: string | null;
  /** `tracking_links.campaign_name` do link que trouxe o contato, senão o `ad_campaign_name` do negócio mais recente (item 11). */
  campanha: string | null;
  etapaId: string | null;
  etapaNome: string | null;
  etapaTipo: 'open' | 'won' | 'lost' | null;
  /** Dono do negócio mais recente (o contato não tem responsável próprio). */
  responsavel: string | null;
  ultimaInteracao: string | null;
  criadoEm: string;
}

const tipoDaEtapa = (kind: unknown): 'open' | 'won' | 'lost' => (kind === 'won' || kind === 'lost' ? kind : 'open');

// D25.2 · Contatos paginados no banco (F38). Desde a R1 (F43), as três leituras
// abaixo chamam as funções da main (`searchContactIds`, `fetchContatosResumo`,
// `fetchContatosPagina`) e só guardam o envelope `{ ok }` desta tela. `contatos_resumo` e
// `contatos_lista` são SECURITY DEFINER: quem limita é a própria função (`has_tenant_role`;
// o agent só vê o que `agent_sees_contact`/`agent_sees_deal` deixam), não a RLS.

/** Recorte da lista: ids da busca (`null` = sem busca; `[]` = nada) e o período em datas
 *  locais do fuso da empresa, pontas inclusivas (`null` = sem limite). */
export interface RecorteDosContatos {
  ids: string[] | null;
  de: string | null;
  ate: string | null;
  /** #35 (PORT-A2, e89): opcional — sem ele, a chamada não leva `p_anuncio`. */
  anuncio?: string | null;
}
/** Ordem no banco (`contatos_lista.p_ordem`): criação mais nova, mais antiga, ou nome. */
export type OrdemNoBanco = 'recent' | 'oldest' | 'name';
// R1: `CONTATOS_POR_PAGINA`, `ResumoDosContatos` e `rpcSemTipo` são os da main (topo do arquivo).
/** Uma linha da página, como a `contatos_lista` devolve. */
export interface LinhaDaPaginaDeContatos {
  id: string;
  nome: string;
  telefone: string | null;
  email: string | null;
  etapaId: string | null;
  etapaNome: string | null;
  ultimaInteracao: string | null;
  criadoEm: string;
}
/** O que a página completa pelo lote dos ids dela (D25.2). */
export interface ComplementoDaPagina {
  porContato: Record<string, { origem: string | null; campanha: string | null; responsavel: string | null }>;
  /** `pipeline_stages.kind` das etapas que a página mostra. */
  tipoDaEtapa: Record<string, 'open' | 'won' | 'lost'>;
}

/** F43 (R1): a busca é o `searchContactIds` da main (`search_contacts`,
 *  INVOKER: a RLS de quem chama) · contrato do backend · contratos-front-1111 item 14.
 *  Fica só o envelope `{ ok }` desta tela, porque a da main lança. Termo vazio: nada, sem
 *  ir ao banco. Nunca lança. */
// Front novo · envelope de searchContactIds (api.ts:1368)
export async function buscarIdsDosContatos(termo: string, limite = 200): Promise<{ ok: true; ids: string[] } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    return { ok: true, ids: await api.searchContactIds(termo, limite) };
  } catch (e) {
    const code = codigoDoErro(e);
    console.error('[API] buscarIdsDosContatos falhou:', { code });
    return { ok: false, error: code === '42501' ? 'forbidden' : 'unknown' };
  }
}

/** #10 (PORT-A2, e48): busca no servidor da lista de conversas do Atendimento — os contatos
 *  que `searchContactIds` achou (nome/apelido sem acento, telefone; RLS de quem chama) e as
 *  conversas ATIVAS deles, pelo `fetchConversationsOfContacts`. Sem termo, nada (a tela volta
 *  para a lista paginada). Nunca lança. */
export async function buscarConversas(termo: string): Promise<{ ok: true; conversas: UIConversation[] } | { ok: false; error: 'forbidden' | 'unknown' }> {
  if (!termo.trim()) return { ok: true, conversas: [] };
  const ids = await buscarIdsDosContatos(termo);
  if ('error' in ids) return { ok: false, error: ids.error };
  try {
    return { ok: true, conversas: await api.fetchConversationsOfContacts(ids.ids) };
  } catch (e) {
    const code = codigoDoErro(e);
    console.error('[API] buscarConversas falhou:', { code });
    return { ok: false, error: code === '42501' ? 'forbidden' : 'unknown' };
  }
}

/** F43 (R1): as abas são o `fetchContatosResumo` da main
 *  (`contatos_resumo`, com a busca e o período). Fica só o envelope `{ ok }`, porque a
 *  da main lança. Nunca lança. */
// Front novo · envelope de fetchContatosResumo (api.ts:1380)
export async function lerResumoDosContatos(r: RecorteDosContatos): Promise<{ ok: true; resumo: ResumoDosContatos } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    return { ok: true, resumo: await api.fetchContatosResumo({ ids: r.ids, from: r.de, to: r.ate, anuncio: r.anuncio }) };
  } catch (e) {
    const code = codigoDoErro(e);
    console.error('[API] lerResumoDosContatos falhou:', { code });
    return { ok: false, error: code === '42501' ? 'forbidden' : 'unknown' };
  }
}

/** F43 (R1): a página é o `fetchContatosPagina` da main (`contatos_lista`,
 *  50 por página; lá a página começa em 0, aqui em 1). Ficam o envelope `{ ok }`, porque a
 *  da main lança, e os nomes desta tela. Nunca lança. */
// Front novo · envelope de fetchContatosPagina (api.ts:1391)
export async function lerPaginaDosContatos(
  r: RecorteDosContatos & { etapaId: string | null; semEtapa: boolean; ordem: OrdemNoBanco; pagina: number },
): Promise<{ ok: true; linhas: LinhaDaPaginaDeContatos[] } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    const contatos = await api.fetchContatosPagina({
      ids: r.ids,
      from: r.de,
      to: r.ate,
      stageId: r.etapaId,
      semEtapa: r.semEtapa,
      ordem: r.ordem,
      pagina: Math.max(0, r.pagina - 1),
      anuncio: r.anuncio,
    });
    return {
      ok: true,
      linhas: contatos.map((c) => ({
        id: c.id,
        nome: c.name || 'Sem nome',
        telefone: c.phone || null,
        email: c.email || null,
        etapaId: c.stageId ?? null,
        etapaNome: c.stageName ?? null,
        ultimaInteracao: c.lastContact ?? null,
        criadoEm: c.createdAt ?? '',
      })),
    };
  } catch (e) {
    const code = codigoDoErro(e);
    console.error('[API] lerPaginaDosContatos falhou:', { code });
    return { ok: false, error: code === '42501' ? 'forbidden' : 'unknown' };
  }
}

/** O que a `contatos_lista` não traz, só para os ids da página (lote, como o antigo faz no
 *  Pipeline em b180b86): origem e campanha do link (`contacts.source`,
 *  `tracking_links.campaign_name`) e, do negócio mais recente, a campanha do anúncio e o
 *  dono — as colunas que a lista da D25.1 lia de todos — mais o `kind` das etapas da página, como
 *  a `lerFunilDoPeriodo` (item 1). Uma falha em qualquer das três volta como erro. Nunca lança. */
// Front novo · contrato do backend · contratos-front-1111 item 11
export async function lerComplementoDaPagina(contatoIds: string[], etapaIds: string[]): Promise<{ ok: true; complemento: ComplementoDaPagina } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    if (contatoIds.length === 0) return { ok: true, complemento: { porContato: {}, tipoDaEtapa: {} } };
    type LinhaDoContato = { id: string; source: string | null; link: { campaign_name: string | null } | null };
    type LinhaDoNegocio = { contact_id: string | null; ad_campaign_name: string | null; owner: { name: string | null } | null };
    const [contatos, negocios, etapas] = await Promise.all([
      supabase
        .from('contacts')
        .select('id, source, link:tracking_links(campaign_name)')
        .eq('tenant_id', tenantId)
        .in('id', contatoIds) as unknown as PromiseLike<{ data: LinhaDoContato[] | null; error: unknown }>,
      supabase
        .from('deals')
        .select('contact_id, ad_campaign_name, owner:team_members(name)')
        .eq('tenant_id', tenantId)
        .in('contact_id', contatoIds)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true }) as unknown as PromiseLike<{ data: LinhaDoNegocio[] | null; error: unknown }>,
      etapaIds.length
        ? (supabase.from('pipeline_stages').select('id, kind').eq('tenant_id', tenantId).in('id', etapaIds) as unknown as PromiseLike<{ data: { id: string; kind: string | null }[] | null; error: unknown }>)
        : Promise.resolve({ data: [] as { id: string; kind: string | null }[], error: null }),
    ]);
    for (const r of [contatos, negocios, etapas]) if (r.error) throw r.error;
    // Do mais recente para o mais antigo: o primeiro de cada contato é o atual.
    const maisRecente = new Map<string, LinhaDoNegocio>();
    for (const n of negocios.data ?? []) if (n.contact_id && !maisRecente.has(n.contact_id)) maisRecente.set(n.contact_id, n);
    const porContato: ComplementoDaPagina['porContato'] = {};
    for (const c of contatos.data ?? []) {
      const n = maisRecente.get(c.id);
      porContato[c.id] = { origem: c.source, campanha: c.link?.campaign_name || n?.ad_campaign_name || null, responsavel: n?.owner?.name ?? null };
    }
    const tipo: ComplementoDaPagina['tipoDaEtapa'] = {};
    for (const e of etapas.data ?? []) tipo[e.id] = tipoDaEtapa(e.kind);
    return { ok: true, complemento: { porContato, tipoDaEtapa: tipo } };
  } catch (e) {
    const code = codigoDoErro(e);
    console.error('[API] lerComplementoDaPagina falhou:', { code });
    return { ok: false, error: code === '42501' ? 'forbidden' : 'unknown' };
  }
}

/** Um contato aberto no painel (D25.1). */
export interface ContatoDoPainel {
  id: string;
  nome: string;
  telefone: string | null;
  email: string | null;
  origem: string | null;
  campanha: string | null;
  criadoEm: string;
}

/** Contato por id + `tenant_id`, sem os apagados (item 5). `contato: null` = não existe,
 *  foi apagado ou a RLS de quem chama não o mostra (agent vê só os dele). Nunca lança. */
// Front novo · contrato do backend · contratos-front-1111 item 12
export async function lerContato(contactId: string): Promise<{ ok: true; contato: ContatoDoPainel | null } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    type Linha = { id: string; name: string | null; call_name: string | null; phone_number: string | null; email: string | null; source: string | null; created_at: string; link: { campaign_name: string | null } | null };
    const { data, error } = (await supabase
      .from('contacts')
      .select('id, name, call_name, phone_number, email, source, created_at, link:tracking_links(campaign_name)')
      .eq('id', contactId)
      .eq('tenant_id', tenantId)
      .is('deleted_at', null)
      .maybeSingle()) as unknown as { data: Linha | null; error: { code?: string } | null };
    if (error) {
      console.error('[API] lerContato falhou:', { code: error.code });
      return { ok: false, error: error.code === '42501' ? 'forbidden' : 'unknown' };
    }
    if (!data) return { ok: true, contato: null };
    return {
      ok: true,
      contato: {
        id: data.id,
        nome: data.name || data.call_name || data.phone_number || 'Sem nome',
        telefone: data.phone_number,
        email: data.email || null,
        origem: data.source,
        campanha: data.link?.campaign_name || null,
        criadoEm: data.created_at,
      },
    };
  } catch (e) {
    console.error('[API] lerContato falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: 'unknown' };
  }
}

/** Um negócio do contato (D25.1), do mais recente para o mais antigo. */
export interface NegocioDoContato {
  id: string;
  titulo: string;
  empresa: string | null;
  valor: number | null;
  etapaNome: string | null;
  etapaTipo: 'open' | 'won' | 'lost' | null;
  responsavel: string | null;
  plataforma: string | null;
  campanha: string | null;
  criadoEm: string;
}

/** Negócios do contato: `deals` por `contact_id` + `tenant_id`, com a etapa, o dono e a
 *  atribuição de anúncio (`ad_platform`, `ad_campaign_name`, item 11). Nunca lança. */
// Front novo · contrato do backend · contratos-front-1111 item 13
export async function lerNegociosDoContato(contactId: string): Promise<{ ok: true; negocios: NegocioDoContato[] } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    type Linha = { id: string; title: string | null; company: string | null; value: number | null; ad_platform: string | null; ad_campaign_name: string | null; created_at: string; stage: { title: string; kind: string | null } | null; owner: { name: string | null } | null };
    const { data, error } = (await supabase
      .from('deals')
      .select('id, title, company, value, ad_platform, ad_campaign_name, created_at, stage:pipeline_stages(title, kind), owner:team_members(name)')
      .eq('contact_id', contactId)
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })) as unknown as { data: Linha[] | null; error: { code?: string } | null };
    if (error) {
      console.error('[API] lerNegociosDoContato falhou:', { code: error.code });
      return { ok: false, error: error.code === '42501' ? 'forbidden' : 'unknown' };
    }
    return {
      ok: true,
      negocios: (data ?? []).map((d) => ({
        id: d.id,
        titulo: d.title ?? '',
        empresa: d.company || null,
        valor: d.value === null || d.value === undefined ? null : Number(d.value),
        etapaNome: d.stage?.title ?? null,
        etapaTipo: d.stage ? tipoDaEtapa(d.stage.kind) : null,
        responsavel: d.owner?.name ?? null,
        plataforma: d.ad_platform,
        campanha: d.ad_campaign_name,
        criadoEm: d.created_at,
      })),
    };
  } catch (e) {
    console.error('[API] lerNegociosDoContato falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: 'unknown' };
  }
}

/** igual à leitura de `conversations` do `fetchPipeline` (src/services/api.ts
 *  da origin/main, a que monta o `conversationId` do card): `id, contact_id` por
 *  `contact_id` + `tenant_id`. `conversaId: null` = o contato não tem conversa (ou a RLS
 *  não a mostra). Nunca lança. */
// Front novo · igual a src/services/api.ts:1034
export async function lerConversaDoContato(contactId: string): Promise<{ ok: true; conversaId: string | null } | { ok: false; error: 'unknown' }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { data, error } = await supabase
      .from('conversations')
      .select('id, contact_id')
      .eq('tenant_id', tenantId)
      .eq('contact_id', contactId)
      .order('id', { ascending: true })
      .limit(1);
    if (error) {
      console.error('[API] lerConversaDoContato falhou:', { code: error.code });
      return { ok: false, error: 'unknown' };
    }
    return { ok: true, conversaId: data?.[0]?.id ?? null };
  } catch (e) {
    console.error('[API] lerConversaDoContato falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: 'unknown' };
  }
}

// --- Front novo · ajudantes comuns das funções por tela (src/services/frente, F95) ---
export type ErroSimples = 'forbidden' | 'unknown';
export const erroSimples = (e: unknown): ErroSimples => (codigoDoErro(e) === '42501' ? 'forbidden' : 'unknown');
/** Escrita que voltou sem a linha (a RLS recusou em silêncio): recusa, nunca gravado. */
export const SEM_LINHA = { code: '42501' };
export type Resposta = PromiseLike<{ data: unknown; error: unknown }>;

// ---------- F63 · Arquivar empresa (só a equipe Wolf) ----------

/** Os números da prévia do "Arquivar empresa" (`fetchArchivePreview` da main). */
export type PreviaDoArquivamento = Awaited<ReturnType<typeof api.fetchArchivePreview>>;

/** F63: a prévia é o `fetchArchivePreview` da main (`platform_tenant_health`
 *  + `list_tenant_members`, que conferem `is_platform_admin()` no banco). Fica só o
 *  envelope `{ ok }`, porque a da main lança. Nunca lança. */
// Front novo · envelope de fetchArchivePreview (api.ts:2033)
export async function lerPreviaDoArquivamento(tenantId: string): Promise<{ ok: true; previa: PreviaDoArquivamento } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    return { ok: true, previa: await api.fetchArchivePreview(tenantId) };
  } catch (e) {
    const code = codigoDoErro(e);
    console.error('[API] lerPreviaDoArquivamento falhou:', { code });
    return { ok: false, error: code === '42501' ? 'forbidden' : 'unknown' };
  }
}

/** F63: arquivar é o `archiveTenant` da main (Edge `archive-tenant`, que chama a
 *  RPC com o JWT de quem clicou e confere a equipe Wolf e o nome no servidor). Erro = nada
 *  arquivado, com a frase da tela (`lib/arquivarEmpresa.ts`); o WhatsApp que não saiu
 *  volta como aviso. Nunca lança. */
// Front novo · envelope de archiveTenant (api.ts:2057)
export async function arquivarEmpresa(
  tenantId: string,
  nomeDigitado: string,
): Promise<{ ok: true; excluirApos: string | null; avisoDoWhatsapp: string | null } | { ok: false; mensagem: string }> {
  try {
    const r = await api.archiveTenant(tenantId, nomeDigitado);
    return { ok: true, excluirApos: r.purge_after, avisoDoWhatsapp: avisoDoWhatsapp(r.whatsapp) };
  } catch (e) {
    return { ok: false, mensagem: e instanceof ErroAoArquivar ? e.message : FALHA_AO_ARQUIVAR };
  }
}
