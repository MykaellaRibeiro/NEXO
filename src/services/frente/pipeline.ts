// Funções do front novo só da rota /pipeline (regra da tech lead de 13/11, PLANO-FRONT F109):
// importadas só por ela. As mesmas exigências do bloco "Front novo" do api.ts: marcador
// literal, try no corpo inteiro, `{ ok }`, filtro de tenant, colunas explícitas e log só com o
// código.
import { supabase } from '@/integrations/supabase/client';
import { getActiveTenantId } from '@/lib/activeTenant';
import { codigoDaRecusa, ehRecusaDePermissao, type CodigoDoPipeline } from '@/lib/pipeline';
import { api, codigoDoErro } from '@/services/api';
import type { Deal } from '@/types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** F108 · `/pipeline?deal=<id>`: um negócio só, no formato do quadro, mesmo fora das páginas
 *  carregadas (Kanban.tsx:244-255 da origin/main). A função da main lê a empresa ATIVA com o
 *  `tenant_id` explícito (colunas nomeadas); aqui só lê se a ativa for a da tela, e id que não
 *  é uuid nem vai ao banco. Sem linha (outra empresa, sem acesso, apagado): `negocio: null`.
 *  Nunca lança. */
// Front novo · envelope de fetchPipeline (api.ts:1907)
export async function lerNegocioDoLink(tenantId: string, dealId: string): Promise<{ ok: true; negocio: Deal | null } | { ok: false; error: 'unknown' }> {
  try {
    if (!tenantId || getActiveTenantId() !== tenantId) return { ok: false, error: 'unknown' };
    if (!UUID.test(dealId)) return { ok: true, negocio: null };
    const [negocio] = await api.fetchPipeline({ dealId });
    return { ok: true, negocio: negocio ?? null };
  } catch (e) {
    console.error('[API] lerNegocioDoLink falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: 'unknown' };
  }
}

// F155: o fechamento (produto ativo, busca de produtos, Ganho e Perdido) é comum ao Pipeline e ao
// Atendimento e mora em `./negocio.ts`; o Pipeline continua importando daqui.
export { buscarProdutosDaVenda, fecharNegocio, temProdutoAtivo } from './negocio';

const daEmpresaAtiva = (tenantId: string) => !!tenantId && getActiveTenantId() === tenantId;

/** Os campos do negócio que o painel edita (EditDealModal.tsx:77-88 da origin/main). */
export type CamposDoNegocio = Partial<{ title: string; company: string; value: number | null; priority: Deal['priority']; tags: string[]; owner_id: string | null }>;
/** O que o banco aceitou, no formato do quadro. */
export type NegocioGravado = { title: string; company: string; priority: Deal['priority']; tags: string[]; ownerId: string | undefined };
const PRIORIDADES: readonly Deal['priority'][] = ['low', 'medium', 'high'];

/** F183 e F184 · Grava campos do negócio pelo `updateDeal` (o mesmo do EditDealModal.tsx:108 da
 *  origin/main: `deals` com o `tenant_id`, colunas nomeadas, falha alta quando não grava
 *  nada). Só grava se a ativa for a da tela. Devolve o que o banco ACEITOU. A recusa volta
 *  como código (a escrita que não pegou linha é a RLS: `papel_negado`); o log leva só o
 *  código do Postgres. Nunca lança. */
// Front novo · envelope de updateDeal (api.ts:2283)
export async function editarNegocio(
  tenantId: string,
  dealId: string,
  campos: CamposDoNegocio,
): Promise<{ ok: true; gravado: NegocioGravado } | { ok: false; codigo: CodigoDoPipeline }> {
  try {
    if (!daEmpresaAtiva(tenantId)) return { ok: false, codigo: 'tenant_obrigatorio' };
    // A assinatura do updateDeal diz `owner_id: string | null` e `priority: string`; o resto igual.
    // `value` nulo é "sem valor" (a coluna aceita; a assinatura do updateDeal diz number).
    const g = await api.updateDeal(dealId, campos as Parameters<typeof api.updateDeal>[1]);
    return {
      ok: true,
      gravado: {
        title: String(g.title ?? ''),
        company: String(g.company ?? ''),
        priority: PRIORIDADES.includes(g.priority as Deal['priority']) ? (g.priority as Deal['priority']) : 'medium',
        tags: Array.isArray(g.tags) ? g.tags.map(String) : [],
        ownerId: g.owner_id ?? undefined,
      },
    };
  } catch (e) {
    console.error('[API] editarNegocio falhou:', { code: codigoDoErro(e) });
    return { ok: false, codigo: ehRecusaDePermissao(e) ? 'papel_negado' : codigoDaRecusa(e) };
  }
}

/** F184 · Trocar o responsável de um negócio COM conversa vai pela `transfer_conversation`, como o
 *  EditDealModal.tsx:103-105 da origin/main: conversa e todos os negócios do contato juntos, com
 *  log, numa transação (a RPC prova o papel e que a conversa e o membro são da empresa). Nulo
 *  desatribui. Só se a ativa for a da tela. A recusa volta como código; o log, só o código.
 *  Nunca lança. */
// Front novo · envelope de transferConversation (api.ts:3224)
export async function transferirResponsavel(
  tenantId: string,
  conversationId: string,
  memberId: string | null,
): Promise<{ ok: true } | { ok: false; codigo: CodigoDoPipeline }> {
  try {
    if (!daEmpresaAtiva(tenantId)) return { ok: false, codigo: 'tenant_obrigatorio' };
    await api.transferConversation(conversationId, memberId);
    return { ok: true };
  } catch (e) {
    console.error('[API] transferirResponsavel falhou:', { code: codigoDoErro(e) });
    return { ok: false, codigo: ehRecusaDePermissao(e) ? 'papel_negado' : codigoDaRecusa(e) };
  }
}

// F185 · "Novo negócio" (CreateDealModal.tsx da origin/main), em passos, SEM apagar negócio: confere
// o telefone na empresa, cria o contato, lê o negócio que o gatilho `auto_create_deal_on_contact`
// criou para ele e o completa (`editarNegocio` e, se preciso, `moverNegocio`); só cria o negócio
// se o gatilho não criou nenhum. Quem orquestra é o `usePipeline.criar`.

/** Já existe um contato (não apagado) com este telefone na empresa? Igual à main: o telefone
 *  como foi digitado. Só se a ativa for a da tela. Nunca lança. */
// Front novo · igual a src/components/CreateDealModal.tsx:142 da origin/main
export async function telefoneJaExiste(tenantId: string, telefone: string): Promise<{ ok: true; existe: boolean } | { ok: false; codigo: CodigoDoPipeline }> {
  try {
    if (!daEmpresaAtiva(tenantId)) return { ok: false, codigo: 'tenant_obrigatorio' };
    const { data, error } = await supabase
      .from('contacts')
      .select('id')
      .eq('phone_number', telefone)
      .eq('tenant_id', tenantId)
      .is('deleted_at', null)
      .limit(1);
    if (error) throw error;
    return { ok: true, existe: (data ?? []).length > 0 };
  } catch (e) {
    console.error('[API] telefoneJaExiste falhou:', { code: codigoDoErro(e) });
    return { ok: false, codigo: ehRecusaDePermissao(e) ? 'papel_negado' : 'desconhecido' };
  }
}

/** Cria o contato com o tenant explícito (sem ele, o gatilho escolhe a empresa mais antiga da
 *  pessoa). Telefone repetido que escapou da conferência (23505): `telefone_repetido`. Nunca
 *  lança. */
// Front novo · igual a src/components/CreateDealModal.tsx:157 da origin/main
export async function criarContatoDoNegocio(
  tenantId: string,
  contato: { nome: string; telefone: string; email: string | null; userId: string | null },
): Promise<{ ok: true; contactId: string } | { ok: false; codigo: CodigoDoPipeline | 'telefone_repetido' }> {
  try {
    if (!daEmpresaAtiva(tenantId)) return { ok: false, codigo: 'tenant_obrigatorio' };
    const { data, error } = await supabase
      .from('contacts')
      .insert({ name: contato.nome, phone_number: contato.telefone, email: contato.email, user_id: contato.userId, tenant_id: tenantId })
      .select('id')
      .single();
    if (error) throw error;
    return { ok: true, contactId: String(data.id) };
  } catch (e) {
    const code = codigoDoErro(e);
    console.error('[API] criarContatoDoNegocio falhou:', { code });
    return { ok: false, codigo: code === '23505' ? 'telefone_repetido' : ehRecusaDePermissao(e) ? 'papel_negado' : 'desconhecido' };
  }
}

/** O negócio aberto do contato (o que o gatilho criou), ou null. Nunca lança. */
// Front novo · envelope de fetchDealForContact (api.ts:2919)
export async function lerNegocioDoContato(tenantId: string, contactId: string): Promise<{ ok: true; negocio: { id: string; stageId: string } | null } | { ok: false; codigo: CodigoDoPipeline }> {
  try {
    if (!daEmpresaAtiva(tenantId)) return { ok: false, codigo: 'tenant_obrigatorio' };
    const d = await api.fetchDealForContact(contactId);
    return { ok: true, negocio: d ? { id: d.id, stageId: d.stageId } : null };
  } catch (e) {
    console.error('[API] lerNegocioDoContato falhou:', { code: codigoDoErro(e) });
    return { ok: false, codigo: ehRecusaDePermissao(e) ? 'papel_negado' : 'desconhecido' };
  }
}

/** Cria o negócio do contato (só quando o gatilho não criou nenhum). Nunca lança. */
// Front novo · envelope de createDeal (api.ts:2237)
export async function criarNegocioDoContato(
  tenantId: string,
  negocio: { contactId: string; stageId: string; titulo: string; empresa: string; valor: number | null; prioridade: Deal['priority']; responsavelId: string | null; tags: string[] },
): Promise<{ ok: true; dealId: string } | { ok: false; codigo: CodigoDoPipeline }> {
  try {
    if (!daEmpresaAtiva(tenantId)) return { ok: false, codigo: 'tenant_obrigatorio' };
    const d = await api.createDeal({
      contact_id: negocio.contactId,
      stage_id: negocio.stageId,
      title: negocio.titulo,
      company: negocio.empresa,
      // A coluna aceita nulo ("sem valor"); a assinatura do createDeal diz number.
      value: negocio.valor as number,
      priority: negocio.prioridade,
      tags: negocio.tags,
      owner_id: negocio.responsavelId ?? undefined,
    });
    return { ok: true, dealId: d.id };
  } catch (e) {
    console.error('[API] criarNegocioDoContato falhou:', { code: codigoDoErro(e) });
    return { ok: false, codigo: ehRecusaDePermissao(e) ? 'papel_negado' : codigoDaRecusa(e) };
  }
}
