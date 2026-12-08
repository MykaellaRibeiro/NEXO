// Shared WhatsApp provider abstraction supporting Meta Cloud API and Z-API.
// Each tenant's nina_settings row picks the provider via whatsapp_provider.

import { normalizarTelefoneBR } from "./telefone.ts";
import { TEMPO_LIMITE } from "./tempo-limite.ts";

export type OutgoingMessage = {
  to: string;
  type: 'text' | 'image' | 'audio' | 'document' | 'video' | 'template';
  content?: string;
  media_url?: string;
  filename?: string;
  /** So `type: 'template'` e so na Cloud API (whatsapp-sender/modelo.ts): variaveis do CORPO, em ordem. */
  template?: { nome: string; idioma: string; parametros: string[] };
};

export type SendResult = { messageId: string };

export type ParsedIncomingMessage = {
  // 'evolution' entrou em 08/09/2026, ADITIVO — nenhum campo novo, nenhum campo
  // com significado novo. Quem ramifica neste valor: `gravar-lead.ts` nao, o
  // `message-grouper` nao (resolve por `conversation.tenant_id`, :155-165). Ele
  // viaja para `messages.metadata.provider` e `message_grouping_queue.
  // message_data.provider` como rotulo.
  provider: 'cloud_api' | 'zapi' | 'evolution';
  externalMessageId: string;
  from: string; // phone number
  waId: string;
  contactName: string | null;
  type: 'text' | 'image' | 'audio' | 'video' | 'document' | 'unknown';
  content: string;
  timestamp: number; // unix seconds
  mediaId: string | null;
  mediaUrl: string | null; // direct URL (Z-API supplies)
  mediaMimeType: string | null;
  raw: unknown;
  channelId: string; // phone_number_id (Meta) or instance id (Z-API)
  /** Evolution, so com `incluirFromMe`: mensagem enviada pelo PROPRIO numero (o celular da empresa). */
  fromMe?: boolean;
};

export interface WhatsAppProvider {
  // Uniao alargada para 'evolution' em 08/09/2026. Mudanca ADITIVA: ninguem
  // ramifica neste campo — os dois unicos consumidores usam o valor como texto
  // (`whatsapp-sender:276` num log, `test-whatsapp-message:232` no payload de
  // resposta). `ParsedIncomingMessage.provider` foi alargado depois, em
  // 08/09/2026, quando a recepcao entrou — ver o comentario dele.
  // 'stub' (B1.8): provedor da bancada de QA, so para tenant com is_qa.
  readonly kind: 'cloud_api' | 'zapi' | 'evolution' | 'stub';
  sendMessage(msg: OutgoingMessage): Promise<SendResult>;
  downloadMedia(mediaId: string, directUrl?: string | null): Promise<ArrayBuffer | null>;
}

// ---------- Meta Cloud API ----------

const META_API = 'https://graph.facebook.com/v21.0'; // mesma versao do Nexo antigo (send-whatsapp, whatsappMedia)

export class MetaCloudApiProvider implements WhatsAppProvider {
  readonly kind = 'cloud_api' as const;
  // e105: `messagingAccountId` = nina_settings.whatsapp_messaging_account_id (conta de mensagens que
  // fatura o envio). Nula = corpo igual ao de antes, sem o campo.
  constructor(private accessToken: string, private phoneNumberId: string, private messagingAccountId: string | null = null) {}

  async sendMessage(msg: OutgoingMessage): Promise<SendResult> {
    const payload: any = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: msg.to,
    };

    switch (msg.type) {
      case 'text':
        payload.type = 'text';
        payload.text = { body: msg.content || '' };
        break;
      case 'image':
        payload.type = 'image';
        payload.image = { link: msg.media_url, caption: msg.content || undefined };
        break;
      case 'audio':
        payload.type = 'audio';
        payload.audio = { link: msg.media_url };
        break;
      case 'video':
        payload.type = 'video';
        payload.video = { link: msg.media_url, caption: msg.content || undefined };
        break;
      case 'document':
        payload.type = 'document';
        payload.document = { link: msg.media_url, filename: msg.filename || msg.content || 'document' };
        break;
      case 'template':
        // Modelo aprovado (§8 142 c): so variaveis posicionais do corpo, como texto.
        payload.type = 'template';
        payload.template = {
          name: msg.template!.nome,
          language: { code: msg.template!.idioma },
          components: msg.template!.parametros.length
            ? [{ type: 'body', parameters: msg.template!.parametros.map((text) => ({ type: 'text', text })) }]
            : [],
        };
        break;
    }
    // e105: texto, mídia e modelo saem pela conta de mensagens gravada (a Meta fatura nela).
    if (this.messagingAccountId) payload.messaging_account_id = this.messagingAccountId;

    const res = await fetch(`${META_API}/${this.phoneNumberId}/messages`, {
      // 17/11: sem resposta em envioMs aborta; o item volta para a fila do sender (tempo-limite.ts).
      signal: AbortSignal.timeout(TEMPO_LIMITE.envioMs),
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      // §8 142 (a): o CÓDIGO da Meta vai no erro (`code`; ex. 131047 = fora da janela de
      // 24h). O whatsapp-sender grava o motivo e o código (`falhaDoEnvio`, status-entrega.ts).
      const erro = new Error(data?.error?.message || `Meta API error ${res.status}`) as Error & { code?: string };
      erro.name = 'MetaApiError';
      if (data?.error?.code != null) erro.code = String(data.error.code);
      throw erro;
    }
    return { messageId: data.messages?.[0]?.id };
  }

  async downloadMedia(mediaId: string): Promise<ArrayBuffer | null> {
    // §8 188: cada fetch com o limite de midia; estouro = null, sem lancar.
    return await comLimiteDeMidia('Meta', async (limite) => {
      const info = await fetch(`${META_API}/${mediaId}`, {
        headers: { Authorization: `Bearer ${this.accessToken}` },
        signal: limite(),
      });
      if (!info.ok) return null;
      const { url } = await info.json();
      if (!url) return null;
      const bin = await fetch(url, { headers: { Authorization: `Bearer ${this.accessToken}` }, signal: limite() });
      if (!bin.ok) return null;
      return await bin.arrayBuffer();
    });
  }
}

// §8 188 · download de midia recebida com limite de tempo (`TEMPO_LIMITE.midiaMs`). `limite()` cria um
// sinal NOVO a cada fetch (o da info da Meta e o do binario contam separados). So o estouro do tempo
// vira `null`; qualquer outro erro segue lancando como antes. O log leva so o rotulo e "timeout":
// nada de URL, token nem corpo.
async function comLimiteDeMidia(
  rotulo: string,
  baixar: (limite: () => AbortSignal) => Promise<ArrayBuffer | null>,
): Promise<ArrayBuffer | null> {
  try {
    return await baixar(() => AbortSignal.timeout(TEMPO_LIMITE.midiaMs));
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      console.error(`[${rotulo}] download de midia: timeout`);
      return null;
    }
    throw err;
  }
}

// ---------- Z-API ----------
// Docs: https://developer.z-api.io/message/send-text

// Extensao de uma URL (pelo pathname, sem a query da URL assinada) ou de um nome.
function extensaoDoArquivo(nome?: string | null): string | null {
  if (!nome) return null;
  let caminho = nome;
  try { caminho = new URL(nome).pathname; } catch { /* nao e URL: e nome de arquivo */ }
  return caminho.match(/\.([a-z0-9]{1,8})$/i)?.[1].toLowerCase() ?? null;
}

export class ZApiProvider implements WhatsAppProvider {
  readonly kind = 'zapi' as const;
  constructor(
    private instanceId: string,
    private token: string,
    private clientToken?: string | null,
  ) {}

  private base(): string {
    return `https://api.z-api.io/instances/${this.instanceId}/token/${this.token}`;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.clientToken) h['Client-Token'] = this.clientToken;
    return h;
  }

  async sendMessage(msg: OutgoingMessage): Promise<SendResult> {
    let path = '';
    let body: any = { phone: msg.to };

    switch (msg.type) {
      case 'text':
        path = '/send-text';
        body.message = msg.content || '';
        break;
      case 'image':
        path = '/send-image';
        body.image = msg.media_url;
        if (msg.content) body.caption = msg.content;
        break;
      case 'audio':
        path = '/send-audio';
        body.audio = msg.media_url;
        break;
      case 'video':
        path = '/send-video';
        body.video = msg.media_url;
        if (msg.content) body.caption = msg.content;
        break;
      case 'document':
        // A Z-API escolhe o tipo pela extensao da rota (/send-document/{ext}).
        // Era fixa em `pdf`, e .docx/.xlsx saiam rotulados como PDF. Sem
        // extensao na URL nem no nome, fica o `pdf` de antes.
        path = `/send-document/${extensaoDoArquivo(msg.media_url) ?? extensaoDoArquivo(msg.filename) ?? 'pdf'}`;
        body.document = msg.media_url;
        body.fileName = msg.filename || msg.content || 'document';
        break;
    }

    const res = await fetch(`${this.base()}${path}`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TEMPO_LIMITE.envioMs), // 17/11, tempo-limite.ts
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || data?.message || `Z-API error ${res.status}`);
    }
    return { messageId: data.messageId || data.id || data.zaapId || '' };
  }

  async downloadMedia(_mediaId: string, directUrl?: string | null): Promise<ArrayBuffer | null> {
    // Z-API webhooks include a direct downloadable URL in the payload.
    if (!directUrl) return null;
    // §8 188: limite de midia; estouro = null, sem lancar.
    return await comLimiteDeMidia('Z-API', async (limite) => {
      const res = await fetch(directUrl, { signal: limite() });
      if (!res.ok) return null;
      return await res.arrayBuffer();
    });
  }
}

// ---------- Evolution API (auto-hospedada) ----------
// Docs: https://doc.evolution-api.com — servidor do proprio cliente, entao a
// base URL vem de `nina_settings.evolution_base_url` e nao e constante.

export class EvolutionProvider implements WhatsAppProvider {
  readonly kind = 'evolution' as const;

  private readonly baseUrl: string;
  private readonly instancePath: string;

  constructor(
    baseUrl: string,
    instanceName: string,
    private apiKey: string,
  ) {
    // Barra final removida aqui, e nao na hora de gravar: o `COMMENT` da coluna
    // pede "sem barra no fim", mas quem digita cola URL do navegador. Sem isto a
    // URL sairia com `//message`, que a Evolution responde 404.
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    // PERCENT-ENCODE OBRIGATORIO: o nome da instancia e string livre e pode ter
    // espaco — o servidor da Wolf tem 'Pessoa A' (medido em 08/09/2026).
    // Sem encodar, o espaco quebra a request line do HTTP.
    this.instancePath = encodeURIComponent(instanceName);
  }

  private headers(): Record<string, string> {
    // `apikey`, NAO `Authorization: Bearer` — medido por curl em 08/09/2026.
    return { 'Content-Type': 'application/json', apikey: this.apiKey };
  }

  /**
   * e100 · telefone real de quem so veio por LID: `POST /chat/findMessages` com
   * `key.remoteJid` = LID; o 1o `key.remoteJidAlt` de telefone nos registros
   * (`messages.records[]` — campo conferido numa leitura no servidor da Cliente A em 25/11:
   * 13 dos 16 registros traziam o telefone ali). 5 s de teto. Devolve so os digitos;
   * erro = codigo curto. Nunca loga o LID, o telefone nem a resposta (tem texto do lead).
   */
  async telefoneDoLid(lid: string): Promise<{ telefone: string | null; erro: string | null }> {
    const { registros, erro } = await this.buscarMensagens(lid);
    if (erro) return { telefone: null, erro };
    for (const r of registros) {
      const alt = (r as { key?: { remoteJidAlt?: unknown } })?.key?.remoteJidAlt;
      if (typeof alt === 'string' && /^\d+@s\.whatsapp\.net$/i.test(alt)) return { telefone: alt.split('@')[0], erro: null };
    }
    return { telefone: null, erro: null };
  }

  /**
   * `POST /chat/findMessages` de um chat (`key.remoteJid`), uma pagina (`page`, a partir de
   * 1; sem `pagina` = a primeira, o corpo do e100). Devolve os registros como vieram
   * (`messages.records[]`) e quantas paginas o servidor diz ter. 5 s de teto. Erro = codigo
   * curto. Nunca loga o chat nem a resposta (tem texto do lead). Usada pelo e100 (LID) e
   * pela recuperacao da e87 (`scripts/recuperacao/evolution.ts`).
   */
  async buscarMensagens(remoteJid: string, o: { pagina?: number } = {}): Promise<{ registros: unknown[]; paginas: number; erro: string | null }> {
    try {
      const res = await fetch(`${this.baseUrl}/chat/findMessages/${this.instancePath}`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ where: { key: { remoteJid } }, ...(o.pagina ? { page: o.pagina } : {}) }),
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) return { registros: [], paginas: 0, erro: `http_${res.status}` };
      const j = await res.json().catch(() => null);
      const registros: unknown[] = Array.isArray(j?.messages?.records) ? j.messages.records : [];
      const paginas = Number(j?.messages?.pages) > 0 ? Number(j.messages.pages) : (registros.length > 0 ? 1 : 0);
      return { registros, paginas, erro: null };
    } catch (e) {
      return { registros: [], paginas: 0, erro: e instanceof Error ? e.name : 'erro' };
    }
  }

  async sendMessage(msg: OutgoingMessage): Promise<SendResult> {
    let path = '';
    // `number` em digitos puros, sem `+` e sem sufixo `@s.whatsapp.net` — foi o
    // formato que respondeu 201. `msg.to` chega pronto de
    // `whatsapp-sender:271` (`whatsapp_id || phone_number`) e NAO e reescrito
    // aqui: deduzir endereco de entrega por regra nossa e o erro anotado em
    // :316-321 deste arquivo.
    let body: Record<string, unknown> = { number: msg.to };

    switch (msg.type) {
      case 'text':
        // O UNICO caminho medido de verdade (curl em 08/09/2026 -> 201).
        path = '/message/sendText';
        body.text = msg.content || '';
        break;
      // OS QUATRO ABAIXO SEGUEM O SHAPE DOCUMENTADO DA v2, NAO MEDIDO. Estao
      // aqui porque a `send_queue` carrega `message_type` de midia e cair no
      // `default` deixaria a mensagem sumir sem erro; o primeiro envio de midia
      // por Evolution precisa ser conferido no log.
      case 'image':
        path = '/message/sendMedia';
        body.mediatype = 'image';
        body.media = msg.media_url;
        if (msg.content) body.caption = msg.content;
        break;
      case 'video':
        path = '/message/sendMedia';
        body.mediatype = 'video';
        body.media = msg.media_url;
        if (msg.content) body.caption = msg.content;
        break;
      case 'document':
        path = '/message/sendMedia';
        body.mediatype = 'document';
        body.media = msg.media_url;
        body.fileName = msg.filename || msg.content || 'document';
        break;
      case 'audio':
        path = '/message/sendWhatsAppAudio';
        body.audio = msg.media_url;
        break;
    }

    const res = await fetch(`${this.baseUrl}${path}/${this.instancePath}`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TEMPO_LIMITE.envioMs), // 17/11, tempo-limite.ts
    });
    const data = await res.json().catch(() => ({} as any));

    if (!res.ok) {
      // NADA DE HEADER NEM DE REQUEST NA MENSAGEM DE ERRO. A apikey vive so no
      // header montado acima; jogar `this.headers()` ou o objeto da request num
      // `Error` faria a credencial parar no log do Sender e no
      // `send_queue.error_message`, que a tela le. So o status e o texto que o
      // servidor devolveu.
      const motivo = typeof data?.response?.message === 'string'
        ? data.response.message
        : Array.isArray(data?.response?.message)
          ? data.response.message.join('; ')
          : (typeof data?.message === 'string' ? data.message : null);
      throw new Error(motivo || data?.error || `Evolution API error ${res.status}`);
    }

    // `key.id` e o que o servidor devolveu no 201 medido; os outros dois sao
    // fallback defensivo. String vazia e normalizada para `null` pelo chamador
    // (`whatsapp-sender:286-288`), porque o indice unico de
    // `whatsapp_message_id` nao aceita ''.
    return { messageId: data?.key?.id || data?.messageId || data?.id || '' };
  }

  async downloadMedia(mediaId: string, directUrl?: string | null): Promise<ArrayBuffer | null> {
    // URL DIRETA PRIMEIRO, mesmo contrato do Z-API (:177-183): se o chamador ja
    // tem URL baixavel, baixa. Sobrou por compatibilidade — a Evolution nao
    // manda URL baixavel para midia recebida.
    if (directUrl) {
      // §8 188: limite de midia; estouro = null, sem lancar.
      return await comLimiteDeMidia('Evolution', async (limite) => {
        const res = await fetch(directUrl, { signal: limite() });
        if (!res.ok) {
          console.error('[Evolution] download por URL direta falhou —', 'status:', res.status);
          return null;
        }
        return await res.arrayBuffer();
      });
    }

    // ENDPOINT PROPRIO DE MIDIA. Este metodo ficou vazio de proposito ate agora,
    // com o comentario dizendo "quando a recepcao entrar, este metodo e o lugar".
    // A recepcao entrou (`evolution-webhook`), e a premissa em que o vazio se
    // apoiava — `base64: true` no webhook, ver o cabecalho do parser :577-583 —
    // caiu na medicao: NENHUM dos 7 audios recebidos trouxe `base64`. O que vem
    // em `message.audioMessage` e o blob CIFRADO do WhatsApp (`url` de
    // mmg.whatsapp.net + `mediaKey` + `fileEncSha256`), que so a Evolution sabe
    // decifrar. Dai este endpoint ser a unica fonte de bytes que existe.
    //
    // `mediaId` aqui e o `key.id` da mensagem, nao um id de midia: o servidor
    // procura a mensagem no armazenamento dele e devolve o binario decifrado.
    if (!mediaId) return null;

    // Corpo conforme a doc v2 (`/chat/getBase64FromMediaMessage`), o SDK nao
    // oficial e a colecao de Postman — a rota e registrada com `schema: null`,
    // ou seja o servidor NAO valida corpo, e por isso mandar o shape certo e
    // responsabilidade nossa. `convertToMp4: false` explicito: audio nao se
    // converte, e o default do campo nao esta documentado.
    const body = { message: { key: { id: mediaId } }, convertToMp4: false };

    // 10s: o servidor Evolution e do proprio cliente e pode estar fora do ar ou
    // atras de rede lenta. Sem teto, um servidor pendurado segura o isolate do
    // chamador (o `message-grouper`) sem limite — e ele ainda precisa sobreviver
    // aos 30s da auto-reinvocacao. Audio de WhatsApp e curto (o medido tem 27KB),
    // entao o que passa de 10s ja e sintoma.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);

    try {
      const res = await fetch(
        `${this.baseUrl}/chat/getBase64FromMediaMessage/${this.instancePath}`,
        {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify(body),
          signal: controller.signal,
        },
      );

      if (!res.ok) {
        // H07 (§8 item 87): SO STATUS E TAMANHO DO CORPO. O corpo saia no log
        // (500 caracteres) para separar os dois 400 conhecidos (`Message not
        // found`, issues #1314/#1250, e o `ephemeralMessage` de audio do iPhone,
        // #2550), mas a resposta da Evolution pode ecoar a mensagem do lead.
        // Quem precisar distinguir os dois reproduz pelo `key.id`.
        //
        // NADA DE HEADER AQUI. A apikey vive so em `this.headers()`; o mesmo
        // cuidado do `sendMessage` (:267-271) vale igual neste log.
        const corpo = await res.text().catch(() => '');
        console.error(
          '[Evolution] getBase64FromMediaMessage recusou —',
          'status:', res.status,
          'key.id:', mediaId,
          'tamanho:', corpo.length,
        );
        return null;
      }

      const texto = await res.text().catch(() => '');
      let data: any = null;
      try { data = JSON.parse(texto); } catch { data = null; }
      const base64 = typeof data?.base64 === 'string' ? data.base64 : '';

      if (!base64) {
        // 2xx sem binario e caso proprio: o servidor respondeu, achou a mensagem
        // e ainda assim nao ha bytes. H07: so status e tamanho (o corpo pode
        // trazer a legenda da midia).
        console.error(
          '[Evolution] getBase64FromMediaMessage devolveu 2xx sem base64 —',
          'status:', res.status,
          'key.id:', mediaId,
          'tamanho:', texto.length,
        );
        return null;
      }

      const binario = atob(base64);
      const bytes = new Uint8Array(binario.length);
      for (let i = 0; i < binario.length; i++) {
        bytes[i] = binario.charCodeAt(i);
      }
      return bytes.buffer;
    } catch (err) {
      const abortado = err instanceof Error && err.name === 'AbortError';
      console.error(
        '[Evolution] getBase64FromMediaMessage falhou —',
        'motivo:', abortado ? 'timeout de 10000ms' : (err instanceof Error ? err.message : String(err)),
        'key.id:', mediaId,
      );
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

// ---------- Stub (bancada de QA, B1.8) ----------
// Nao faz rede: devolve 'stub-<uuid>' e loga. So existe para o tenant de QA —
// quem garante e o factory abaixo, que recusa 'stub' sem `tenant.is_qa`.

export class StubProvider implements WhatsAppProvider {
  readonly kind = 'stub' as const;

  sendMessage(msg: OutgoingMessage): Promise<SendResult> {
    const messageId = `stub-${crypto.randomUUID()}`;
    // Sem conteudo nem destino no log (H07, §8 item 84): so id, tipo e tamanho.
    console.log('[Stub] envio simulado —', 'id:', messageId, 'type:', msg.type, 'len:', (msg.content ?? '').length);
    return Promise.resolve({ messageId });
  }

  downloadMedia(): Promise<ArrayBuffer | null> {
    return Promise.resolve(null);
  }
}

// ---------- Factory ----------

/**
 * As colunas de `nina_settings` que `providerFromSettings` le, e nenhuma outra
 * (PLANO §8 item 86): quem monta o provider com service_role pede so isto, nunca
 * `select('*')`. O embed `tenant:tenants(is_qa)` e a tranca do stub abaixo.
 */
export const COLUNAS_DO_PROVEDOR =
  'whatsapp_provider, whatsapp_access_token, whatsapp_phone_number_id, whatsapp_messaging_account_id, zapi_instance_id, zapi_token, zapi_client_token, evolution_base_url, evolution_instance_name, evolution_api_key, tenant:tenants(is_qa)';

export function providerFromSettings(settings: any): WhatsAppProvider {
  const kind = settings?.whatsapp_provider || 'cloud_api';
  if (kind === 'stub') {
    // FALHA FECHADA. `tenant` e o embed `tenant:tenants(is_qa)` que o chamador
    // pede na mesma leitura de nina_settings (`COLUNAS_DO_PROVEDOR`: sender e
    // grouper; test-whatsapp-message:74). Sem o embed, lanca — o stub nunca
    // responde por um tenant que nao seja de QA.
    if (settings?.tenant?.is_qa !== true) {
      throw new Error('stub provider recusado: tenant sem is_qa');
    }
    return new StubProvider();
  }
  if (kind === 'zapi') {
    if (!settings.zapi_instance_id || !settings.zapi_token) {
      throw new Error('Z-API not configured: missing instance_id or token');
    }
    return new ZApiProvider(
      settings.zapi_instance_id,
      settings.zapi_token,
      settings.zapi_client_token,
    );
  }
  if (kind === 'evolution') {
    // Os tres sao obrigatorios porque os tres entram na mesma chamada: base URL
    // e host, nome da instancia e path, key e header. A constraint
    // `nina_settings_evolution_campos_required` (20260908140000) ja impede a
    // linha incompleta no banco; esta guarda existe para o caso de a leitura
    // chegar aqui sem as colunas — foi exatamente o que acontecia antes de
    // `whatsapp-sender:153` passar a pedi-las.
    if (
      !settings.evolution_base_url ||
      !settings.evolution_instance_name ||
      !settings.evolution_api_key
    ) {
      // Nomes das colunas que faltam, NUNCA valores: a terceira e credencial.
      const faltando = [
        !settings.evolution_base_url ? 'evolution_base_url' : null,
        !settings.evolution_instance_name ? 'evolution_instance_name' : null,
        !settings.evolution_api_key ? 'evolution_api_key' : null,
      ].filter(Boolean).join(', ');
      throw new Error(`Evolution not configured: missing ${faltando}`);
    }
    return new EvolutionProvider(
      settings.evolution_base_url,
      settings.evolution_instance_name,
      settings.evolution_api_key,
    );
  }
  if (!settings?.whatsapp_access_token || !settings?.whatsapp_phone_number_id) {
    throw new Error('WhatsApp Cloud API not configured');
  }
  return new MetaCloudApiProvider(
    settings.whatsapp_access_token,
    settings.whatsapp_phone_number_id,
    String(settings.whatsapp_messaging_account_id ?? '').trim() || null,
  );
}

// ---------- Webhook parsers ----------

/**
 * IDENTIFICADOR QUE NAO E TELEFONE — a guarda do LID.
 * ============================================================================
 * O QUE ACONTECEU (medido, nao suposto)
 * Em `zapi_webhook_log`, 03/09/2026: as 21:00:23 o Z-API mandou o evento com
 * `phone: "5500000000000"` e `chatLid: "000000000000000@lid"`, e o contato certo
 * nasceu. As 21:00:36 mandou a EDICAO da mesma mensagem (`isEdit: true`) com
 * `phone: "000000000000000@lid"` — o LID no lugar do telefone, e o numero real
 * em NENHUM campo do payload (`participantPhone` e `participantLid` nulos).
 * Resultado: segundo contato "Miguel", com conversa e deal proprios, 13
 * segundos depois do primeiro.
 *
 * A dedupe por `whatsapp_message_id` PEGOU esse evento (`zapi-webhook:491-495`),
 * mas ela roda no insert da mensagem (`:476`) — depois de contato (`:338`) e
 * conversa. Por isso o contato tem 1 conversa e ZERO mensagens: a mensagem foi
 * recusada, o contato nao. Esta guarda e a que roda antes.
 *
 * ---------------------------------------------------------------------------
 * POR QUE O SUFIXO, E NAO `normalizarTelefoneBR`
 * ---------------------------------------------------------------------------
 * `000000000000000` tem 15 digitos, que e o MAXIMO de um E.164 valido. Depois de
 * jogar o sufixo fora, um LID e indistinguivel de um numero internacional longo
 * — e e exatamente isso que `parseEvolutionWebhook` fazia ao aplicar
 * `replace(/@.*$/, '')` antes de qualquer conferencia. Por isso o teste e no
 * valor CRU, com o sufixo ainda nele.
 *
 * >>> RECUSAR TUDO QUE `normalizarTelefoneBR` DEVOLVE `null` SERIA ERRADO. <<<
 * Aquela funcao e deliberadamente so-Brasil (`telefone.ts:41-49`): qualquer
 * outro codigo de pais volta `null`, e o `?? phone` dos parsers existe para o
 * numero estrangeiro seguir cru em vez de desaparecer. Uma guarda ancorada nela
 * derrubaria todo remetente de fora do Brasil junto com o LID — trocaria uma
 * duplicata por lead perdido, calado. Entao o corte e "nao tem forma de
 * telefone", e nao "nao e brasileiro".
 *
 * Devolve o MOTIVO nomeado (para o log dizer qual) ou `null` quando o
 * identificador pode seguir.
 */
export function motivoIdentificadorInvalido(bruto: unknown): string | null {
  const valor = String(bruto ?? '').trim();
  if (!valor) return 'identificador_vazio';

  // O sinal confiavel. `000000000000000:12@lid` (LID com sufixo de dispositivo)
  // cai aqui tambem — o que importa e o fim da string.
  if (/@lid$/i.test(valor)) return 'lid';

  const digitos = valor.replace(/\D/g, '');
  if (!digitos) return 'sem_digitos';

  // 8 a 15 e a faixa do E.164 (o minimo cobre fixo brasileiro sem DDD, que o
  // normalizador ja recusa por outro caminho). NAO separa LID de telefone: um
  // LID de 15 digitos passa por aqui e e o teste do sufixo, acima, que o pega.
  if (digitos.length < 8 || digitos.length > 15) return 'tamanho_implausivel';

  return null;
}

export function parseMetaWebhook(body: any): {
  channelId: string | null;
  statuses: any[];
  messages: ParsedIncomingMessage[];
} {
  const entry = body?.entry?.[0];
  const change = entry?.changes?.[0];
  const value = change?.value;
  const channelId = value?.metadata?.phone_number_id || null;
  const statuses = value?.statuses || [];
  const messages: ParsedIncomingMessage[] = [];
  const contacts = value?.contacts || [];
  for (const m of value?.messages || []) {
    const contactInfo = contacts.find((c: any) => c.wa_id === m.from);
    let content = '';
    let type: ParsedIncomingMessage['type'] = 'unknown';
    let mediaId: string | null = null;
    switch (m.type) {
      case 'text': type = 'text'; content = m.text?.body || ''; break;
      case 'image': type = 'image'; content = m.image?.caption || '[imagem recebida]'; mediaId = m.image?.id || null; break;
      case 'audio': type = 'audio'; content = '[áudio - processando transcrição...]'; mediaId = m.audio?.id || null; break;
      case 'video': type = 'video'; content = m.video?.caption || '[vídeo recebido]'; mediaId = m.video?.id || null; break;
      case 'document': type = 'document'; content = m.document?.filename || '[documento recebido]'; mediaId = m.document?.id || null; break;
      default: content = `[${m.type}]`;
    }
    messages.push({
      provider: 'cloud_api',
      externalMessageId: m.id,
      // Mesma divisao do ramo da Z-API, logo abaixo: `from` normalizado vira
      // `contacts.phone_number`, `waId` cru vira `contacts.whatsapp_id`. Vale
      // ainda mais aqui — a Cloud API e conhecida por reportar numero brasileiro
      // SEM o nono digito no `wa_id`.
      from: normalizarTelefoneBR(m.from) ?? m.from,
      waId: contactInfo?.wa_id || m.from,
      contactName: contactInfo?.profile?.name || null,
      type,
      content,
      timestamp: parseInt(m.timestamp),
      mediaId,
      mediaUrl: null,
      mediaMimeType: null,
      raw: m,
      channelId: channelId || '',
    });
  }
  return { channelId, statuses, messages };
}

export function parseZApiWebhook(body: any, telefoneDoLid: string | null = null): {
  channelId: string | null;
  statuses: any[];
  messages: ParsedIncomingMessage[];
} {
  // Z-API sends one message per webhook invocation.
  // Ignore messages sent by the connected number itself.
  if (!body || body.fromMe === true) {
    return { channelId: body?.instanceId || null, statuses: [], messages: [] };
  }

  // Status callbacks come with `status` field.
  if (body.status && !body.text && !body.image && !body.audio && !body.video && !body.document) {
    // D05: o `MessageStatusCallback` documentado da Z-API traz `ids` (lista, nao
    // medido aqui); `messageId`/`id` ficam para o formato que ja era lido.
    const status = body.status?.toLowerCase?.();
    const ids: unknown[] = Array.isArray(body.ids) && body.ids.length ? body.ids : [body.messageId || body.id];
    return {
      channelId: body.instanceId || null,
      statuses: ids.map((id) => ({ id, status })),
      messages: [],
    };
  }

  // `telefoneDoLid` (B6.4): o chamador resolveu o LID pelo contato do tenant
  // (`contacts.whatsapp_lid`) — o payload com `phone: "...@lid"` nao traz o
  // telefone em campo nenhum, e o parser nao ve banco. So substitui um `@lid`.
  const bruto: string = (body.phone || body.from || '').toString();
  const phone: string = telefoneDoLid && /@lid$/i.test(bruto) ? telefoneDoLid : bruto;
  if (!phone) {
    return { channelId: body.instanceId || null, statuses: [], messages: [] };
  }

  // GUARDA DO LID. Zero mensagens, e `zapi-webhook` classifica o motivo com o
  // corpo cru (`:253-264`) — o mesmo desenho de `fromMe` e `no_phone`, para o
  // evento nao virar um "processed" mudo no log.
  if (motivoIdentificadorInvalido(phone)) {
    return { channelId: body.instanceId || null, statuses: [], messages: [] };
  }

  let type: ParsedIncomingMessage['type'] = 'unknown';
  let content = '';
  let mediaUrl: string | null = null;
  let mediaMime: string | null = null;

  if (body.text?.message) {
    type = 'text';
    content = body.text.message;
  } else if (body.image) {
    type = 'image';
    content = body.image.caption || '[imagem recebida]';
    mediaUrl = body.image.imageUrl || null;
    mediaMime = body.image.mimeType || null;
  } else if (body.audio) {
    type = 'audio';
    content = '[áudio - processando transcrição...]';
    mediaUrl = body.audio.audioUrl || null;
    mediaMime = body.audio.mimeType || null;
  } else if (body.video) {
    type = 'video';
    content = body.video.caption || '[vídeo recebido]';
    mediaUrl = body.video.videoUrl || null;
    mediaMime = body.video.mimeType || null;
  } else if (body.document) {
    type = 'document';
    content = body.document.fileName || '[documento recebido]';
    mediaUrl = body.document.documentUrl || null;
    mediaMime = body.document.mimeType || null;
  } else {
    content = '[mensagem]';
  }

  const timestamp = body.momment
    ? Math.floor(Number(body.momment) / 1000)
    : Math.floor(Date.now() / 1000);

  return {
    channelId: body.instanceId || null,
    statuses: [],
    messages: [{
      provider: 'zapi',
      externalMessageId: body.messageId || body.id || crypto.randomUUID(),
      // `from` NORMALIZADO, `waId` CRU — e a divisao inteira do conserto do nono
      // digito. `from` vira `contacts.phone_number`, que e metade da identidade
      // do contato e precisa de UMA forma so; `waId` vira `contacts.whatsapp_id`,
      // que e endereco do provedor e e por onde o envio sai
      // (whatsapp-sender:271). Deduzir um endereco de entrega a partir de regra
      // nossa seria trocar o que funciona pelo que achamos que funciona.
      //
      // `?? phone` porque nem todo `from` e telefone brasileiro: payload de
      // grupo traz o id do grupo aqui (a GUARDA 1 do zapi-webhook e que corta
      // esse caso). Sem telefone reconhecivel, segue o valor cru — o
      // comportamento de antes deste conserto.
      from: normalizarTelefoneBR(phone) ?? phone,
      waId: phone,
      contactName: body.senderName || body.chatName || null,
      type,
      content,
      timestamp,
      mediaId: null,
      mediaUrl,
      mediaMimeType: mediaMime,
      raw: body,
      channelId: body.instanceId || '',
    }],
  };
}

/**
 * MESSAGES_UPSERT da Evolution API v2.
 *
 * SHAPE MEDIDO NA FONTE (`webhook.controller.ts` e
 * `whatsapp.baileys.service.ts`, 08/09/2026), nao inferido:
 *   topo -> { event, instance, data, destination, date_time, sender,
 *             server_url, apikey }
 *   data -> { key: { remoteJid, fromMe, id, participant }, pushName,
 *             message: { conversation | extendedTextMessage.text | base64 },
 *             messageType, messageTimestamp, instanceId, source }
 *
 * `channelId` = `body.instance`, QUE E O NOME DA INSTANCIA, e nao um id. E o que
 * casa com `nina_settings.evolution_instance_name`. O `data.instanceId` existe e
 * NAO serve: e o UUID interno da Evolution, que nao esta em nenhuma coluna nossa.
 * Diferenca de natureza em relacao aos outros dois parsers, onde `channelId` e
 * `phone_number_id` (Meta) ou id de instancia (Z-API) — o campo continua sendo
 * "por onde este evento entrou", so muda o que o valor e.
 *
 * MIDIA: `mediaUrl` e `mediaId` saem NULOS aqui, e continuam nulos — nao ha URL
 * baixavel na midia recebida, e o que a Evolution chama de id de midia nao
 * existe no payload. O que existe e `data.key.id`, que ja viaja dentro de `raw`.
 * Nao inventei campo novo no `ParsedIncomingMessage`.
 *
 * A PREMISSA DE `base64: true` CAIU, medido em 09/09/2026. A versao anterior
 * deste comentario dizia que com `base64: true` na config do webhook o binario
 * chegava em `data.message.base64`. Nas 7 mensagens de audio recebidas (uma de
 * 08/09, seis de 09/09) esse campo NUNCA veio: `data.message` traz
 * `audioMessage` e `messageContextInfo`, e o `audioMessage` carrega o blob
 * CIFRADO do WhatsApp — `url` de mmg.whatsapp.net, `mediaKey`, `fileEncSha256`,
 * `directPath`. Aquela URL nao e baixavel sem decifrar.
 * `evolution-setup-webhook:162` manda `base64: true` no `/webhook/set` e a
 * confirmacao le o campo com OUTRO nome, `webhookBase64` (:213) — nao apuramos
 * qual dos dois lados esta errado, e nao e por ali que se conserta.
 *
 * DE ONDE VEM O BINARIO ENTAO: de `EvolutionProvider.downloadMedia`
 * (:287-393), que chama `/chat/getBase64FromMediaMessage` com o `key.id`. Quem
 * faz isso e o `message-grouper` (`buscarBytesDeAudio`), na hora de transcrever
 * — nao este parser, que continua so lendo o que o webhook mandou.
 */
export function parseEvolutionWebhook(body: any, opcoes: { incluirFromMe?: boolean } = {}): {
  channelId: string | null;
  statuses: any[];
  messages: ParsedIncomingMessage[];
  // So quando o remetente valeu e o tipo nao: chaves de `data.message`.
  chavesNaoSuportadas?: string[];
} {
  // `instance` e a unica chave de tenant deste payload. Sem ela nao ha o que
  // resolver, e quem chama recusa.
  const channelId: string | null = body?.instance ?? null;

  const data = body?.data;

  // ECO DO PROPRIO NUMERO. Mesmo corte do Z-API (:256): mensagem que o proprio
  // numero enviou volta como evento, e processa-la criaria conversa do cliente
  // com ele mesmo e acionaria a IA para responder a propria fala.
  // `incluirFromMe` (evolution-webhook, 11/11): devolve a mensagem marcada `fromMe`,
  // para o webhook grava-la como HUMANA enviada (sem fila nem IA). O `remoteJid` de
  // um fromMe e o do LEAD (a conversa), e o `pushName` e o da empresa — por isso
  // `contactName` vai nulo nele. Sem a opcao, o corte de sempre.
  const ehFromMe = data?.key?.fromMe === true;
  if (!data || (ehFromMe && !opcoes.incluirFromMe)) {
    return { channelId, statuses: [], messages: [] };
  }

  const remoteJid: string = (data?.key?.remoteJid ?? '').toString();
  if (!remoteJid) {
    return { channelId, statuses: [], messages: [] };
  }

  // GRUPO: no WhatsApp o sufixo do JID e `@g.us`. Quem chama corta antes de
  // chegar aqui (GUARDA 1), e este parser tambem devolve zero — as duas pontas,
  // porque um parser que devolve mensagem de grupo e uma armadilha para o
  // proximo chamador.
  if (remoteJid.endsWith('@g.us')) {
    return { channelId, statuses: [], messages: [] };
  }

  // LID COM TELEFONE AO LADO (B6.4). Remetente enderecado por LID pode trazer o
  // telefone em `key.remoteJidAlt`: medido em 453 mensagens com
  // `addressingMode = 'lid'` (27/09), todas com `remoteJidAlt` em
  // `@s.whatsapp.net`. So vale se o alt TEM forma de telefone — um alt que
  // tambem seja `@lid`, ou vazio, nao resolve e cai na guarda abaixo.
  const remoteJidAlt: string = (data?.key?.remoteJidAlt ?? '').toString();
  const jidRemetente = /@lid$/i.test(remoteJid) && /@s\.whatsapp\.net$/i.test(remoteJidAlt)
    ? remoteJidAlt
    : remoteJid;

  // GUARDA DO LID — ANTES DO STRIP, E ISSO E A ORDEM INTEIRA.
  // O `replace` da linha seguinte apaga o sufixo, e com ele a unica marca que
  // separa `000000000000000@lid` de um E.164 de 15 digitos. Conferir depois do
  // strip nao seria conferir: seria olhar o LID ja disfarcado de telefone.
  if (motivoIdentificadorInvalido(jidRemetente)) {
    return { channelId, statuses: [], messages: [] };
  }

  // `@s.whatsapp.net` fora. O que sobra e o telefone em digitos.
  const phone = jidRemetente.replace(/@.*$/, '');
  if (!phone) {
    return { channelId, statuses: [], messages: [] };
  }

  // INVOLUCROS (H01.1). Mensagem temporaria, visualizacao unica, documento com
  // legenda e eco de outro aparelho chegam com o conteudo real em `X.message`, e
  // o "oi" de texto comum caia em 'unknown' — que nao existe no enum
  // `message_type`, entao o INSERT falhava com 22P02 e a mensagem se perdia.
  // Desembrulha ate 3 niveis (temporaria pode embrulhar visualizacao unica) e
  // a escolha de tipo abaixo roda no miolo. `editedMessage` NAO entra: edicao
  // gravada como mensagem nova duplicaria o texto original.
  const INVOLUCROS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'documentWithCaptionMessage', 'deviceSentMessage'];
  let msg = data?.message ?? {};
  for (let nivel = 0; nivel < 3; nivel++) {
    const miolo = INVOLUCROS.map((k) => msg?.[k]?.message).find(Boolean);
    if (!miolo) break;
    msg = miolo;
  }
  let type: ParsedIncomingMessage['type'] = 'unknown';
  let content = '';

  // Os placeholders sao IDENTICOS aos dos outros dois parsers de proposito: eles
  // aparecem na tela do atendimento e viram entrada do prompt da IA. Texto
  // diferente para o mesmo evento faria a Nina se comportar diferente por
  // provider, que e o defeito de "dois escritores divergentes" com outra roupa.
  if (typeof msg.conversation === 'string' && msg.conversation.length > 0) {
    type = 'text';
    content = msg.conversation;
  } else if (typeof msg.extendedTextMessage?.text === 'string') {
    type = 'text';
    content = msg.extendedTextMessage.text;
  } else if (msg.imageMessage) {
    type = 'image';
    content = msg.imageMessage.caption || '[imagem recebida]';
  } else if (msg.audioMessage) {
    type = 'audio';
    content = '[áudio - processando transcrição...]';
  } else if (msg.videoMessage) {
    type = 'video';
    content = msg.videoMessage.caption || '[vídeo recebido]';
  } else if (msg.documentMessage) {
    type = 'document';
    content = msg.documentMessage.fileName || '[documento recebido]';
  } else {
    // SEM TIPO GRAVAVEL: reacao, figurinha, protocolMessage (edicao/exclusao),
    // editedMessage, messageContextInfo sozinho. Zero mensagens — nada de
    // contato, conversa, fila nem IA — e so as CHAVES do objeto `message` para o
    // log de quem chama: nunca conteudo nem telefone.
    return { channelId, statuses: [], messages: [], chavesNaoSuportadas: Object.keys(data?.message ?? {}) };
  }

  // `messageTimestamp` vem em SEGUNDOS (o Z-API manda `momment` em ms, dai a
  // divisao no parser dele; aqui nao ha divisao). Fallback para agora quando o
  // campo nao vem.
  const timestamp = Number(data?.messageTimestamp) > 0
    ? Math.floor(Number(data.messageTimestamp))
    : Math.floor(Date.now() / 1000);

  return {
    channelId,
    // MESSAGES_UPSERT nao traz confirmacao de entrega — isso e MESSAGES_UPDATE,
    // evento que nao assinamos neste corte. Lista vazia, sempre.
    statuses: [],
    messages: [{
      provider: 'evolution',
      externalMessageId: data?.key?.id || crypto.randomUUID(),
      // `from` NORMALIZADO, `waId` CRU — a mesma divisao explicada em :316-321.
      // `?? phone` porque numero nao-brasileiro reconhecivel segue cru em vez de
      // virar `null` e desaparecer.
      from: normalizarTelefoneBR(phone) ?? phone,
      waId: phone,
      contactName: ehFromMe ? null : (data?.pushName || null),
      ...(ehFromMe ? { fromMe: true } : {}),
      type,
      content,
      timestamp,
      // Os dois nulos sao a decisao de midia explicada no cabecalho: com base64
      // ligado nao existe URL, e o binario esta em `raw.message.base64`.
      mediaId: null,
      mediaUrl: null,
      mediaMimeType: msg.imageMessage?.mimetype
        || msg.audioMessage?.mimetype
        || msg.videoMessage?.mimetype
        || msg.documentMessage?.mimetype
        || null,
      // `data`, e NAO `body`: o `apikey` do tenant viaja no TOPO do payload, e
      // `raw` e persistido em `messages.metadata.raw` e em
      // `message_grouping_queue.message_data`. Passar `body` aqui gravaria a
      // credencial em duas tabelas.
      raw: data,
      channelId: channelId || '',
    }],
  };
}
