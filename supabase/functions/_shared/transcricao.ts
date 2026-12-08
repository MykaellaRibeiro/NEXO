// Transcricao de audio (STT) por Grok, da xAI.
//
// POR QUE AQUI E NAO DENTRO DO message-grouper: o grouper foi o primeiro
// chamador, nao o unico. O `simulate-audio-webhook` e o segundo desde 10/09/2026
// (`simulate-audio-webhook:78`), quando o STT proprio dele — ElevenLabs Scribe,
// com leitura de `nina_settings.elevenlabs_api_key` — saiu e virou uma chamada
// a esta funcao. Dois chamadores, um caminho so: mudanca de transcricao vale
// para os dois de uma vez.
//
// A CHAVE E SECRET DE PLATAFORMA, `XAI_API_KEY`, lida do ambiente da function.
// Nao e coluna de `nina_settings` e nao e literal: STT nao e credencial de
// cliente, e o custo ($0.10/hora) e da plataforma. Consequencia a registrar: um
// cliente sem chave propria nao existe neste desenho — se o secret nao estiver
// setado, NINGUEM transcreve, e e por isso que essa falha tem etapa e
// placeholder proprios (`sem_secret`), separados de erro de rede ou do Grok.
//
// A CHAVE NUNCA E LOGADA. O unico lugar onde ela aparece e o header da
// requisicao; os logs desta funcao carregam status HTTP e corpo de erro
// truncado, nunca o header e nunca `Deno.env`.

import { MODELO_STT } from './precos-ia.ts';
import { registrarUsoIa } from './uso-ia.ts';

const STT_URL = 'https://api.x.ai/v1/stt';

// Teto por audio. O grouper ja segura o isolate por ate 30s na auto-reinvocacao
// (`message-grouper:376-402`), entao dezenas de segundos aqui nao sao novidade
// para esta function — mas espera sem teto e como o isolate morre no meio e a
// mensagem fica sem marca nenhuma. 20s: audio de WhatsApp e curto, e o que
// passa disso ja e sintoma, nao lentidao normal.
const TIMEOUT_MS = 20_000;

// Etapa da falha. Existe para o log distinguir as tres coisas que o chamador
// nao consegue separar sozinho: se foi o Grok que recusou, se foi a espera, ou
// se a chave nem esta no ambiente. Download NAO esta aqui de proposito — ele
// acontece antes desta funcao, no chamador, e e ele quem rotula aquele caso.
export type EtapaFalhaTranscricao =
  | 'sem_secret'   // XAI_API_KEY ausente no ambiente da function
  | 'timeout'      // passou de TIMEOUT_MS esperando o Grok
  | 'http'         // Grok respondeu status de erro
  | 'sem_texto'    // Grok respondeu 2xx sem texto aproveitavel
  | 'rede';        // fetch caiu antes de haver resposta

export type ResultadoTranscricao =
  | { texto: string; etapa: null; detalhe: null }
  | { texto: null; etapa: EtapaFalhaTranscricao; detalhe: string };

// Nome de arquivo com extensao coerente com o mime. O endpoint batch do Grok
// auto-detecta o container — o Opus do WhatsApp serve sem conversao — mas
// mandar a extensao certa e de graca e tira a deteccao do caminho critico.
function nomeDoArquivo(mimeType: string | null): string {
  const base = (mimeType || '').split(';')[0].trim().toLowerCase();
  switch (base) {
    case 'audio/ogg':
    case 'audio/opus':
    case 'audio/ogg; codecs=opus':
      return 'audio.ogg';
    case 'audio/mpeg':
    case 'audio/mp3':
      return 'audio.mp3';
    case 'audio/mp4':
    case 'audio/x-m4a':
    case 'audio/aac':
      return 'audio.m4a';
    case 'audio/wav':
    case 'audio/x-wav':
    case 'audio/wave':
      return 'audio.wav';
    case 'audio/webm':
      return 'audio.webm';
    default:
      // Sem extensao: deixa a auto-deteccao do endpoint decidir.
      return 'audio';
  }
}

/**
 * Transcreve `bytes` e devolve o texto, ou `null` com a etapa da falha.
 *
 * NUNCA LANCA. Quem chama esta na cadeia de entrada da IA, onde excecao
 * significa mensagem perdida — o contrato e sempre devolver um resultado.
 *
 * @param bytes    binario do audio, ja baixado pelo chamador
 * @param mimeType mime do provedor, quando ele manda (Evolution e Z-API mandam;
 *                 a Meta nao grava mime nenhum) — so vira nome de arquivo
 * @param uso      e93: empresa (ja validada pelo chamador) e segundos do audio que o
 *                 WhatsApp mandou na mensagem. Com ele, o STT que respondeu 2xx (cobrado)
 *                 vira uma linha de `ai_usage` (`_shared/uso-ia.ts`, service_role); sem
 *                 ele, nada e gravado. OPCIONAL enquanto o `evolution-webhook/do-celular.ts`
 *                 nao passa (entra depois da reestruturacao da caixa de entrada).
 */
export async function transcreverAudio(
  bytes: ArrayBuffer,
  mimeType: string | null,
  uso?: { tenantId: string; segundos: number | null },
): Promise<ResultadoTranscricao> {
  const apiKey = Deno.env.get('XAI_API_KEY');
  if (!apiKey) {
    return {
      texto: null,
      etapa: 'sem_secret',
      detalhe: 'XAI_API_KEY nao esta no ambiente desta function',
    };
  }

  const form = new FormData();
  form.append(
    'file',
    new Blob([bytes], { type: mimeType || 'application/octet-stream' }),
    nomeDoArquivo(mimeType),
  );
  form.append('format', 'true');
  form.append('language', 'pt');

  // AbortController e nao `Promise.race`: race deixa o fetch vivo consumindo o
  // isolate depois de o chamador ter desistido.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(STT_URL, {
      method: 'POST',
      // Sem `Content-Type` a mao: com FormData o proprio fetch monta o
      // `multipart/form-data` com o boundary. Escrever o header aqui quebra o
      // parse do outro lado.
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: controller.signal,
    });

    if (!res.ok) {
      // Corpo truncado: e a unica coisa que diz POR QUE o Grok recusou. Nao ha
      // credencial no corpo de resposta — a chave viaja so no header, que nao
      // e lido aqui.
      const corpo = await res.text().catch(() => '');
      return {
        texto: null,
        etapa: 'http',
        detalhe: `status ${res.status} — ${corpo.slice(0, 300)}`,
      };
    }

    if (uso) {
      registrarUsoIa({ tenantId: uso.tenantId, funcao: 'transcricao', fornecedor: 'xai', modelo: MODELO_STT, segundosAudio: uso.segundos });
    }

    const data = await res.json().catch(() => null);
    const texto = typeof data?.text === 'string' ? data.text.trim() : '';

    if (!texto) {
      return {
        texto: null,
        etapa: 'sem_texto',
        detalhe: `2xx sem campo \`text\` aproveitavel — ${JSON.stringify(data ?? {}).slice(0, 300)}`,
      };
    }

    return { texto, etapa: null, detalhe: null };
  } catch (err) {
    const abortado = err instanceof Error && err.name === 'AbortError';
    return {
      texto: null,
      etapa: abortado ? 'timeout' : 'rede',
      detalhe: abortado
        ? `sem resposta em ${TIMEOUT_MS}ms`
        : (err instanceof Error ? err.message : String(err)),
    };
  } finally {
    clearTimeout(timer);
  }
}
