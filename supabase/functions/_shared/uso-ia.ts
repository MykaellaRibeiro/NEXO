// Uso de IA por chamada (e93): uma linha em `ai_usage` para cada resposta de modelo, com a
// empresa, a function, o fornecedor, o modelo, os numeros e o custo (`_shared/precos-ia.ts`).
//
// RODA COM service_role (BYPASSA RLS). O `tenantId` gravado e o que o CHAMADOR ja validou
// (papel do usuario na empresa ou a empresa da conversa); este helper nao confere.
// Nao grava texto nenhum: nem prompt, nem resposta, nem id de conversa.
//
// NUNCA ATRASA NEM DERRUBA A RESPOSTA: a gravacao vai em `EdgeRuntime.waitUntil` (fora do
// caminho da resposta), tem limite de 5 s e nunca lanca. Falhou: so um log com codigo fixo.

import { custoAnthropic, custoAudio, type UsageAnthropic } from './precos-ia.ts';

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

export type FuncaoIa = 'analyze-conversation' | 'extract-playbook' | 'generate-prompt' | 'catalog-ai-import' | 'transcricao';

export type UsoIa =
  | { tenantId: string; funcao: FuncaoIa; fornecedor: 'anthropic'; modelo: string; usage: UsageAnthropic | null | undefined }
  | { tenantId: string; funcao: FuncaoIa; fornecedor: 'xai'; modelo: string; segundosAudio: number | null | undefined };

const LOG = '[uso-ia]';
export const TEMPO_GRAVAR_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const inteiro = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/** A linha de `ai_usage` (sem id e data, que o banco preenche). */
export function linhaDeUso(u: UsoIa): Record<string, unknown> {
  if (u.fornecedor === 'anthropic') {
    const us = u.usage ?? null;
    return {
      tenant_id: u.tenantId, funcao: u.funcao, fornecedor: u.fornecedor, modelo: u.modelo,
      tokens_entrada: inteiro(us?.input_tokens), tokens_saida: inteiro(us?.output_tokens),
      tokens_cache_escrita: inteiro(us?.cache_creation_input_tokens), tokens_cache_leitura: inteiro(us?.cache_read_input_tokens),
      segundos_audio: null, custo_usd: custoAnthropic(u.modelo, us),
    };
  }
  const s = typeof u.segundosAudio === 'number' && Number.isFinite(u.segundosAudio) && u.segundosAudio >= 0 ? u.segundosAudio : null;
  return {
    tenant_id: u.tenantId, funcao: u.funcao, fornecedor: u.fornecedor, modelo: u.modelo,
    tokens_entrada: null, tokens_saida: null, tokens_cache_escrita: null, tokens_cache_leitura: null,
    segundos_audio: s, custo_usd: custoAudio(u.modelo, s),
  };
}

async function gravar(u: UsoIa): Promise<void> {
  try {
    if (typeof u.tenantId !== 'string' || !UUID.test(u.tenantId)) {
      console.warn(`${LOG} nao_gravou funcao=${u.funcao} codigo=sem_tenant`);
      return;
    }
    const linha = linhaDeUso(u);
    if (linha.custo_usd === null) {
      console.warn(`${LOG} modelo_sem_preco funcao=${u.funcao} modelo=${u.modelo}`);
    }
    const url = Deno.env.get('SUPABASE_URL');
    const chave = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !chave) {
      console.warn(`${LOG} nao_gravou funcao=${u.funcao} codigo=sem_ambiente`);
      return;
    }
    const r = await fetch(`${url}/rest/v1/ai_usage`, {
      method: 'POST',
      headers: { apikey: chave, Authorization: `Bearer ${chave}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify(linha),
      signal: AbortSignal.timeout(TEMPO_GRAVAR_MS),
    });
    if (!r.ok) {
      const codigo = ((await r.json().catch(() => null)) as { code?: string } | null)?.code ?? '-';
      console.warn(`${LOG} nao_gravou funcao=${u.funcao} codigo=http_${r.status} pg=${codigo}`);
      return;
    }
    await r.body?.cancel();
  } catch (e) {
    console.warn(`${LOG} nao_gravou funcao=${u.funcao} codigo=${e instanceof Error ? e.name : 'erro'}`);
  }
}

/**
 * Registra o uso de UMA resposta de modelo. Chamar so quando o modelo respondeu (HTTP 2xx,
 * mesmo com recusa ou max_tokens: tambem e cobrado). Nao esperar o retorno: a promessa
 * devolvida nunca rejeita e so existe para o teste aguardar a gravacao.
 */
export function registrarUsoIa(u: UsoIa): Promise<void> {
  const p = gravar(u);
  try {
    if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p);
  } catch { /* fora do runtime da Edge (teste): a promessa segue sozinha */ }
  return p;
}
