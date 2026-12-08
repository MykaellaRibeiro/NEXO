// Validacao das credenciais da API oficial (Cloud API) de UMA empresa, contra a Graph.
// Fonte unica para o script de migracao (scripts/migracao/credenciais-meta.ts) e para a Edge
// `whatsapp-cloud-setup`. Funcoes sem banco; o `fetch` vem de quem chama (testes com Graph falsa).
//
// NUNCA coloca valor nenhum (token, segredo, ids, numero, nome) em mensagem de erro: so NOMES de
// campo e, da Graph, HTTP + code + type (a `message` da Graph pode ecoar entrada).
// Cada erro leva um `codigo` estavel (a Edge responde com ele) e uma mensagem para quem opera o
// script.

export const GRAPH = 'https://graph.facebook.com/v21.0'; // a mesma versao do envio e da validate-setup
export const CAMPOS = ['phone_number_id', 'waba_id', 'app_id', 'access_token', 'app_secret'] as const;

export type Credenciais = Record<(typeof CAMPOS)[number], string>;

export type CodigoMeta =
  | 'campos_invalidos' | 'graph_indisponivel' | 'numero_nao_encontrado' | 'numero_fora_da_waba' | 'segredo_errado'
  | 'token_invalido' | 'token_de_outro_app' | 'token_de_usuario' | 'token_desconhecido' | 'token_expira' | 'waba_sem_acesso'
  | 'assinatura_recusada';

export class ErroMeta extends Error {
  constructor(readonly codigo: CodigoMeta, mensagem: string) {
    super(mensagem);
    this.name = 'ErroMeta';
  }
}

/** 32 bytes aleatorios em hex (64 caracteres). */
export function novoVerifyToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/**
 * Os 5 campos, aparados. `onde` entra na mensagem ("no arquivo", "no pedido"). `verify_token` e
 * aceito e ignorado (arquivo antigo do script). Mensagens so com NOMES de campo.
 */
export function validarCredenciais(o: unknown, onde = 'no arquivo'): Credenciais {
  const erro = (m: string): never => { throw new ErroMeta('campos_invalidos', m); };
  if (!o || typeof o !== 'object' || Array.isArray(o)) return erro(`as credenciais tem de ser um objeto JSON`);
  const x = o as Record<string, unknown>;
  const extra = Object.keys(x).filter((k) => !(CAMPOS as readonly string[]).includes(k) && k !== 'verify_token');
  if (extra.length) erro(`campo desconhecido ${onde}: ${extra.join(', ')}`);
  for (const c of CAMPOS) {
    if (typeof x[c] !== 'string' || (x[c] as string).trim() === '') erro(`falta o campo ${c} (texto) ${onde}`);
  }
  for (const c of ['phone_number_id', 'waba_id', 'app_id'] as const) {
    if (!/^\d+$/.test((x[c] as string).trim())) erro(`${c} tem de ter só dígitos`);
  }
  if (!/^[0-9a-f]{32}$/i.test((x.app_secret as string).trim())) erro('app_secret tem de ter 32 caracteres hexadecimais');
  return Object.fromEntries(CAMPOS.map((c) => [c, (x[c] as string).trim()])) as Credenciais;
}

/** HTTP + code + type do erro da Graph; nunca a mensagem. */
export async function erroGraph(r: Response): Promise<string> {
  const j = await r.json().catch(() => null) as { error?: { code?: number; type?: string } } | null;
  return `HTTP ${r.status}${j?.error?.code ? ` code=${j.error.code}` : ''}${j?.error?.type ? ` ${j.error.type}` : ''}`;
}

/** GET do phone_number_id com o token da empresa. Devolve os digitos do numero (nunca impressos). */
export async function consultarNumero(f: typeof fetch, phoneId: string, token: string): Promise<string> {
  let r: Response;
  try {
    r = await f(`${GRAPH}/${phoneId}?fields=display_phone_number`, { headers: { Authorization: `Bearer ${token}` } });
  } catch (e) {
    throw new ErroMeta('graph_indisponivel', `GET do phone_number_id falhou (${e instanceof Error ? e.name : 'erro'})`);
  }
  if (!r.ok) {
    throw new ErroMeta(r.status >= 500 ? 'graph_indisponivel' : 'numero_nao_encontrado', `GET do phone_number_id recusado: ${await erroGraph(r)}`);
  }
  const j = await r.json().catch(() => ({})) as { display_phone_number?: string };
  const digitos = String(j.display_phone_number ?? '').replace(/\D/g, '');
  if (digitos.length < 4) throw new ErroMeta('numero_nao_encontrado', 'a Graph não devolveu o número do phone_number_id');
  return digitos;
}

export type Token = { tipo: 'sistema' | 'usuário' | 'outro'; expira: boolean; wabaConfere: boolean };

/**
 * /debug_token com o token do APP (app_id|app_secret) no Authorization: confere ao mesmo tempo o
 * app_secret, que o token e deste app e valido. O `input_token` vai na query porque a Graph so o
 * aceita assim: a URL nunca e impressa nem logada.
 */
export async function conferirToken(f: typeof fetch, cred: Credenciais): Promise<Token> {
  let r: Response;
  try {
    r = await f(`${GRAPH}/debug_token?input_token=${encodeURIComponent(cred.access_token)}`, {
      headers: { Authorization: `Bearer ${cred.app_id}|${cred.app_secret}` },
    });
  } catch (e) {
    throw new ErroMeta('graph_indisponivel', `debug_token falhou (${e instanceof Error ? e.name : 'erro'})`);
  }
  if (!r.ok) {
    throw new ErroMeta(r.status >= 500 ? 'graph_indisponivel' : 'segredo_errado',
      `debug_token recusado (app_id/app_secret não conferem?): ${await erroGraph(r)}`);
  }
  const d = ((await r.json().catch(() => ({}))) as { data?: Record<string, unknown> }).data ?? {};
  if (d.is_valid !== true) throw new ErroMeta('token_invalido', 'o access_token não é válido (debug_token is_valid=false)');
  if (String(d.app_id ?? '') !== cred.app_id) {
    throw new ErroMeta('token_de_outro_app', 'o access_token é de OUTRO app (app_id do debug_token não bate com o do arquivo)');
  }
  const tipo = d.type === 'SYSTEM_USER' ? 'sistema' : d.type === 'USER' ? 'usuário' : 'outro';
  // Codex R7 (fail-closed): so `expires_at === 0` EXPLICITO e "nao expira"; ausente conta como expira.
  const expira = d.expires_at !== 0;
  const alvos = (d.granular_scopes as { scope?: string; target_ids?: string[] }[] | undefined)
    ?.find((s) => s.scope === 'whatsapp_business_messaging')?.target_ids;
  // A lista de alvos so ACEITA (waba_id nela). Sem a lista, ou com a lista sem o waba_id (e101: token
  // de sistema com acesso total a WABA veio com target_ids de outra conta), o acesso tem de ser
  // PROVADO por um GET dela; so o GET negado recusa.
  const naLista = Array.isArray(alvos) && alvos.includes(cred.waba_id);
  const wabaConfere = naLista ? true : await provarAcessoAWaba(f, cred);
  // §8 231: WABA legivel so pelo GET (fora da lista do token) aceitaria qualquer id legivel (ex.: a conta
  // de mensagens, nao a WABA do numero); o phone_number_id tem de estar nos numeros dela.
  if (!naLista && wabaConfere) await exigirNumeroNaWaba(f, cred);
  return { tipo, expira, wabaConfere };
}

const PAGINAS_DE_NUMEROS = 5;

// Codigos de limite de chamadas da Graph (app, usuario, pagina, WABA).
const LIMITE_DA_GRAPH = new Set([4, 17, 32, 613, 80004, 80007]);

/**
 * C-PRS2-C1: recusa 4xx do GET dos numeros. So "o id nao e desta WABA" (code 100: objeto ou aresta
 * inexistente) vira `numero_fora_da_waba`; limite vira `graph_indisponivel` (tente de novo); token
 * recusado (401, code 190, 403) vira `token_invalido`; outro 4xx, `graph_indisponivel`.
 */
function codigoDaRecusaDosNumeros(status: number, code: number | undefined): CodigoMeta {
  if (status === 429 || (code !== undefined && LIMITE_DA_GRAPH.has(code))) return 'graph_indisponivel';
  if (status === 401 || status === 403 || code === 190) return 'token_invalido';
  if (code === 100) return 'numero_fora_da_waba';
  return 'graph_indisponivel';
}

/**
 * GET /{waba_id}/phone_numbers com o token da empresa (ate 5 paginas de 100, so em graph.facebook.com):
 * o `phone_number_id` tem de estar na lista, senao `numero_fora_da_waba`. Rede/5xx = `graph_indisponivel`;
 * 4xx = `codigoDaRecusaDosNumeros`. Erro so com HTTP/code/type, nunca a mensagem da Graph.
 */
export async function exigirNumeroNaWaba(f: typeof fetch, cred: Credenciais): Promise<void> {
  let url: string | null = `${GRAPH}/${cred.waba_id}/phone_numbers?fields=id&limit=100`;
  for (let pagina = 0; url && pagina < PAGINAS_DE_NUMEROS; pagina++) {
    let r: Response;
    try {
      r = await f(url, { headers: { Authorization: `Bearer ${cred.access_token}` } });
    } catch (e) {
      throw new ErroMeta('graph_indisponivel', `GET dos numeros da WABA falhou (${e instanceof Error ? e.name : 'erro'})`);
    }
    if (r.status >= 500) throw new ErroMeta('graph_indisponivel', `GET dos numeros da WABA recusado: ${await erroGraph(r)}`);
    if (!r.ok) {
      const code = ((await r.clone().json().catch(() => null)) as { error?: { code?: number } } | null)?.error?.code;
      throw new ErroMeta(codigoDaRecusaDosNumeros(r.status, code), `GET dos numeros da WABA recusado: ${await erroGraph(r)}`);
    }
    const j = await r.json().catch(() => ({})) as { data?: { id?: unknown }[]; paging?: { next?: unknown } };
    if (Array.isArray(j.data) && j.data.some((n) => String(n?.id ?? '') === cred.phone_number_id)) return;
    const prox = typeof j.paging?.next === 'string' ? j.paging.next : null;
    // so segue o link da propria Graph (o token vai no cabecalho)
    url = prox && /^https:\/\/graph\.facebook\.com\//.test(prox) ? prox : null;
  }
  throw new ErroMeta('numero_fora_da_waba', 'o phone_number_id não está na lista de números da WABA');
}

/** GET /{waba_id} com o token da empresa: so `id` igual ao pedido prova o acesso. Rede/5xx = Graph fora. */
export async function provarAcessoAWaba(f: typeof fetch, cred: Credenciais): Promise<boolean> {
  let r: Response;
  try {
    r = await f(`${GRAPH}/${cred.waba_id}?fields=id`, { headers: { Authorization: `Bearer ${cred.access_token}` } });
  } catch (e) {
    throw new ErroMeta('graph_indisponivel', `GET da WABA falhou (${e instanceof Error ? e.name : 'erro'})`);
  }
  if (r.status >= 500) throw new ErroMeta('graph_indisponivel', `GET da WABA recusado: ${await erroGraph(r)}`);
  if (!r.ok) return false;
  const j = await r.json().catch(() => ({})) as { id?: unknown };
  return String(j.id ?? '') === cred.waba_id;
}

/**
 * e104: POST /{waba_id}/subscribed_apps com o token da empresa — liga o app a WABA para a Meta
 * mandar as mensagens dela ao webhook. Sem isto a tela mostra "Conectado" e nada chega (Comercial
 * Cliente B, feito a mao no Graph Explorer). Idempotente na Meta. Rede/5xx = Graph fora; 4xx ou
 * `success` diferente de true = recusada. A mensagem da Graph nunca entra no erro (so HTTP/codigo).
 */
export async function assinarAppNaWaba(f: typeof fetch, cred: Credenciais): Promise<void> {
  let r: Response;
  try {
    r = await f(`${GRAPH}/${cred.waba_id}/subscribed_apps`, {
      method: 'POST', headers: { Authorization: `Bearer ${cred.access_token}` },
    });
  } catch (e) {
    throw new ErroMeta('graph_indisponivel', `POST subscribed_apps falhou (${e instanceof Error ? e.name : 'erro'})`);
  }
  if (r.status >= 500) throw new ErroMeta('graph_indisponivel', `POST subscribed_apps recusado: ${await erroGraph(r)}`);
  if (!r.ok) throw new ErroMeta('assinatura_recusada', `POST subscribed_apps recusado: ${await erroGraph(r)}`);
  const j = await r.json().catch(() => ({})) as { success?: unknown };
  if (j.success !== true) throw new ErroMeta('assinatura_recusada', 'POST subscribed_apps sem success=true');
}

/** Token de usuario de sistema, SEM validade e com acesso PROVADO a WABA informada. */
export function exigirTokenDeSistema(tok: Token): void {
  if (tok.tipo === 'usuário') {
    throw new ErroMeta('token_de_usuario', 'token de USUÁRIO (vence e cai com a senha): gere um token de usuário de sistema e rode de novo');
  }
  if (tok.tipo !== 'sistema') throw new ErroMeta('token_desconhecido', 'token de tipo desconhecido: esperado usuário de sistema');
  if (tok.expira) throw new ErroMeta('token_expira', 'token de sistema com validade (expires_at diferente de 0): gere um com validade "Nunca"');
  if (!tok.wabaConfere) throw new ErroMeta('waba_sem_acesso', 'o token não tem acesso ao waba_id do arquivo');
}
