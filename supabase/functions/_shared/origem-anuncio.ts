// ORIGEM DE ANUNCIO DO META (clique para o WhatsApp): GRAVACAO no card, uma regra
// so para os dois provedores (e43). Quem le o anuncio do payload e cada entrada:
//   - Evolution: `origemDoAnuncio` em `evolution-webhook/origem-anuncio.ts`
//     (`data.contextInfo.externalAdReply`);
//   - Cloud API: `origemDoReferral` abaixo (`messages[].referral`).
// `gravarOrigemNoDeal` veio de `evolution-webhook/origem-anuncio.ts` sem mudar
// nenhuma linha (e43).

/** Supabase com service_role: bypassa RLS, o `.eq('tenant_id')` e a tranca. */
// deno-lint-ignore no-explicit-any
type Db = any;

export type OrigemAnuncio = { adId: string; ctwaClid: string | null };

export type DesfechoOrigem = 'gravado' | 'ja_tinha_origem' | 'sem_deal' | 'erro';

/**
 * Grava a origem no card mais recente do contato (o que o trigger
 * `auto_create_deal_on_contact` criou no INSERT do contato), como
 * `_shared/gravar-lead.ts` faz com a atribuicao da LP. Nunca sobrescreve: as
 * guardas `ad_platform is null` e `ad_id is null` vao NO WHERE, entao o banco
 * decide e uma entrega concorrente atualiza zero linhas.
 */
export async function gravarOrigemNoDeal(
  supabase: Db, tenantId: string, contactId: string, origem: OrigemAnuncio,
): Promise<{ desfecho: DesfechoOrigem; codigo?: string }> {
  const { data: deal, error: erroLer } = await supabase
    .from('deals')
    .select('id')
    .eq('contact_id', contactId)
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (erroLer) return { desfecho: 'erro', codigo: erroLer.code ?? 'sem_codigo' };
  if (!deal) return { desfecho: 'sem_deal' };

  const { data: gravados, error } = await supabase
    .from('deals')
    .update({
      ad_platform: 'meta',
      ad_id: origem.adId,
      ...(origem.ctwaClid ? { ctwa_clid: origem.ctwaClid } : {}),
    })
    .eq('id', deal.id)
    .eq('tenant_id', tenantId)
    .is('ad_platform', null)
    .is('ad_id', null)
    .select('id');
  if (error) return { desfecho: 'erro', codigo: error.code ?? 'sem_codigo' };
  return { desfecho: gravados && gravados.length > 0 ? 'gravado' : 'ja_tinha_origem' };
}

const texto = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : null;

/**
 * Cloud API (e43): o anuncio vem em `messages[].referral` (so na mensagem que nasceu
 * do clique). MESMA regra da Evolution: id do anuncio = `source_id`, e so quando
 * `source_type = "ad"` (post impulsionado = "post", fica de fora); `ctwa_clid`
 * quando vem. `headline`/`body`/`source_url` sao o criativo: nao gravamos. O webhook
 * da Cloud API so entrega mensagem recebida (nao ha `fromMe`).
 */
export function origemDoReferral(message: unknown): OrigemAnuncio | null {
  // deno-lint-ignore no-explicit-any
  const ref = (message as any)?.referral;
  if (!ref || typeof ref !== 'object' || ref.source_type !== 'ad') return null;
  const adId = texto(ref.source_id);
  if (!adId) return null;
  return { adId, ctwaClid: texto(ref.ctwa_clid) };
}
