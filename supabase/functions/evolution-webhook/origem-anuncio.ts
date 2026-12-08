// ORIGEM DE ANUNCIO DO META (clique para o WhatsApp) na entrada da Evolution.
//
// O anuncio vem em `data.contextInfo.externalAdReply` do evento — no nivel do
// evento, nao dentro de `data.message` (conferido no banco em 17/11: as 19
// mensagens com anuncio da Cliente A em 30 dias tem esse caminho). O parser
// guarda `data` inteiro em `m.raw`, entao o caminho aqui e `raw.contextInfo`.
//
//   - id do anuncio = `sourceId`, e so quando `sourceType = 'ad'`;
//   - `ctwaClid` vem em parte das mensagens; quando vem, vai para `deals.ctwa_clid`;
//   - `title`/`body` sao o texto do criativo, NAO nome de campanha: nao gravamos.
//
// Mensagem da propria clinica (`fromMe`) nunca marca origem: o anuncio que ela
// cita nao diz de onde o lead veio.

import type { OrigemAnuncio } from "../_shared/origem-anuncio.ts";

const texto = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : null;

export function origemDoAnuncio(raw: unknown, fromMe: boolean | undefined): OrigemAnuncio | null {
  if (fromMe === true) return null;
  // deno-lint-ignore no-explicit-any
  const ear = (raw as any)?.contextInfo?.externalAdReply;
  if (!ear || typeof ear !== 'object' || ear.sourceType !== 'ad') return null;
  const adId = texto(ear.sourceId);
  if (!adId) return null;
  return { adId, ctwaClid: texto(ear.ctwaClid) };
}
