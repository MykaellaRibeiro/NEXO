// F95 (13/11, decisão da tech lead): as funções da tela Atividades (/atividades) saem do src/services/api.ts e
// ficam aqui, importadas só pela rota dela (o chunk do api.ts, que toda rota baixa, não as
// carrega mais). Mesmas regras do bloco "Front novo": marcador literal acima de cada export,
// corpo inteiro no try, { ok }, filtro de tenant, colunas explícitas, log só com o código.
// Os ajudantes comuns (codigoDoErro, rpcSemTipo, erroSimples, SEM_LINHA) ficam no api.ts.
import { getActiveTenantId } from '@/lib/activeTenant';
import { api, codigoDoErro, type TenantActivity, type TenantFeedItem } from '@/services/api';
import type { DealActivity } from '@/types';

// --- Front novo · ATIVIDADES ---
// Atividades (S2, /atividades): o que src/pages/Activities.tsx da origin/main lê e grava —
// a agenda do tenant com os contadores, as "Movimentações" de 30 dias, concluir/reabrir e
// reagendar — mais o "Nova atividade" (`CriarAtividade`), que a main só faz no drawer do
// negócio (Kanban.tsx:559-597) e aqui escolhe o negócio pela busca do quadro. Cada função é
// o envelope `{ ok }` da função da main que já está neste arquivo (as da main lançam); a
// RLS de `deal_activities` (owner/admin tudo, agent os negócios que vê, viewer só lê) é
// quem tranca. Nunca lançam; o log desta seção leva só o código do erro.

/** Janela da agenda e das "Movimentações" (Activities.tsx:24 da origin/main, FEED_DAYS). */
export const DIAS_DA_JANELA = 30;
export type ErroDaAtividade = 'forbidden' | 'unknown';

/** Zero linha gravada (`assertWrote`: PGRST116 ou sem a linha de volta) e 42501 viram
 *  'forbidden': a atividade não é desta empresa, sumiu ou a RLS recusou. */
const erroDaAtividade = (e: unknown): ErroDaAtividade => {
  if (codigoDoErro(e) === '42501') return 'forbidden';
  const m = e instanceof Error ? e.message : '';
  return m.startsWith('Nenhuma linha foi atualizada') || m.startsWith('Nada foi gravado') ? 'forbidden' : 'unknown';
};

/** Front novo · envelope de fetchTenantActivities (api.ts:2727) da origin/main (aqui,
 *  api.ts:2727), com as concluídas dos últimos 30 dias. Sem fuso na empresa, a da main
 *  lança com "nina_settings" na mensagem; aqui vira 'sem_fuso', como a tela da main faz
 *  (src/pages/Activities.tsx:82). Nunca lança. */
export async function lerAtividades(): Promise<{ ok: true; atividades: TenantActivity[]; fuso: string } | { ok: false; error: 'sem_fuso' | ErroDaAtividade }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    const r = await api.fetchTenantActivities({ completedSinceDays: DIAS_DA_JANELA });
    return { ok: true, atividades: r.activities, fuso: r.timezone };
  } catch (e) {
    const semFuso = e instanceof Error && !codigoDoErro(e) && e.message.includes('nina_settings');
    console.error('[API] lerAtividades falhou:', { code: semFuso ? 'sem_fuso' : codigoDoErro(e) });
    return { ok: false, error: semFuso ? 'sem_fuso' : erroDaAtividade(e) };
  }
}

/** Front novo · envelope de fetchTenantActivityFeed (api.ts:2764) da origin/main (aqui,
 *  api.ts:2764): `tenant_activity_feed` desde `desde` (instante), mais recente primeiro.
 *  Nunca lança. */
export async function lerMovimentacoes(desde: string): Promise<{ ok: true; itens: TenantFeedItem[] } | { ok: false; error: ErroDaAtividade }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    return { ok: true, itens: await api.fetchTenantActivityFeed(desde) };
  } catch (e) {
    console.error('[API] lerMovimentacoes falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroDaAtividade(e) };
  }
}

/** Front novo · envelope de updateDealActivity (api.ts:2808) da origin/main (aqui,
 *  api.ts:2808) com `isCompleted`: concluir grava `completed_at` junto; reabrir o
 *  limpa. Nunca lança. */
export async function concluirAtividade(id: string, feita: boolean): Promise<{ ok: true } | { ok: false; error: ErroDaAtividade }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    await api.updateDealActivity(id, { isCompleted: feita });
    return { ok: true };
  } catch (e) {
    console.error('[API] concluirAtividade falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroDaAtividade(e) };
  }
}

/** Front novo · envelope de updateDealActivity (api.ts:2808) da origin/main (aqui,
 *  api.ts:2808) com `scheduledAt`: o instante já vem do dia e da hora no fuso da empresa
 *  (`instanteNoFuso`, como Activities.tsx:136-138). Nunca lança. */
export async function reagendarAtividade(id: string, quando: string): Promise<{ ok: true } | { ok: false; error: ErroDaAtividade }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    await api.updateDealActivity(id, { scheduledAt: quando });
    return { ok: true };
  } catch (e) {
    console.error('[API] reagendarAtividade falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroDaAtividade(e) };
  }
}

/** Front novo · envelope de createDealActivity (api.ts:2774) da origin/main (aqui,
 *  api.ts:2774). `autorId` é o `team_members.id` de quem cria (Kanban.tsx:574-576: sai
 *  da equipe pelo `user_id`); sem ele, sem autor, como a main. Nunca lança. */
export async function criarAtividade(a: {
  negocioId: string;
  tipo: DealActivity['type'];
  titulo: string;
  descricao: string | null;
  quando: string;
  autorId: string | null;
}): Promise<{ ok: true; id: string } | { ok: false; error: ErroDaAtividade }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    const criada = await api.createDealActivity({
      dealId: a.negocioId,
      type: a.tipo,
      title: a.titulo.trim(),
      description: a.descricao?.trim() || undefined,
      scheduledAt: a.quando,
      createdBy: a.autorId ?? undefined,
    });
    return { ok: true, id: criada.id };
  } catch (e) {
    console.error('[API] criarAtividade falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroDaAtividade(e) };
  }
}

/** Um negócio que a busca do "Nova atividade" devolve. */
export interface NegocioDaBusca {
  id: string;
  titulo: string;
  contato: string | null;
  etapa: string;
}
/** Quantos de cada etapa a busca pede (a `pipeline_lista` pagina por etapa). */
const NEGOCIOS_POR_ETAPA_NA_BUSCA = 5;

/** Front novo · envelope de fetchPipelineStages (api.ts:1992) e fetchPipelinePaginas
 *  (api.ts:1980) da origin/main (aqui, api.ts:1992 e 1980): a busca do quadro do
 *  Pipeline (`pipeline_lista` com `p_busca`, a mesma regra do filtro de lá, com a
 *  visibilidade de quem busca), os primeiros de cada etapa. Termo vazio: os mais
 *  recentes de cada etapa. Nunca lança. */
export async function buscarNegocios(termo: string): Promise<{ ok: true; negocios: NegocioDaBusca[] } | { ok: false; error: ErroDaAtividade }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    const etapas = await api.fetchPipelineStages();
    if (etapas.length === 0) return { ok: true, negocios: [] };
    const negocios = await api.fetchPipelinePaginas(
      { busca: termo.trim() || null, ownerId: null, semDono: false, from: null, to: null },
      etapas.map((e) => ({ stageId: e.id, offset: 0, limit: NEGOCIOS_POR_ETAPA_NA_BUSCA })),
    );
    const nomeDaEtapa = new Map(etapas.map((e) => [e.id, e.title]));
    return {
      ok: true,
      negocios: negocios.map((d) => ({ id: d.id, titulo: d.title, contato: d.contactName?.trim() || null, etapa: (d.stageId && nomeDaEtapa.get(d.stageId)) || d.stage })),
    };
  } catch (e) {
    console.error('[API] buscarNegocios falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroDaAtividade(e) };
  }
}
