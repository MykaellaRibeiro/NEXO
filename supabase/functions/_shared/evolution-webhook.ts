/**
 * REGISTRO DO WEBHOOK NA INSTANCIA DA EVOLUTION — o miolo de `webhook/set` +
 * `webhook/find` que era do `evolution-setup-webhook`, agora com a configuracao
 * EM MEMORIA. Dois chamadores: `evolution-setup-webhook` (le do banco) e
 * `whatsapp-connect` (QR-1b: registra ANTES de gravar `nina_settings`, entao o
 * banco ainda nao tem a configuracao nova).
 *
 * O SEGREDO NUNCA SAI DAQUI: `/webhook/set` e `/webhook/find` DEVOLVEM o objeto
 * `headers` gravado — o segredo volta no corpo. Nenhuma resposta e logada nem
 * repassada crua; so `enabled`, `events` e `base64` sao extraidos.
 *
 * `fetch` que nao chega no servidor LANCA (o chamador decide o que isso vira),
 * inclusive por timeout: cada fetch tem `TIMEOUT_MS`, o mesmo da `whatsapp-connect`.
 */
import { conferirWebhook, EVENTOS_DO_WEBHOOK } from './evolution-connect.ts';

const TIMEOUT_MS = 20_000;

export type WebhookOk = { ok: true; webhook: { enabled: boolean; events: string[]; base64: boolean } };
export type WebhookFalha = {
  ok: false;
  error: 'evolution_unauthorized' | 'instance_not_found' | 'webhook_set_failed';
  status?: number;
  persisted?: false;
  webhook?: { enabled: boolean; events: string[]; base64: boolean };
  /** QR-3: NOMES do que a releitura achou diferente do enviado (nunca valores). */
  divergencias?: string[];
};

/** 32 bytes de `crypto.getRandomValues` em hex (64 chars). Nunca `Math.random`. */
export function gerarSegredoWebhook(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function registrarWebhookEvolution(p: {
  base: string; instancia: string; apiKey: string; segredo: string; webhookUrl: string; log: string;
}): Promise<WebhookOk | WebhookFalha> {
  const base = p.base.replace(/\/+$/, '');
  // Percent-encode obrigatorio: nome de instancia e string livre ('Pessoa A').
  const instancia = encodeURIComponent(p.instancia);

  // `enabled`, `events` e `headers` NO MESMO CORPO: com `enabled: false` a
  // Evolution ZERA o `events` (medido 3x na 2.3.7 em 08/09/2026).
  const setRes = await fetch(`${base}/webhook/set/${instancia}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: p.apiKey },
    body: JSON.stringify({
      webhook: {
        enabled: true,
        url: p.webhookUrl,
        events: EVENTOS_DO_WEBHOOK,
        base64: true,
        headers: { 'x-nexo-secret': p.segredo },
      },
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (!setRes.ok) {
    // Corpo de erro NAO e lido: costuma ecoar o que foi enviado (o segredo).
    if (setRes.status === 401 || setRes.status === 403) {
      console.warn(`${p.log} api_key recusada pelo servidor (HTTP ${setRes.status})`);
      return { ok: false, error: 'evolution_unauthorized', status: setRes.status };
    }
    if (setRes.status === 404) {
      console.warn(`${p.log} instancia nao encontrada no servidor`);
      return { ok: false, error: 'instance_not_found', status: setRes.status };
    }
    console.error(`${p.log} webhook/set falhou HTTP ${setRes.status}`);
    return { ok: false, error: 'webhook_set_failed', status: setRes.status };
  }

  // O `set` devolve 201 mesmo quando o `events` nao gruda: confere pelo `find`.
  const findRes = await fetch(`${base}/webhook/find/${instancia}`, {
    headers: { apikey: p.apiKey }, signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!findRes.ok) {
    console.error(`${p.log} webhook/find falhou HTTP ${findRes.status}`);
    return { ok: false, error: 'webhook_set_failed', status: findRes.status, persisted: false };
  }

  // ESTE OBJETO CONTEM `headers` COM O SEGREDO: so tres campos e NOMES de
  // divergencia saem dele. QR-3: a releitura confere os 5 criterios do que foi
  // enviado (ligado, URL nossa, os `EVENTOS_DO_WEBHOOK`, `x-nexo-secret`, base64) pela
  // MESMA regra do `status` (`conferirWebhook`); qualquer um diferente e falha.
  const encontrado = await findRes.json().catch(() => null);
  const enabled = encontrado?.enabled === true;
  const events: string[] = Array.isArray(encontrado?.events) ? encontrado.events : [];
  const base64 = encontrado?.webhookBase64 === true;
  const { divergencias } = conferirWebhook(encontrado, { url: p.webhookUrl, segredo: p.segredo });
  if (divergencias.length) {
    console.error(`${p.log} webhook NAO persistiu divergencias=${divergencias.join(',')}`);
    return { ok: false, error: 'webhook_set_failed', persisted: false, webhook: { enabled, events, base64 }, divergencias };
  }
  return { ok: true, webhook: { enabled, events, base64 } };
}
