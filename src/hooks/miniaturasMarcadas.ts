import { MessageType, type UIMessage } from '../types';

// e57: regras puras da miniatura de VIDEO marcado (o hook useMiniaturasMarcadas as usa).

export const MINIATURAS_POR_CHAMADA = 20;
const LIMITE_BASE64 = 200_000;

export type Original = Pick<UIMessage, 'id' | 'type'>;

/** Ids de originais de video marcados que ainda nao foram pedidos (sem repetir). */
export function videosMarcadosParaMiniatura(
  mensagens: Pick<UIMessage, 'replyToId'>[],
  acharOriginal: (id: string) => Original | undefined,
  jaPedidos: ReadonlySet<string>,
): string[] {
  const ids = new Set<string>();
  for (const m of mensagens) {
    if (!m.replyToId || jaPedidos.has(m.replyToId)) continue;
    if (acharOriginal(m.replyToId)?.type === MessageType.VIDEO) ids.add(m.replyToId);
  }
  return [...ids];
}

export const LIMITE_BYTES = 100_000;

/** Bytes do JPEG a partir do objeto que o webhook grava ({"0":255,"1":216,...}):
 *  so indices seguidos de 0 a n-1, cada valor inteiro de 0 a 255, no maximo
 *  LIMITE_BYTES e comecando pelo cabecalho JPEG (FF D8 FF). Qualquer outra coisa: null. */
export function bytesDaMiniatura(v: unknown): Uint8Array | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const obj = v as Record<string, unknown>;
  const n = Object.keys(obj).length;
  if (n < 3 || n > LIMITE_BYTES) return null;
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const b = obj[String(i)];
    if (typeof b !== 'number' || !Number.isInteger(b) || b < 0 || b > 255) return null;
    bytes[i] = b;
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
  return bytes;
}

function base64DosBytes(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** `data:` da miniatura: objeto de bytes (formato do webhook) ou texto base64 limpo,
 *  sempre de tamanho de miniatura; senao nada (a previa fica no texto "Vídeo"). */
export function srcDaMiniatura(v: unknown): string | null {
  if (typeof v === 'string') {
    if (!v || v.length > LIMITE_BASE64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(v)) return null;
    return `data:image/jpeg;base64,${v}`;
  }
  const bytes = bytesDaMiniatura(v);
  return bytes ? `data:image/jpeg;base64,${base64DosBytes(bytes)}` : null;
}

export function emLotes<T>(itens: T[], tamanho: number): T[][] {
  const lotes: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) lotes.push(itens.slice(i, i + tamanho));
  return lotes;
}
