/**
 * O que um erro pode levar para o console: SÓ o código. Nunca `message`, `details`,
 * `hint` nem o objeto inteiro — eles trazem texto do servidor, do provedor ou do
 * próprio dado do cliente (telefone, nome, conteúdo), e o console do navegador vai
 * para print, gravação de tela e ferramenta de suporte.
 *
 * Ordem: `code` do PostgREST/Postgres/Auth ("42501", "PGRST116"); sem ele, o tipo
 * do erro (`name`, ex.: "FunctionsHttpError", "TypeError") com o status HTTP quando
 * houver; não-objeto: o tipo do valor. Nunca lança.
 */
export function codigoDoErro(e: unknown): string {
  try {
    if (e === null || e === undefined) return 'sem_erro';
    if (typeof e !== 'object') return typeof e;
    const o = e as { code?: unknown; name?: unknown; status?: unknown; context?: unknown };
    if (typeof o.code === 'string' && o.code.trim()) return o.code.trim();
    if (typeof o.code === 'number') return String(o.code);
    const status = typeof o.status === 'number'
      ? o.status
      : typeof Response !== 'undefined' && o.context instanceof Response ? o.context.status : null;
    const nome = typeof o.name === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(o.name) ? o.name : 'erro';
    return status !== null ? `${nome}:${status}` : nome;
  } catch {
    return 'erro';
  }
}
