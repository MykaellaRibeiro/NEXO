// D33 · regras puras da `tracking-redirect` (sem rede, sem banco): testadas em
// `logica.test.ts`. O handler (`index.ts`) só junta isto com a leitura do link.

/** Texto único para código inexistente e arquivado (FLUXO §15): não diz qual dos dois. */
export const TEXTO_INATIVO = 'Este link não está mais ativo.';

/** Alfabeto do código (sem 0 O 1 I), 4 a 6 símbolos — o mesmo CHECK de `tracking_links.code`. */
const FORMATO = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4,6}$/;

/**
 * Código a partir do caminho: `/tracking-redirect/<code>` (o gateway pode ou não
 * manter `/functions/v1`). Maiúsculas; fora do formato → null (nem vai ao banco).
 */
export function codigoDoCaminho(pathname: string): string | null {
  const partes = pathname.split('/').filter(Boolean);
  const i = partes.lastIndexOf('tracking-redirect');
  const bruto = i >= 0 ? partes[i + 1] : undefined;
  if (!bruto || partes.length > i + 2) return null;
  const code = decodeURIComponent(bruto).trim().toUpperCase();
  return FORMATO.test(code) ? code : null;
}

/** `wa.me` com a mensagem e o código: `message_text + ' [NX-<code>]'`. */
export function urlDoWhatsApp(destinationPhone: string, messageText: string, code: string): string {
  const fone = destinationPhone.replace(/\D/g, '');
  return `https://wa.me/${fone}?text=${encodeURIComponent(`${messageText} [NX-${code}]`)}`;
}

/**
 * Robô de prévia de link (colar o link numa conversa ou post busca a página): não
 * conta clique. Lista dos que montam prévia; navegador de verdade não casa.
 */
const ROBOS = /facebookexternalhit|facebot|whatsapp|telegrambot|slackbot|twitterbot|linkedinbot|discordbot|skypeuripreview|applebot|googlebot|bingbot|embedly|pinterest/i;
export function ehRoboDePrevia(userAgent: string | null): boolean {
  return !!userAgent && ROBOS.test(userAgent);
}

/** IP de quem clicou: o primeiro do `x-forwarded-for` (ou `x-real-ip`). Nunca é gravado. */
export function ipDaRequisicao(headers: Headers): string | null {
  const xff = headers.get('x-forwarded-for');
  const ip = (xff ? xff.split(',')[0] : headers.get('x-real-ip') ?? '').trim();
  return ip || null;
}

/** sha256(IP | sal | dia UTC) em hex: o mesmo IP no mesmo dia dá o mesmo hash; o IP não volta. */
export async function hashDoIp(ip: string | null, sal: string | null, agora: Date): Promise<string | null> {
  if (!ip || !sal) return null;
  const dia = agora.toISOString().slice(0, 10);
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${ip}|${sal}|${dia}`)));
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * §8 88: hash CURTO do navegador (16 hex) com o MESMO sal e o MESMO dia do `ip_hash`.
 * Separa aparelhos diferentes atrás do mesmo IP no "clique único"; o user-agent cru
 * nunca é gravado nem vai para o log.
 */
export async function hashDoNavegador(userAgent: string | null, sal: string | null, agora: Date): Promise<string | null> {
  if (!userAgent || !sal) return null;
  const dia = agora.toISOString().slice(0, 10);
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ua:${userAgent}|${sal}|${dia}`)));
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

/** Corta texto livre do cabeçalho (referer) para não guardar lixo grande. */
export const corta = (v: string | null, max = 300): string | null => (v ? v.slice(0, max) : null);
