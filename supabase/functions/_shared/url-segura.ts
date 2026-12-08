// URL SEGURA para buscar endereço que veio de fora (link do cliente, fonte da planilha, foto,
// redirect). Catálogo pelo site (tech lead, 13/11) e catalog-sync (PLANO §8 153).
//
//  - só http/https, portas padrão (80/443), sem usuário/senha na URL;
//  - o host é resolvido e TODOS os IPs têm de ser públicos: recusa localhost, rede privada,
//    link-local/metadata (169.254.169.254), CGNAT, multicast, reservados, ::1, fc00::/7,
//    fe80::/10, IPv4 dentro de IPv6 (mapeado e NAT64 64:ff9b::/96 decodificados e conferidos;
//    ::/96, 6to4 2002::/16, Teredo 2001::/32, 64:ff9b:1::/48 e 100::/64 recusados inteiros);
//  - CONEXÃO NO IP CONFERIDO (auditoria C 2.1, 14/11): nada de `fetch`, que resolveria o DNS de
//    novo (DNS rebinding). `Deno.connect` vai no IP que passou na conferência e o TLS
//    (`Deno.startTls`) confere o certificado contra o NOME do host; HTTP/1.1 mínimo por cima;
//  - cada salto de redirect (até 3) passa pela mesma conferência e conecta no IP dele;
//  - tempo total e tamanho limitados (lido em stream, cortado ao passar); tipo de conteúdo
//    conferido quando o chamador pede.
// Erro só por CÓDIGO (`ErroDeUrl.codigo`), nunca a URL nem a mensagem do servidor.

export type CodigoUrl = 'url_invalida' | 'url_bloqueada' | 'site_fora' | 'resposta_grande' | 'tipo_invalido';

export class ErroDeUrl extends Error {
  constructor(readonly codigo: CodigoUrl) {
    super(codigo);
    this.name = 'ErroDeUrl';
  }
}

export type Resolvedor = (host: string) => Promise<string[]>;

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function v4ParaNumero(ip: string): number | null {
  const m = ip.match(IPV4);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  if (p.some((x) => x > 255)) return null;
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

const FAIXAS_V4: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

function v4Privado(ip: string): boolean {
  const n = v4ParaNumero(ip);
  if (n === null) return true; // não é IPv4 válido: recusa
  return FAIXAS_V4.some(([base, bits]) => {
    const b = v4ParaNumero(base)!;
    const mascara = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return ((n & mascara) >>> 0) === ((b & mascara) >>> 0);
  });
}

/** Expande um IPv6 (com `::` e IPv4 no fim) em 8 grupos de 16 bits; null se inválido. */
function v6Grupos(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const v4 = s.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4) {
    const n = v4ParaNumero(v4[1]);
    if (n === null) return null;
    s = s.slice(0, -v4[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const partes = s.split('::');
  if (partes.length > 2) return null;
  const esq = partes[0] ? partes[0].split(':') : [];
  const dir = partes.length === 2 && partes[1] ? partes[1].split(':') : [];
  const faltam = 8 - esq.length - dir.length;
  if (partes.length === 1 && faltam !== 0) return null;
  if (faltam < 0) return null;
  const grupos = [...esq, ...Array(partes.length === 2 ? faltam : 0).fill('0'), ...dir];
  if (grupos.length !== 8 || grupos.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return grupos.map((g) => parseInt(g, 16));
}

/** IP que NÃO pode ser destino (privado, local, metadata, reservado...). IP inválido também. */
export function ipNaoPublico(ip: string): boolean {
  if (IPV4.test(ip)) return v4Privado(ip);
  const g = v6Grupos(ip);
  if (!g) return true;
  const v4De = (a: number, b: number) => `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  if (g.slice(0, 6).every((x) => x === 0)) return true; // ::/96 (::, ::1 e IPv4-compatível como ::7f00:1)
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return v4Privado(v4De(g[6], g[7])); // ::ffff:a.b.c.d
  if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return true; // ::ffff:0:a.b.c.d (traduzido)
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4Privado(v4De(g[6], g[7])); // NAT64 /96
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true; // 64:ff9b:1::/48 (NAT64 local)
  if (g[0] === 0x2002) return true; // 6to4 2002::/16
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo 2001::/32
  if (g[0] === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return true; // descarte 100::/64
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentação
  return false;
}

/** DNS de verdade: A e AAAA. IP literal volta ele mesmo. Sem resposta = lista vazia. */
export const resolvedorPadrao: Resolvedor = async (host) => {
  const h = host.replace(/^\[|\]$/g, '');
  if (IPV4.test(h) || h.includes(':')) return [h];
  const out: string[] = [];
  for (const tipo of ['A', 'AAAA'] as const) {
    try { out.push(...(await Deno.resolveDns(h, tipo))); } catch { /* sem registro desse tipo */ }
  }
  return out;
};

/** Confere a URL (esquema, porta, credencial, host e IPs). Devolve a URL normalizada. */
export async function conferirUrl(bruta: string, resolver: Resolvedor = resolvedorPadrao): Promise<URL> {
  return (await conferirUrlEIps(bruta, resolver)).url;
}

/** Como `conferirUrl`, devolvendo também os IPs conferidos: é neles que a conexão vai. */
export async function conferirUrlEIps(bruta: string, resolver: Resolvedor = resolvedorPadrao): Promise<{ url: URL; ips: string[] }> {
  let u: URL;
  try { u = new URL(bruta); } catch { throw new ErroDeUrl('url_invalida'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new ErroDeUrl('url_bloqueada');
  if (u.username || u.password) throw new ErroDeUrl('url_bloqueada');
  if (u.port && u.port !== '80' && u.port !== '443') throw new ErroDeUrl('url_bloqueada');
  const host = u.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new ErroDeUrl('url_bloqueada');
  }
  const ips = await resolver(host);
  if (ips.length === 0) throw new ErroDeUrl('site_fora');
  if (ips.some(ipNaoPublico)) throw new ErroDeUrl('url_bloqueada');
  return { url: u, ips };
}

// ------------------------------------------------------------------------------------------------
// TRANSPORTE: conecta no IP conferido (nunca resolve o host de novo) e fala HTTP/1.1.
// ------------------------------------------------------------------------------------------------

/** Abre a requisição GET para `u` conectando SÓ em `ips` (os conferidos). Não segue redirect. */
export type Transporte = (u: URL, ips: string[], init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;

const CR = 13, LF = 10;
const NOME_DE_CABECALHO = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const CABECALHOS_NOSSOS = new Set(['host', 'connection', 'accept-encoding', 'content-length', 'transfer-encoding']);
const LIMITE_CABECALHO = 64 * 1024;

class Leitor {
  private buf: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  private fim = false;
  constructor(private conn: Deno.Conn) {}
  private async encher(): Promise<boolean> {
    if (this.fim) return false;
    const p = new Uint8Array(16 * 1024);
    const n = await this.conn.read(p);
    if (n === null) { this.fim = true; return false; }
    const novo = new Uint8Array(this.buf.length + n);
    novo.set(this.buf); novo.set(p.subarray(0, n), this.buf.length);
    this.buf = novo;
    return true;
  }
  /** Lê até CRLF (sem ele). null = conexão fechou antes. */
  async linha(limite: number): Promise<string | null> {
    let de = 0;
    for (;;) {
      for (let i = Math.max(0, de - 1); i + 1 < this.buf.length; i++) {
        if (this.buf[i] === CR && this.buf[i + 1] === LF) {
          const l = new TextDecoder('latin1').decode(this.buf.subarray(0, i));
          this.buf = this.buf.subarray(i + 2);
          return l;
        }
      }
      de = this.buf.length;
      if (this.buf.length > limite) throw new ErroDeUrl('site_fora');
      if (!(await this.encher())) return null;
    }
  }
  /** Até `max` bytes (o que já houver no buffer, ou uma leitura nova). null = fim. */
  async pedaco(max: number): Promise<Uint8Array<ArrayBuffer> | null> {
    if (this.buf.length === 0 && !(await this.encher())) return null;
    const n = Math.min(max, this.buf.length);
    const out = this.buf.slice(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }
}

async function escreverTudo(conn: Deno.Conn, dados: Uint8Array) {
  let pos = 0;
  while (pos < dados.length) pos += await conn.write(dados.subarray(pos));
}

async function conectar(ips: string[], porta: number, signal: AbortSignal): Promise<Deno.TcpConn> {
  const abortou = new Promise<never>((_, rej) => signal.addEventListener('abort', () => rej(new ErroDeUrl('site_fora')), { once: true }));
  abortou.catch(() => {});
  for (const ip of ips) {
    if (signal.aborted) break;
    try {
      return await Promise.race([Deno.connect({ hostname: ip, port: porta }), abortou]);
    } catch { /* próximo IP conferido */ }
  }
  throw new ErroDeUrl('site_fora');
}

/** Transporte de produção: Deno.connect no IP conferido + TLS pelo nome do host + HTTP/1.1. */
export const transporteNoIpConferido: Transporte = async (u, ips, init) => {
  if (typeof Deno?.connect !== 'function' || (u.protocol === 'https:' && typeof Deno?.startTls !== 'function')) {
    throw new ErroDeUrl('site_fora'); // runtime sem socket: falha FECHADA, nunca cai para fetch
  }
  const porta = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const tcp = await conectar(ips, porta, init.signal);
  let conn: Deno.Conn = tcp;
  let fechada = false;
  const fechar = () => { if (!fechada) { fechada = true; try { conn.close(); } catch { /* já fechada */ } } };
  init.signal.addEventListener('abort', fechar, { once: true });
  try {
    if (u.protocol === 'https:') {
      conn = await Deno.startTls(tcp, { hostname: u.hostname.replace(/^\[|\]$/g, ''), alpnProtocols: ['http/1.1'] });
    }
    const linhas = [`GET ${u.pathname || '/'}${u.search} HTTP/1.1`, `Host: ${u.host}`, 'Connection: close', 'Accept-Encoding: gzip, deflate'];
    for (const [k, v] of Object.entries(init.headers)) {
      if (!NOME_DE_CABECALHO.test(k) || /[\r\n\0]/.test(v)) throw new ErroDeUrl('url_invalida');
      if (!CABECALHOS_NOSSOS.has(k.toLowerCase())) linhas.push(`${k}: ${v}`);
    }
    await escreverTudo(conn, new TextEncoder().encode(linhas.join('\r\n') + '\r\n\r\n'));

    const leitor = new Leitor(conn);
    const inicial = await leitor.linha(LIMITE_CABECALHO);
    const st = inicial?.match(/^HTTP\/1\.[01] (\d{3})/);
    if (!st) throw new ErroDeUrl('site_fora');
    const status = Number(st[1]);
    if (status < 200 || status > 599) throw new ErroDeUrl('site_fora');
    const headers = new Headers();
    let tamanhoCabecalho = 0;
    for (;;) {
      const l = await leitor.linha(LIMITE_CABECALHO);
      if (l === null) throw new ErroDeUrl('site_fora');
      if (l === '') break;
      tamanhoCabecalho += l.length;
      if (tamanhoCabecalho > LIMITE_CABECALHO) throw new ErroDeUrl('site_fora');
      const i = l.indexOf(':');
      if (i <= 0) continue;
      try { headers.append(l.slice(0, i).trim(), l.slice(i + 1).trim()); } catch { /* cabeçalho inválido: ignora */ }
    }

    const semCorpo = status === 204 || status === 304;
    const chunked = (headers.get('transfer-encoding') ?? '').toLowerCase().includes('chunked');
    const declarado = headers.get('content-length');
    let restante = !chunked && declarado !== null && /^\d+$/.test(declarado.trim()) ? Number(declarado.trim()) : null;
    let chunkFalta = 0;
    let terminou = semCorpo;
    const bruto = new ReadableStream<Uint8Array<ArrayBuffer>>({
      async pull(ctrl) {
        try {
          if (terminou) { fechar(); ctrl.close(); return; }
          if (chunked) {
            if (chunkFalta === 0) {
              const tam = await leitor.linha(1024);
              if (tam === null) throw new ErroDeUrl('site_fora');
              const n = parseInt(tam.split(';')[0].trim(), 16);
              if (!Number.isFinite(n) || n < 0) throw new ErroDeUrl('site_fora');
              if (n === 0) {
                for (let t = await leitor.linha(LIMITE_CABECALHO); t; t = await leitor.linha(LIMITE_CABECALHO)) { /* trailers */ }
                terminou = true; fechar(); ctrl.close(); return;
              }
              chunkFalta = n;
            }
            const p = await leitor.pedaco(chunkFalta);
            if (!p) throw new ErroDeUrl('site_fora');
            chunkFalta -= p.length;
            if (chunkFalta === 0 && (await leitor.linha(2)) !== '') throw new ErroDeUrl('site_fora');
            ctrl.enqueue(p);
            return;
          }
          if (restante !== null) {
            if (restante === 0) { terminou = true; fechar(); ctrl.close(); return; }
            const p = await leitor.pedaco(restante);
            if (!p) throw new ErroDeUrl('site_fora');
            restante -= p.length;
            ctrl.enqueue(p);
            return;
          }
          const p = await leitor.pedaco(64 * 1024);
          if (!p) { terminou = true; fechar(); ctrl.close(); return; }
          ctrl.enqueue(p);
        } catch (e) {
          fechar();
          ctrl.error(e instanceof ErroDeUrl ? e : new ErroDeUrl('site_fora'));
        }
      },
      cancel() { fechar(); },
    });
    const codificacao = (headers.get('content-encoding') ?? '').toLowerCase().trim();
    let corpo: ReadableStream<Uint8Array> = bruto;
    const descomprime = (f: 'gzip' | 'deflate') => bruto.pipeThrough(new DecompressionStream(f) as unknown as ReadableWritablePair<Uint8Array, Uint8Array<ArrayBuffer>>);
    if (codificacao === 'gzip' || codificacao === 'x-gzip') corpo = descomprime('gzip');
    else if (codificacao === 'deflate') corpo = descomprime('deflate');
    else if (codificacao && codificacao !== 'identity') throw new ErroDeUrl('site_fora');
    if (codificacao && codificacao !== 'identity') { headers.delete('content-encoding'); headers.delete('content-length'); }
    if (semCorpo) fechar();
    return new Response(semCorpo ? null : corpo, { status, headers });
  } catch (e) {
    fechar();
    throw e instanceof ErroDeUrl ? e : new ErroDeUrl('site_fora');
  }
};

let transportePadrao: Transporte = transporteNoIpConferido;
/** SÓ PARA TESTE: troca o transporte padrão (null volta ao de produção). Produção nunca chama. */
export function trocarTransporteParaTeste(t: Transporte | null) {
  transportePadrao = t ?? transporteNoIpConferido;
}

export type OpcoesDeBusca = {
  /** Padrão: conexão no IP conferido. Teste injeta o seu (recebe os IPs conferidos). */
  transporte?: Transporte;
  resolver?: Resolvedor;
  limiteBytes: number;
  timeoutMs: number;
  /** Prefixos aceitos do Content-Type (ex.: ['text/html', 'application/json']). Vazio = qualquer. */
  tipos?: string[];
  headers?: Record<string, string>;
  maxSaltos?: number;
};

export type Resposta = { status: number; url: string; tipo: string; headers: Headers; bytes: Uint8Array | null };

/**
 * GET seguro. Segue até `maxSaltos` redirects, cada um conferido. Resposta não-2xx volta com
 * `bytes: null` (o chamador decide); 2xx volta com o corpo inteiro (até `limiteBytes`).
 */
export async function buscarSeguro(bruta: string, o: OpcoesDeBusca): Promise<Resposta> {
  const transporte = o.transporte ?? transportePadrao;
  const ctrl = new AbortController();
  const corte = { tempo: false };
  const timer = setTimeout(() => { corte.tempo = true; ctrl.abort(); }, o.timeoutMs);
  try {
    let atual = bruta;
    let origem: string | null = null;
    for (let salto = 0; ; salto++) {
      const { url: u, ips } = await conferirUrlEIps(atual, o.resolver);
      origem ??= u.origin;
      // Cabeçalho do chamador (ex.: autenticação da fonte) só vai para a MESMA origem: um
      // redirect para outro host não leva o segredo.
      const headers = u.origin === origem ? (o.headers ?? {}) : {};
      let r: Response;
      try {
        r = await transporte(u, ips, { headers, signal: ctrl.signal });
      } catch (e) {
        if (e instanceof ErroDeUrl && e.codigo !== 'site_fora') throw e;
        throw new ErroDeUrl('site_fora');
      }
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
        await r.body?.cancel().catch(() => {});
        if (salto >= (o.maxSaltos ?? 3)) throw new ErroDeUrl('site_fora');
        atual = new URL(r.headers.get('location')!, u).href;
        continue;
      }
      const tipo = (r.headers.get('content-type') ?? '').toLowerCase();
      if (r.status < 200 || r.status > 299) {
        await r.body?.cancel().catch(() => {});
        return { status: r.status, url: u.href, tipo, headers: r.headers, bytes: null };
      }
      if (o.tipos?.length && !o.tipos.some((t) => tipo.startsWith(t))) {
        await r.body?.cancel().catch(() => {});
        throw new ErroDeUrl('tipo_invalido');
      }
      const declarado = Number(r.headers.get('content-length') ?? 'NaN');
      if (Number.isFinite(declarado) && declarado > o.limiteBytes) {
        await r.body?.cancel().catch(() => {});
        throw new ErroDeUrl('resposta_grande');
      }
      const partes: Uint8Array[] = [];
      let total = 0;
      const leitor = r.body?.getReader();
      try {
        while (leitor) {
          const { done, value } = await leitor.read();
          if (done) break;
          total += value.byteLength;
          if (total > o.limiteBytes) {
            await leitor.cancel().catch(() => {});
            throw new ErroDeUrl('resposta_grande');
          }
          partes.push(value);
        }
      } catch (e) {
        if (e instanceof ErroDeUrl) throw e;
        throw new ErroDeUrl('site_fora');
      }
      const bytes = new Uint8Array(total);
      let pos = 0;
      for (const p of partes) { bytes.set(p, pos); pos += p.byteLength; }
      return { status: r.status, url: u.href, tipo, headers: r.headers, bytes };
    }
  } catch (e) {
    if (corte.tempo) throw new ErroDeUrl('site_fora');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export const comoTexto = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : '');
