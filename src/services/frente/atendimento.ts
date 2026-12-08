// Funções do front novo só da rota do Atendimento (regra da tech lead de 13/11, PLANO-FRONT
// F109): importadas só pelo Atendimento, para não pesar no `api.ts` que todas as rotas
// baixam. As mesmas exigências do bloco "Front novo" do api.ts: marcador literal, try no
// corpo inteiro, `{ ok }`, filtro de tenant, colunas explícitas e log só com o código.
import { getActiveTenantId } from '@/lib/activeTenant';
import type { EstadoDoNegocio } from '@/lib/estadoDoNegocio';
import { ehRecusaDePermissao } from '@/lib/recusa';
import { supabase } from '@/integrations/supabase/client';
import { api } from '@/services/api';
import type { DealActivity, KanbanColumn } from '@/types';

const codigoDoErro = (e: unknown): string | null =>
  e && typeof e === 'object' && 'code' in e ? String((e as { code?: unknown }).code) : null;

/** F103: a empresa é API oficial (`nina_settings_public.whatsapp_api_oficial`, migration
 *  20261113200000: `cloud_api` E `phone_number_id` E token). Lê pelo `fetchTenantApiOficial`
 *  da main (leitor único com cache, a mesma linha do fuso; `tenant_id` na consulta), que
 *  lança: aqui fica só o envelope. Nunca lança. */
// Front novo · envelope de fetchTenantApiOficial (api.ts:3000)
export async function lerApiOficial(tenantId: string): Promise<{ ok: true; apiOficial: boolean } | { ok: false; error: 'unknown' }> {
  try {
    if (!tenantId) return { ok: false, error: 'unknown' };
    return { ok: true, apiOficial: await api.fetchTenantApiOficial(tenantId) };
  } catch (e) {
    console.error('[API] lerApiOficial falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: 'unknown' };
  }
}

/** #47 (e75): estado do negócio mais recente de cada contato (`id` → estado), em lote. Resposta
 *  sem erro mas sem linha de um contato = `null` guardado pelo chamador (sem negócio / sem acesso).
 *  Nunca lança. */
// Front novo · envelope de fetchEstadoDosNegocios (api.ts:2899)
export async function lerEstadosDosNegocios(tenantId: string, contactIds: string[]): Promise<{ ok: true; estados: Record<string, EstadoDoNegocio> } | { ok: false; codigo: string }> {
  try {
    if (!daEmpresaAtiva(tenantId)) return { ok: false, codigo: 'desconhecido' };
    return await api.fetchEstadoDosNegocios(tenantId, contactIds);
  } catch (e) {
    console.error('[API] lerEstadosDosNegocios falhou:', { code: codigoDoErro(e) });
    return { ok: false, codigo: 'desconhecido' };
  }
}

// ---------- F155 · o negócio da conversa no painel do contato ----------
// Igual ao painel do lead da main (ChatInterface.tsx:133-217): o negócio ABERTO mais recente do
// contato, as etapas da empresa, as tarefas do negócio e o valor. Só leem ou gravam se a empresa
// ativa for a da tela (as funções da main usam a ativa): resposta de outra empresa nunca chega.

const daEmpresaAtiva = (tenantId: string) => !!tenantId && getActiveTenantId() === tenantId;

export type NegocioDaConversa = { id: string; stageId: string; ownerId: string | null; value: number | null };

/** O negócio aberto mais recente do contato (sem Ganho nem Perdido), ou `null`. Nunca lança. */
// Front novo · envelope de fetchDealForContact (api.ts:2919)
export async function lerNegocioDaConversa(tenantId: string, contactId: string): Promise<{ ok: true; negocio: NegocioDaConversa | null } | { ok: false; error: 'unknown' }> {
  try {
    if (!daEmpresaAtiva(tenantId) || !contactId) return { ok: false, error: 'unknown' };
    return { ok: true, negocio: await api.fetchDealForContact(contactId) };
  } catch (e) {
    console.error('[API] lerNegocioDaConversa falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: 'unknown' };
  }
}

/** As etapas ativas da empresa, em ordem (as mesmas do Pipeline). Nunca lança. */
// Front novo · envelope de fetchPipelineStages (api.ts:1992)
export async function lerEtapasDaEmpresa(tenantId: string): Promise<{ ok: true; etapas: KanbanColumn[] } | { ok: false; error: 'unknown' }> {
  try {
    if (!daEmpresaAtiva(tenantId)) return { ok: false, error: 'unknown' };
    return { ok: true, etapas: await api.fetchPipelineStages() };
  } catch (e) {
    console.error('[API] lerEtapasDaEmpresa falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: 'unknown' };
  }
}

/** As tarefas do negócio (a tela mostra a pendente com data mais cedo). Nunca lança. */
// Front novo · envelope de fetchDealActivities (api.ts:2683)
export async function lerTarefasDoNegocio(tenantId: string, dealId: string): Promise<{ ok: true; tarefas: DealActivity[] } | { ok: false; error: 'unknown' }> {
  try {
    if (!daEmpresaAtiva(tenantId) || !dealId) return { ok: false, error: 'unknown' };
    return { ok: true, tarefas: await api.fetchDealActivities(dealId) };
  } catch (e) {
    console.error('[API] lerTarefasDoNegocio falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: 'unknown' };
  }
}

/** O valor do negócio (`deals.value`; nulo = sem valor), como o LeadValueField da main
 *  (lib/valorDoDeal.ts:41, `salvarValorDoDeal`). Escrita sem linha (RLS) ou recusa de permissão
 *  volta como `sem_permissao`; o resto, `desconhecido`. A tela mostra a frase fixa, nunca o
 *  texto do servidor. Nunca lança. */
// Front novo · envelope de updateDeal (api.ts:2283)
export async function salvarValorDoNegocio(
  tenantId: string,
  dealId: string,
  valor: number | null,
): Promise<{ ok: true; valor: number | null } | { ok: false; codigo: 'sem_permissao' | 'desconhecido' }> {
  try {
    if (!daEmpresaAtiva(tenantId) || !dealId) return { ok: false, codigo: 'desconhecido' };
    // A coluna aceita nulo ("sem valor"); a assinatura do updateDeal diz number.
    const gravado = await api.updateDeal(dealId, { value: valor as number });
    return { ok: true, valor: gravado.value == null ? null : Number(gravado.value) };
  } catch (e) {
    console.error('[API] salvarValorDoNegocio falhou:', { code: codigoDoErro(e) });
    return { ok: false, codigo: ehRecusaDePermissao(e) ? 'sem_permissao' : 'desconhecido' };
  }
}

// ---------- F155b · as notas do contato (tabela `notes`) ----------
// Igual ao LeadNotes da main (lead/LeadNotes.tsx): nota é texto livre, não vira atividade, não se
// edita nem se apaga (UPDATE/DELETE recusados por desenho). Quem grava é a pessoa logada
// (`author_id = auth.uid()`: a policy recusa qualquer outro). Ler: owner/admin/viewer a empresa
// toda, agent só os contatos que vê; gravar: owner/admin, e agent nos contatos que vê
// (supabase/migrations/20260927233100). `notes` não está nos tipos gerados nem no 05-BACKEND
// (PLANO-FRONT F161): tipagem local, como na main.

export type NotaDoContato = { id: string; body: string; author_id: string | null; created_at: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tabelaDeNotas = () => (supabase.from('notes' as never) as any);

/** As notas do contato, da mais nova para a mais antiga. Nunca lança. */
// Front novo · igual a lead/LeadNotes.tsx:80-88 (origin/main)
export async function lerNotasDoContato(tenantId: string, contactId: string): Promise<{ ok: true; notas: NotaDoContato[] } | { ok: false; error: 'unknown' }> {
  try {
    if (!daEmpresaAtiva(tenantId) || !contactId) return { ok: false, error: 'unknown' };
    const { data, error } = await tabelaDeNotas()
      .select('id, body, author_id, created_at')
      .eq('contact_id', contactId)
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return { ok: true, notas: (data ?? []) as NotaDoContato[] };
  } catch (e) {
    console.error('[API] lerNotasDoContato falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: 'unknown' };
  }
}

/** Grava a nota no contato (com a conversa e o negócio aberto, se houver; sem negócio,
 *  `deal_id` nulo, como a main). O texto nunca vai para o log. Nunca lança. */
// Front novo · igual a lead/LeadNotes.tsx:30-51 (origin/main, insertLeadNote)
export async function gravarNota(
  tenantId: string,
  nota: { contactId: string; conversationId: string | null; dealId: string | null; authorId: string; body: string },
): Promise<{ ok: true; nota: NotaDoContato } | { ok: false; codigo: 'sem_permissao' | 'desconhecido' }> {
  try {
    if (!daEmpresaAtiva(tenantId) || !nota.contactId || !nota.authorId || !nota.body.trim()) return { ok: false, codigo: 'desconhecido' };
    const { data, error } = await tabelaDeNotas()
      .insert({
        tenant_id: tenantId,
        contact_id: nota.contactId,
        conversation_id: nota.conversationId,
        deal_id: nota.dealId,
        author_id: nota.authorId,
        body: nota.body.trim(),
      })
      .select('id, body, author_id, created_at')
      .single();
    if (error || !data) throw error ?? { code: 'sem_linha' };
    return { ok: true, nota: data as NotaDoContato };
  } catch (e) {
    console.error('[API] gravarNota falhou:', { code: codigoDoErro(e) });
    return { ok: false, codigo: ehRecusaDePermissao(e) ? 'sem_permissao' : 'desconhecido' };
  }
}
