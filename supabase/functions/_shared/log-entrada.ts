// H07 (PLANO §8 item 72): log das functions de entrada SEM dado do lead.
//
// Toda linha sai como `<prefixo> <etapa> {json}` e o json tem só estes campos:
// evento, provider, tenant_id, message_id, tipo, tamanho e motivo. `tamanho` é
// o tamanho do payload recebido (caracteres), não do texto da mensagem.
// `motivo` é código (desfecho, código do PostgREST, nome do erro): nunca texto,
// telefone, nome do contato, payload cru nem o objeto de erro inteiro. O
// `details` de erro do PostgREST traz a linha ("Failing row contains (...)").
// Mesmo formato do `[Evolution-Webhook]`, que já era assim (B9.1).

export type CtxEntrada = {
  evento: string | null;
  provider: string | null;
  tenant_id: string | null;
  message_id: string | null;
  tipo: string | null;
  tamanho: number | null;
};

export type NivelLog = 'log' | 'warn' | 'error';

export function ctxEntrada(provider: string | null): CtxEntrada {
  return { evento: null, provider, tenant_id: null, message_id: null, tipo: null, tamanho: null };
}

/** O contexto é lido a cada chamada: o handler o preenche conforme descobre cada campo. */
export function logDeEntrada(prefixo: string, ctx: CtxEntrada) {
  return (nivel: NivelLog, etapa: string, motivo: string | null = null, sobre: Partial<CtxEntrada> = {}) =>
    console[nivel](`${prefixo} ${etapa}`, JSON.stringify({ ...ctx, ...sobre, motivo }));
}

/** Só o `code` do erro do PostgREST (ou do Postgres). */
export function codigoDe(e: unknown): string {
  const code = e && typeof e === 'object' ? (e as { code?: unknown }).code : null;
  return typeof code === 'string' && code.length > 0 ? code : 'sem_codigo';
}

/** Só o nome da exceção: a mensagem pode carregar valor de coluna ou do payload. */
export function nomeDoErro(e: unknown): string {
  return e instanceof Error ? e.name : 'erro';
}

/**
 * D30 (Codex, 10/11): o que um log de ERRO pode dizer sobre o erro — o `code`
 * do PostgREST/Postgres e, sem ele, o nome da excecao (`TypeError`,
 * `TimeoutError`). Nunca `message`, `details`, `hint` nem o objeto cru.
 * Usado pelo nina-orchestrator, `rodada-ia` e `auth`.
 */
export function codigoNoLog(e: unknown): string {
  const code = codigoDe(e);
  if (code !== 'sem_codigo') return code.slice(0, 40);
  const nome = e && typeof e === 'object' ? (e as { name?: unknown }).name : null;
  return typeof nome === 'string' && /^[A-Za-z]{1,40}$/.test(nome) ? nome : 'desconhecido';
}
