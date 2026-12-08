// Regras puras do `whatsapp-connect` (testadas em evolution-connect.test.ts).
// Sem rede e sem banco: nome da instancia, formatos do numero e final do numero.

/**
 * Nome da instancia criada pelo Nexo no servidor da plataforma, a partir do nome
 * que a pessoa escolheu ("Nome da conexao"): sem acento, sem espaco, minusculas,
 * e com os 8 primeiros caracteres do tenant NA FRENTE. O prefixo separa clientes:
 * o `evolution-webhook` acha o tenant pelo NOME (`.eq('evolution_instance_name')`)
 * e o indice `nina_settings_evolution_instance_name_uniq` recusa repeticao.
 * Sem acento de proposito: em 04/11 o nome com "ó" chegou corrompido ao servidor
 * quando a codificacao do cliente HTTP nao era UTF-8.
 */
export function nomeInstancia(nomeEscolhido: string | null | undefined, tenantId: string): string {
  const slug = (nomeEscolhido ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 30).replace(/-+$/g, '');
  const id8 = tenantId.replace(/-/g, '').slice(0, 8).toLowerCase();
  return slug ? `${id8}-${slug}` : id8;
}

/**
 * Formatos do numero para o codigo de pareamento. `como_veio` e o numero so com
 * digitos (com 55 na frente quando vier so DDD + numero). `sem_9` existe quando e
 * celular BR com o 9 (55 + DDD + 9 + 8 digitos): parte das contas antigas esta no
 * WhatsApp sem o 9, e o codigo so funciona no formato que o WhatsApp conhece.
 * Nada valido -> null.
 */
export function formatosDoNumero(entrada: unknown): { como_veio: string; sem_9: string | null } | null {
  if (typeof entrada !== 'string') return null;
  let d = entrada.replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  if (d.length < 12 || d.length > 15) return null;
  const celularBrCom9 = d.length === 13 && d.startsWith('55') && d[4] === '9';
  return { como_veio: d, sem_9: celularBrCom9 ? d.slice(0, 4) + d.slice(5) : null };
}

/**
 * Numero inteiro do `ownerJid`, E.164 sem `+` (formato de `whatsapp_number`).
 * So JID de telefone: `<8 a 15 digitos, sem 0 na frente>[:<aparelho>]@s.whatsapp.net`.
 * Qualquer outra coisa (ausente, `@lid`, letra no meio, curto, longo) -> null, e
 * quem chama NAO grava `connected` (Codex D17-back): nunca limpar e aproveitar.
 */
const JID_DE_TELEFONE = /^([1-9]\d{7,14})(?::\d+)?@s\.whatsapp\.net$/;
export function numeroDoJid(ownerJid: unknown): string | null {
  if (typeof ownerJid !== 'string') return null;
  return JID_DE_TELEFONE.exec(ownerJid)?.[1] ?? null;
}

/** Ultimos 4 digitos do `ownerJid` ("5583...@s.whatsapp.net"). Nunca o numero inteiro. */
export function finalDoNumero(ownerJid: unknown): string | null {
  if (typeof ownerJid !== 'string') return null;
  const d = ownerJid.split('@')[0].split(':')[0].replace(/\D/g, '');
  return d.length >= 4 ? d.slice(-4) : null;
}

/** Mesmo servidor? Compara so o host, sem barra final e sem caixa. */
export function mesmoServidor(a: string | null | undefined, b: string | null | undefined): boolean {
  const host = (u: string | null | undefined) => {
    try { return u ? new URL(u).host.toLowerCase() : null; } catch { return null; }
  };
  return host(a) !== null && host(a) === host(b);
}

/**
 * A instancia de `fetchInstances` com o nome EXATO, ou null. Nunca a primeira da
 * lista: o filtro `?instanceName=` do servidor nao e prova de que a lista so traz
 * a nossa, e o token de OUTRA instancia gravado aqui ligaria o tenant ao numero
 * de outro cliente. Sem correspondencia exata, o chamador falha fechado.
 */
export function instanciaExata<T extends { name?: unknown }>(lista: unknown, nome: string): T | null {
  if (!Array.isArray(lista)) return null;
  return (lista as T[]).find((x) => x?.name === nome) ?? null;
}

/** Erro com codigo de contrato e HTTP: vira `{ error: codigo }` na resposta. */
export class FalhaConexao extends Error {
  constructor(public codigo: string, public http: number) { super(codigo); }
}

/**
 * Corpo de `webhook/set` que devolve a instancia ao webhook que ela tinha antes
 * (QR-1c), a partir do que `webhook/find` devolveu. Sem webhook anterior (find
 * vazio ou sem `url`): desligado e sem headers, para o segredo novo nao ficar
 * gravado; a `url` vai so porque o `set` a exige. O objeto anterior traz o
 * segredo de antes em `headers`: quem chama nunca loga nem devolve isto.
 */
export function corpoRestauracaoWebhook(anterior: unknown, urlNossa: string): { webhook: Record<string, unknown> } {
  const a = (anterior && typeof anterior === 'object' ? anterior : {}) as Record<string, unknown>;
  if (typeof a.url !== 'string' || !a.url) {
    return { webhook: { enabled: false, url: urlNossa, events: [], headers: {} } };
  }
  return {
    webhook: {
      enabled: a.enabled === true,
      url: a.url,
      events: Array.isArray(a.events) ? a.events : [],
      byEvents: a.webhookByEvents === true,
      base64: a.webhookBase64 === true,
      headers: a.headers && typeof a.headers === 'object' ? a.headers : {},
    },
  };
}

/**
 * ORDEM DO QR-1b: instancia -> webhook -> banco. `nina_settings` so e gravado
 * depois do webhook confirmado; se o webhook (ou a gravacao) falhar, nada e
 * gravado e a instancia criada NESTA chamada e apagada — a configuracao anterior
 * do tenant (ex.: Z-API) fica intacta. Instancia que ja existia nao e apagada.
 *
 * QR-1c, instancia que JA EXISTIA:
 * - manual: a instancia com o nome EXATO e conferida (`conferirExata`) antes de
 *   qualquer escrita; sem ela, `instance_not_found` e nada e tocado. (A nao
 *   manual ja passa por `tokenDoServidor`, que exige o nome exato.)
 * - com gravacao prevista: o webhook de antes e lido (`lerWebhook`) ANTES do
 *   `webhook/set`; se o registro ou a gravacao falhar, ele e devolvido
 *   (`restaurarWebhook`). Sem conseguir ler, nada e tocado.
 * Sem rede aqui: cada passo vem de fora (testado com dubles).
 */
export async function prepararConexao(p: {
  manual: boolean; // reaproveita a instancia ja gravada no tenant
  podeCriar: boolean; // so no servidor da plataforma
  segredoNovo: boolean; // tenant sem `evolution_webhook_secret`: gerado em memoria
  webhookSempre: boolean; // `start` e recriacao re-registram mesmo sem mudanca
  estado: () => Promise<string>;
  criar: () => Promise<string | null>; // devolve o token da instancia criada
  tokenDoServidor: () => Promise<string | null>;
  conferirExata: () => Promise<void>; // lanca instance_not_found sem o nome exato
  lerWebhook: (token: string | null) => Promise<unknown>; // lanca se nao conseguir ler
  registrarWebhook: (token: string | null) => Promise<void>; // lanca se falhar
  restaurarWebhook: (token: string | null, anterior: unknown) => Promise<void>;
  gravar: (token: string | null) => Promise<void>; // lanca se falhar
  apagar: () => Promise<void>;
}): Promise<{ st: string; mudou: boolean }> {
  let st = await p.estado();
  let token: string | null = null;
  let criada = false;
  if (st === 'inexistente') {
    if (!p.podeCriar) throw new FalhaConexao('instance_not_found', 404);
    token = await p.criar();
    criada = true;
    st = 'close';
  } else if (!p.manual) {
    // Existe sem estar gravada (start anterior interrompido): o token vem do servidor.
    token = await p.tokenDoServidor();
  } else {
    await p.conferirExata();
  }
  try {
    if (!p.manual && !token) throw new FalhaConexao('instance_token_missing', 502);
    const mudou = !p.manual || token !== null || p.segredoNovo;
    const anterior = !criada && mudou ? { webhook: await p.lerWebhook(token) } : null;
    try {
      if (mudou || p.webhookSempre) await p.registrarWebhook(token);
      if (mudou) await p.gravar(token);
    } catch (e) {
      if (anterior) await p.restaurarWebhook(token, anterior.webhook).catch(() => {});
      throw e;
    }
    return { st, mudou };
  } catch (e) {
    if (criada) await p.apagar().catch(() => {});
    throw e;
  }
}

/**
 * Os eventos que o nosso webhook assina na instancia. W03: `CONNECTION_UPDATE`
 * entrou para o `whatsapp_connection_status` mudar sem ninguem abrir a tela.
 * D05: `MESSAGES_UPDATE` (entregue/lida). e25: `CONTACTS_UPSERT` (o nome da AGENDA chega em
 * lista; o objeto unico de cada mensagem e o perfil e o evolution-webhook descarta). Instancia viva
 * sem algum deles cai em `evento` na `conferirWebhook` e e corrigida no proximo `status` sem QR (se a
 * URL for a nossa e houver segredo).
 */
export const EVENTOS_DO_WEBHOOK = ['MESSAGES_UPSERT', 'CONNECTION_UPDATE', 'MESSAGES_UPDATE', 'CONTACTS_UPSERT'];

/**
 * QR-3 · o webhook registrado na instancia (`GET /webhook/find`) e o certo?
 * Certo = ligado, URL do NOSSO `evolution-webhook`, os `EVENTOS_DO_WEBHOOK`,
 * header `x-nexo-secret` igual ao segredo gravado do tenant e `webhookBase64`.
 * Corrigir sozinho SO quando: vazio (sem URL), ou ja apontando para o nosso
 * desligado ou com segredo/evento/base64 errado. QUALQUER URL nao vazia que nao
 * e a nossa, ligada OU desligada: nao toca (`outro_destino`) — pode ser
 * instancia que nao e deste tenant, ou um destino que o cliente desligou. Sem
 * segredo gravado: nao corrige (`sem_segredo`): corrigir exigiria gravar segredo
 * novo no banco, e o `status` so escreve na Evolution. So NOMES de divergencia
 * saem daqui, nunca valores (o `find` traz o segredo).
 */
export type ConferenciaWebhook = {
  certo: boolean;
  divergencias: string[];
  podeCorrigir: boolean;
  alerta: 'outro_destino' | 'sem_segredo' | null;
};
export function conferirWebhook(find: unknown, esperado: { url: string; segredo: string }): ConferenciaWebhook {
  const w = (find && typeof find === 'object' ? find : {}) as Record<string, unknown>;
  const url = typeof w.url === 'string' ? w.url.trim() : '';
  const ligado = w.enabled === true;
  const eventos = Array.isArray(w.events) ? w.events : [];
  const headers = (w.headers && typeof w.headers === 'object' ? w.headers : {}) as Record<string, unknown>;
  const divergencias: string[] = [];
  if (!ligado) divergencias.push('desligado');
  if (url !== esperado.url) divergencias.push(url ? 'url' : 'sem_url');
  if (!EVENTOS_DO_WEBHOOK.every((e) => eventos.includes(e))) divergencias.push('evento');
  if (!esperado.segredo || headers['x-nexo-secret'] !== esperado.segredo) divergencias.push('segredo');
  if (w.webhookBase64 !== true) divergencias.push('base64');
  if (!divergencias.length) return { certo: true, divergencias, podeCorrigir: false, alerta: null };
  if (url && url !== esperado.url) return { certo: false, divergencias, podeCorrigir: false, alerta: 'outro_destino' };
  if (!esperado.segredo) return { certo: false, divergencias, podeCorrigir: false, alerta: 'sem_segredo' };
  return { certo: false, divergencias, podeCorrigir: true, alerta: null };
}
