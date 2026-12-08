// D09 · `meta_sync_runs`: abre a rodada depois da guarda de intervalo e fecha no fim.
//
// FALHA ABERTA: qualquer erro ao gravar aqui vira log (só o `code`) e a sync
// segue — observabilidade não derruba o dado. Roda com service_role: toda escrita
// leva o `tenant_id` da própria rodada.
//
// SEM TEXTO DA META: os avisos gravados têm só etapa, tipo, http, código, degrau
// do limit e motivo; `detail` e `fbtrace_id` ficam de fora (a `error.message` da
// Meta ecoa o que recebeu, inclusive token — por isso ela nunca entra nem no
// `detail`, mas o `detail` do upsert traz texto do PostgREST). `error_message` é
// código nosso.

/** Rodada `running` mais velha que isto (a function caiu ou o gateway cortou) vira `error`/`interrompida`. */
export const RODADA_INTERROMPIDA_MIN = 15;

export type AvisoDaRodada = {
  step: string;
  kind: string;
  http_status?: number | null;
  error_code?: unknown;
  error_type?: unknown;
  limit?: number;
  paginas_lidas?: number;
  motivo?: string;
};

const CAMPOS_DO_AVISO = ['step', 'kind', 'http_status', 'error_code', 'error_type', 'limit', 'paginas_lidas', 'motivo'] as const;

export function avisosParaGravar(warnings: unknown): AvisoDaRodada[] {
  if (!Array.isArray(warnings)) return [];
  return warnings.map((w) => {
    const o = (w && typeof w === 'object' ? w : {}) as Record<string, unknown>;
    const r: Record<string, unknown> = {};
    for (const k of CAMPOS_DO_AVISO) if (o[k] !== undefined) r[k] = o[k];
    return r as AvisoDaRodada;
  });
}

/**
 * ok = a sync terminou sem nada interrompido; partial = não terminou inteira mas
 * gravou algo (campanhas ou anúncios); error = não terminou e não gravou nada.
 * O `error_message` é o primeiro aviso, como `etapa:tipo` (código nosso).
 */
export function fechamentoDaSync(p: { ok: boolean; campaigns: number; ads: number; warnings: unknown }):
  { status: 'ok' | 'partial' | 'error'; error_message: string | null } {
  if (p.ok) return { status: 'ok', error_message: null };
  const avisos = avisosParaGravar(p.warnings);
  const primeiro = avisos[0] ? `${avisos[0].step}:${avisos[0].kind}`.slice(0, 120) : 'sem_aviso';
  if (p.campaigns > 0 || p.ads > 0) return { status: 'partial', error_message: primeiro };
  return { status: 'error', error_message: primeiro };
}

const codigoDo = (e: unknown) => (e && typeof e === 'object' && 'code' in e ? String((e as { code?: unknown }).code ?? 'sem_codigo') : 'sem_codigo');

// deno-lint-ignore no-explicit-any
type Cliente = any;

/** Fecha `running` velho do tenant e abre a rodada nova. Devolve o id, ou null se não gravou (a sync segue). */
export async function abrirRodada(
  sb: Cliente,
  p: { tenantId: string; adAccountId: string; triggeredBy: 'cron' | 'manual'; agora?: number },
): Promise<string | null> {
  try {
    const corte = new Date((p.agora ?? Date.now()) - RODADA_INTERROMPIDA_MIN * 60_000).toISOString();
    const { error: erroVelha } = await sb.from('meta_sync_runs')
      .update({ status: 'error', error_message: 'interrompida', finished_at: new Date().toISOString() })
      .eq('tenant_id', p.tenantId)
      .eq('status', 'running')
      .lt('started_at', corte);
    if (erroVelha) console.error(JSON.stringify({ evento: 'meta_sync_runs_fechar_velha_falhou', tenant_id: p.tenantId, code: codigoDo(erroVelha) }));

    const { data, error } = await sb.from('meta_sync_runs')
      .insert({ tenant_id: p.tenantId, ad_account_id: p.adAccountId, triggered_by: p.triggeredBy, status: 'running' })
      .select('id')
      .single();
    if (error || !data?.id) {
      console.error(JSON.stringify({ evento: 'meta_sync_runs_abrir_falhou', tenant_id: p.tenantId, code: codigoDo(error) }));
      return null;
    }
    return data.id as string;
  } catch (e) {
    console.error(JSON.stringify({ evento: 'meta_sync_runs_abrir_excecao', tenant_id: p.tenantId, erro: e instanceof Error ? e.name : 'erro' }));
    return null;
  }
}

export async function fecharRodada(
  sb: Cliente,
  id: string | null,
  tenantId: string,
  f: { status: 'ok' | 'partial' | 'error'; error_message: string | null; campaigns?: number | null; ads?: number | null; warnings?: unknown },
): Promise<void> {
  if (!id) return;
  try {
    const { error } = await sb.from('meta_sync_runs')
      .update({
        status: f.status,
        error_message: f.error_message,
        campaigns: f.campaigns ?? null,
        ads: f.ads ?? null,
        warnings: avisosParaGravar(f.warnings),
        finished_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('tenant_id', tenantId);
    if (error) console.error(JSON.stringify({ evento: 'meta_sync_runs_fechar_falhou', tenant_id: tenantId, code: codigoDo(error) }));
  } catch (e) {
    console.error(JSON.stringify({ evento: 'meta_sync_runs_fechar_excecao', tenant_id: tenantId, erro: e instanceof Error ? e.name : 'erro' }));
  }
}
