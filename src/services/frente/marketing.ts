// Marketing (/marketing) · funções da tela (regra F95/F109: função de tela fica em
// src/services/frente/<tela>.ts, importada só pela rota dela). O que src/components/Marketing.tsx
// e MetaAdAccountModal.tsx da origin/main leem e gravam: a configuração (contas e fuso), as
// campanhas, os anúncios e as janelas de cada conta, "Sincronizar" e, só para a equipe Wolf,
// escolher a conta. Cada função é o envelope { ok } da função da main que já está no api.ts (as
// de leitura da main lançam o erro cru, e a tela da main mostrava a mensagem do banco): aqui
// a falha volta só com o código, e o log desta seção leva só o código. A RLS de `meta_*` e
// `tenant_ad_accounts` (membro lê) e as RPCs/Edges (equipe Wolf conecta; owner/admin
// sincroniza) é que trancam.
import { getActiveTenantId } from '@/lib/activeTenant';
import { supabase } from '@/integrations/supabase/client';
import { api, codigoDoErro, erroSimples, rpcSemTipo, type ErroSimples, type MetaCampaignWindows } from '@/services/api';
import type { MetaAd, MetaAdAccountsResult, MetaCampaign, MetaClaimResult } from '@/types';

/** Front novo · envelope de fetchMarketingSettings (api.ts:3677) da origin/main (aqui, a mesma linha): as contas ATIVAS da empresa (`tenant_ad_accounts`, W06) e o fuso dela.
 *  Nunca lança. */
export async function lerConfigDoMarketing(): Promise<{ ok: true; contas: string[]; fuso: string | null } | { ok: false; error: ErroSimples }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    const s = await api.fetchMarketingSettings();
    return { ok: true, contas: s.adAccountIds, fuso: s.timezone };
  } catch (e) {
    console.error('[API] lerConfigDoMarketing falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}

/** Front novo · envelope de fetchMetaCampaigns (api.ts:3939) da origin/main (aqui, a mesma linha): `meta_campaigns` da conta (identidade; a tela mede pela janela). Nunca lança. */
export async function lerCampanhas(conta: string): Promise<{ ok: true; campanhas: MetaCampaign[] } | { ok: false; error: ErroSimples }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    return { ok: true, campanhas: await api.fetchMetaCampaigns(conta) };
  } catch (e) {
    console.error('[API] lerCampanhas falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}

/** Front novo · envelope de fetchMetaAds (api.ts:4003) da origin/main (aqui, a mesma linha):
 *  `meta_ads` da conta. Nunca lança. */
export async function lerAnuncios(conta: string): Promise<{ ok: true; anuncios: MetaAd[] } | { ok: false; error: ErroSimples }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    return { ok: true, anuncios: await api.fetchMetaAds(conta) };
  } catch (e) {
    console.error('[API] lerAnuncios falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}

/** Front novo · envelope de fetchMetaCampaignWindow (api.ts:4062) da origin/main (aqui, a mesma linha): as seis janelas da conta (`meta_campaign_window_insights`), de onde saem
 *  os números da tela. Nunca lança. */
export async function lerJanelas(conta: string): Promise<{ ok: true; janelas: MetaCampaignWindows } | { ok: false; error: ErroSimples }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown' };
    return { ok: true, janelas: await api.fetchMetaCampaignWindow(conta) };
  } catch (e) {
    console.error('[API] lerJanelas falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}

/** Front novo · envelope de syncMetaAds (api.ts:3803) da origin/main (aqui, a mesma linha):
 *  a Edge `meta-ads-sync` (owner/admin, conferido no servidor). Com `conta`, só ela; sem,
 *  todas as ativas. `sync_muito_recente` (guarda de 15 min) não é falha: vira 'recente'.
 *  O detalhe da Edge não sobe para a tela: só o código. Nunca lança. */
export async function sincronizarMeta(conta: string | null): Promise<{ ok: true } | { ok: false; error: 'recente' | 'forbidden' | 'unknown'; codigo: string }> {
  try {
    if (!getActiveTenantId()) return { ok: false, error: 'unknown', codigo: 'sem_empresa' };
    const r = await api.syncMetaAds(conta ?? undefined);
    if (r.status === 'ok') return { ok: true };
    console.error('[API] sincronizarMeta falhou:', { code: r.code });
    return { ok: false, error: r.code === 'sync_muito_recente' ? 'recente' : r.code === 'forbidden' ? 'forbidden' : 'unknown', codigo: r.code };
  } catch (e) {
    console.error('[API] sincronizarMeta falhou:', { code: codigoDoErro(e) ?? 'lançou' });
    return { ok: false, error: 'unknown', codigo: 'desconhecido' };
  }
}

/** Front novo · envelope de fetchMetaAdAccounts (api.ts:3846) da origin/main (aqui, a mesma linha): as contas que o token da plataforma enxerga (Edge `meta-list-adaccounts`),
 *  para a equipe Wolf escolher (MetaAdAccountModal.tsx:143-176). Nunca lança. */
export async function lerContasDaMeta(): Promise<MetaAdAccountsResult> {
  try {
    if (!getActiveTenantId()) return { status: 'erro', code: 'tenant_id_missing', httpStatus: null };
    return await api.fetchMetaAdAccounts();
  } catch (e) {
    console.error('[API] lerContasDaMeta falhou:', { code: codigoDoErro(e) ?? 'lançou' });
    return { status: 'erro', code: 'desconhecido', httpStatus: null };
  }
}

/** Front novo · envelope de updateMetaAdAccountId (api.ts:3723) da origin/main (aqui, a mesma linha): `connect_meta_ad_account` (só a equipe Wolf, W06), conferindo que o banco
 *  gravou a conta escolhida (MetaAdAccountModal.tsx:198-228). Nunca lança. */
export async function conectarContaDaMeta(conta: string): Promise<MetaClaimResult> {
  try {
    if (!getActiveTenantId()) return { status: 'erro', code: 'tenant_id_missing', message: '' };
    return await api.updateMetaAdAccountId(conta);
  } catch (e) {
    console.error('[API] conectarContaDaMeta falhou:', { code: codigoDoErro(e) ?? 'lançou' });
    return { status: 'erro', code: 'desconhecido', message: '' };
  }
}

/** Front novo · e92 (b): as métricas que a empresa escolheu mostrar (`marketing_metricas`, uma linha por
 *  empresa; RLS: membro lê). Sem linha = `metricas: null` (todas). Nunca lança. */
export async function lerMetricasEscolhidas(): Promise<{ ok: true; metricas: string[] | null } | { ok: false; error: ErroSimples }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const r = await supabase.from('marketing_metricas').select('metricas').eq('tenant_id', tenantId).maybeSingle();
    if (r.error) throw r.error;
    return { ok: true, metricas: r.data?.metricas ?? null };
  } catch (e) {
    console.error('[API] lerMetricasEscolhidas falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}

/** Front novo · e92 (b): `definir_metricas_marketing` (SECURITY DEFINER, só a equipe Wolf: o banco confere
 *  `plataforma_age_em` e recusa com 42501; a lista é validada lá). Nunca lança. */
export async function definirMetricas(metricas: string[]): Promise<{ ok: true } | { ok: false; error: ErroSimples }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { error } = await rpcSemTipo('definir_metricas_marketing', { p_tenant_id: tenantId, p_metricas: metricas });
    if (error) throw error;
    return { ok: true };
  } catch (e) {
    console.error('[API] definirMetricas falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}
