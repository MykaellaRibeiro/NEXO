// Relatórios (/relatorios) · funções da tela (regra F95/F109: função de tela fica em
// src/services/frente/<tela>.ts, importada só pela rota dela). O que src/pages/Relatorios.tsx da
// origin/main lê e grava: o fuso da empresa, o relatório do período (`relatorio_periodo`; o
// agent recebe só a própria linha de vendedores — quem tranca é a RPC), "O que a IA viu"
// (`ai_insights`, RLS owner/admin), "Gerar agora" (Edge `insights-generate`) e as conversas de
// um achado. Cada função é o envelope { ok } da função da main que já está no api.ts (as da
// main lançam); a falha volta só com o código, e o log desta seção leva só o código.
import { getActiveTenantId } from '@/lib/activeTenant';
import type { DiasInsights, RelatorioInsights } from '@/lib/insights';
import type { RelatorioPeriodo } from '@/lib/relatorio';
import type { RelatorioAnuncios } from '@/lib/relatorioAnuncios';
import { api, codigoDoErro, erroSimples, type ConversaDoInsight, type ErroSimples } from '@/services/api';

/** Front novo · envelope de fetchTenantTimezone (api.ts:3332) da origin/main (aqui, a mesma
 *  linha): o fuso da empresa (`nina_settings_public`); vazio volta `null` — a tela não inventa
 *  fuso (a main caía em "America/Sao_Paulo", Relatorios.tsx:258-261). Nunca lança. */
export async function lerFusoDaEmpresa(): Promise<{ ok: true; fuso: string | null } | { ok: false; error: ErroSimples }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    return { ok: true, fuso: (await api.fetchTenantTimezone(tenantId)) || null };
  } catch (e) {
    console.error('[API] lerFusoDaEmpresa falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}

/** Front novo · envelope de fetchRelatorioPeriodo (api.ts:4662) da origin/main (aqui, a mesma
 *  linha): `relatorio_periodo(p_tenant_id, p_from, p_to)` com os dias da empresa. Resposta fora
 *  do contrato também é falha. Nunca lança. */
export async function lerRelatorio(de: string, ate: string): Promise<{ ok: true; relatorio: RelatorioPeriodo } | { ok: false; error: ErroSimples }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    return { ok: true, relatorio: await api.fetchRelatorioPeriodo(tenantId, de, ate) };
  } catch (e) {
    console.error('[API] lerRelatorio falhou:', { code: codigoDoErro(e) ?? 'fora_do_contrato' });
    return { ok: false, error: erroSimples(e) };
  }
}

/** Front novo · envelope de fetchRelatorioAnuncios (api.ts:4687) da origin/main (aqui, a mesma
 *  linha): `relatorio_anuncios(p_tenant_id, p_from, p_to)`, #22 (e73). 'sem_acesso' (agent) não é
 *  erro: a tela só esconde a seção. Resposta fora do contrato é falha. Nunca lança. */
export async function lerRelatorioAnuncios(de: string, ate: string): Promise<{ ok: true; relatorio: RelatorioAnuncios | 'sem_acesso' } | { ok: false; error: ErroSimples }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    return { ok: true, relatorio: await api.fetchRelatorioAnuncios(tenantId, de, ate) };
  } catch (e) {
    console.error('[API] lerRelatorioAnuncios falhou:', { code: codigoDoErro(e) ?? 'fora_do_contrato' });
    return { ok: false, error: erroSimples(e) };
  }
}

/** Front novo · envelope de fetchInsights (api.ts:4675) da origin/main (aqui, a mesma linha),
 *  com o último relatório (`ai_insights`, owner/admin pela RLS). Só os relatórios: o fuso que
 *  ela devolve cai em "America/Sao_Paulo" quando falta; a tela usa o `lerFusoDaEmpresa`.
 *  Nunca lança. */
export async function lerAnalisesDaIa(): Promise<{ ok: true; relatorios: RelatorioInsights[] } | { ok: false; error: ErroSimples }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    return { ok: true, relatorios: (await api.fetchInsights(tenantId, 1)).relatorios };
  } catch (e) {
    console.error('[API] lerAnalisesDaIa falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}

/** Front novo · envelope de gerarInsights (api.ts:4695) da origin/main (aqui, a mesma linha):
 *  a Edge `insights-generate` ({ tenant_id, dias }; owner/admin, conferido no servidor). Só por
 *  clique em "Gerar agora", nunca ao abrir a tela. Devolve o código para `mensagemDoGerar`
 *  (lib/insights). Nunca lança. */
export async function gerarAnaliseDaIa(dias: DiasInsights): Promise<{ ok: true } | { ok: false; codigo: string | null; message?: string }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, codigo: null };
    const r = await api.gerarInsights(tenantId, dias);
    return r.ok ? { ok: true } : r;
  } catch (e) {
    console.error('[API] gerarAnaliseDaIa falhou:', { code: codigoDoErro(e) ?? 'lançou' });
    return { ok: false, codigo: null };
  }
}

/** Front novo · envelope de fetchConversasDoInsight (api.ts:4721) da origin/main (aqui, a
 *  mesma linha): as conversas de um achado, com o nome do contato, só da empresa. Nunca lança. */
export async function lerConversasDaAnalise(ids: string[]): Promise<{ ok: true; conversas: ConversaDoInsight[] } | { ok: false; error: ErroSimples }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    return { ok: true, conversas: await api.fetchConversasDoInsight(tenantId, ids) };
  } catch (e) {
    console.error('[API] lerConversasDaAnalise falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}
