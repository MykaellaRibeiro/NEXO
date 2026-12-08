// e63 (18/11): o BINARIO da Evolution nao entra mais no INSERT.
//
// Com base64 ligado no webhook, a midia vem no proprio payload (`data.message.base64`) e
// ia inteira para `messages.metadata.raw` no INSERT (e para `message_grouping_queue`).
// Video de 13 MB = INSERT de ~13 MB = `statement_timeout` de 8 s do `authenticator`
// (57014): a mensagem se perdia (7 videos em 18/11, Cliente A e Cliente E). Agora:
//   - os INSERTs gravam o `raw` SEM o binario (`rawSemBase64`); o upload para o
//     `chat-media` usa os bytes que ja estao em memoria (`{...m.raw}`), nao a linha;
//   - a fila de agrupamento so leva o base64 no AUDIO (o grouper so usa os bytes para
//     transcrever; os outros tipos nao leem);
//   - se o upload falhar, o base64 volta para a linha (para o backfill, `scripts/midia/
//     backfill.ts` caso a) SO ate 2 MB, num UPDATE em segundo plano (decisao b1). Acima
//     disso nao volta (b2): o arquivo fica na Evolution (`downloadMedia` pelo key.id).
//
// Roda com service_role: toda leitura e escrita leva o `tenant_id` da LINHA gravada.
import { guardarMidiaRecebida, semBase64, type ResultadoMidia } from '../_shared/midia-recebida.ts';

type LinhaGravada = Parameters<typeof guardarMidiaRecebida>[1];

export const LIMITE_RESERVA_BASE64_BYTES = 2 * 1024 * 1024;

/** O `raw` da Evolution sem o binario (`raw.base64` e `raw.message.base64`). */
export const rawSemBase64 = (raw: unknown): unknown => semBase64({ raw }).raw;

/** Bytes que o base64 representa (sem decodificar). */
export const bytesDoBase64 = (b64: string): number =>
  Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);

export type DesfechoReserva = 'nao_precisou' | 'sem_base64' | 'guardada' | 'grande' | 'erro';

// deno-lint-ignore no-explicit-any
type Cliente = any;

const logar = (evento: string, messageId: unknown, codigo: string) =>
  console.error(`[midia-recebida] ${evento} message=${String(messageId ?? '')} codigo=${codigo}`);

/**
 * Sobe a midia pelo helper de sempre (`guardarMidiaRecebida`) e, se ele falhar, guarda o
 * base64 na linha para o backfill — so ate 2 MB. Nunca lanca.
 */
// deno-lint-ignore no-explicit-any
export async function guardarMidiaDaEvolution(sb: Cliente, linha: LinhaGravada, messageData: any): Promise<{ midia: ResultadoMidia; reserva: DesfechoReserva }> {
  const midia = await guardarMidiaRecebida(sb, linha, messageData);
  if (midia !== 'falhou') return { midia, reserva: 'nao_precisou' };
  return { midia, reserva: await reservarBase64(sb, linha, messageData) };
}

// deno-lint-ignore no-explicit-any
async function reservarBase64(sb: Cliente, linha: LinhaGravada, messageData: any): Promise<DesfechoReserva> {
  try {
    const b64 = typeof messageData?.message?.base64 === 'string' && messageData.message.base64
      ? messageData.message.base64
      : typeof messageData?.base64 === 'string' ? messageData.base64 : '';
    if (!b64) return 'sem_base64';
    if (bytesDoBase64(b64) > LIMITE_RESERVA_BASE64_BYTES) {
      logar('base64_nao_guardado_grande', linha?.id, 'acima_de_2mb');
      return 'grande';
    }
    const { data: atual, error: erroLer } = await sb.from('messages')
      .select('metadata').eq('id', linha.id).eq('tenant_id', linha.tenant_id).maybeSingle();
    if (erroLer || !atual) {
      logar('base64_reserva_falhou', linha?.id, String(erroLer?.code ?? 'sem_linha'));
      return 'erro';
    }
    const md = atual.metadata && typeof atual.metadata === 'object' ? atual.metadata : {};
    const raw = md.raw && typeof md.raw === 'object' ? md.raw : {};
    const message = raw.message && typeof raw.message === 'object' ? raw.message : {};
    // `media_url` ainda nulo: se outro caminho subiu o arquivo no meio, nao precisa mais.
    const { error } = await sb.from('messages')
      .update({ metadata: { ...md, raw: { ...raw, message: { ...message, base64: b64 } } } })
      .eq('id', linha.id)
      .eq('tenant_id', linha.tenant_id)
      .is('media_url', null);
    if (error) {
      logar('base64_reserva_falhou', linha?.id, String(error.code ?? 'erro'));
      return 'erro';
    }
    return 'guardada';
  } catch (e) {
    logar('base64_reserva_falhou', linha?.id, e instanceof Error ? e.name : 'erro');
    return 'erro';
  }
}
