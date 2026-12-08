/**
 * D17 item 4 · testa credenciais Z-API RECEBIDAS no corpo (onboarding, antes de
 * salvar), nao as gravadas. Um GET em `/status` da instancia, com teto de 10 s.
 *
 * Nunca loga nem devolve credencial: o texto de recusa da Z-API volta para a
 * tela, mas sem nenhum trecho igual a instancia, ao token ou ao client-token.
 */
export type ResultadoZapi =
  | { ok: true }
  | { ok: false; error: 'zapi_refused'; message: string; http: 422 }
  | { ok: false; error: 'timeout'; http: 504 }
  | { ok: false; error: 'zapi_unavailable'; http: 502 };

export async function validarZapi(
  c: { instance: string; token: string; clientToken: string | null },
  timeoutMs = 10_000,
): Promise<ResultadoZapi> {
  const url = `https://api.z-api.io/instances/${encodeURIComponent(c.instance)}/token/${encodeURIComponent(c.token)}/status`;
  const headers: Record<string, string> = {};
  if (c.clientToken) headers['Client-Token'] = c.clientToken;

  let resp: Response;
  try {
    resp = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'TimeoutError') return { ok: false, error: 'timeout', http: 504 };
    return { ok: false, error: 'zapi_unavailable', http: 502 };
  }
  if (resp.ok) {
    await resp.body?.cancel();
    return { ok: true };
  }
  if (resp.status >= 500) {
    await resp.body?.cancel();
    return { ok: false, error: 'zapi_unavailable', http: 502 };
  }

  const corpo = await resp.json().catch(() => null) as Record<string, unknown> | null;
  const bruto = [corpo?.message, corpo?.error].find((v) => typeof v === 'string' && v.trim() !== '') as string | undefined;
  // Codex D17-back: tira a credencial crua E a percent-encoded (hex em qualquer
  // caixa), e so depois corta — cortar antes deixaria um pedaco dela no fim.
  let message = bruto ?? `Z-API respondeu ${resp.status}`;
  for (const segredo of [c.token, c.clientToken, c.instance]) {
    if (!segredo) continue;
    for (const forma of new Set([segredo, encodeURIComponent(segredo)])) {
      message = message.replace(new RegExp(forma.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '***');
    }
  }
  return { ok: false, error: 'zapi_refused', message: message.slice(0, 300), http: 422 };
}
