import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { parseZApiWebhook, motivoIdentificadorInvalido } from "../_shared/whatsapp-provider.ts";
import { resolveGroupingDelayMs, isGroupPastCap, groupingFlushIso } from "../_shared/grouping.ts";
import { normalizarTelefoneBR } from "../_shared/telefone.ts";
import { descartarEmpresaArquivada, marcarEvento, registrarEvento, resumoEvento } from "../_shared/webhook-events.ts";
import { codigoDe, ctxEntrada, logDeEntrada, nomeDoErro } from "../_shared/log-entrada.ts";
import { origemDoContatoNovo } from "../_shared/codigo-rastreio.ts";
import { entregaDaZapi, gravarEntrega } from "../_shared/status-entrega.ts";
import { guardarMidiaRecebida } from "../_shared/midia-recebida.ts";
import { TEMPO_LIMITE } from "../_shared/tempo-limite.ts";
import { conversaAtivaOuNova } from "../_shared/conversa-ativa.ts";

declare const EdgeRuntime: { waitUntil(promise: Promise<any>): void };

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// A constante `GROUPING_DELAY_MS = 10000` saiu daqui: a janela agora e config do
// tenant (`nina_settings.grouping_delay_seconds`, default 25s), lida junto com o
// resto das settings deste canal. O fallback e o teto vivem em
// `_shared/grouping.ts`, que e a fonte unica — antes o mesmo numero estava aqui,
// no `whatsapp-webhook` e, divergente em 20s, no DEFAULT da coluna.

// ============================================================================
// B6.4 — REMETENTE SO POR LID
// ============================================================================
// A Z-API as vezes manda `phone: "<digitos>@lid"` sem telefone em campo nenhum
// (`participantPhone` vazio — zapi_webhook_log, 03/09). O par LID -> telefone e
// APRENDIDO nos eventos que trazem `phone` normal e `chatLid` juntos, e fica em
// `contacts.whatsapp_lid` (20260927160000). Evento so com LID procura o contato
// DESTE tenant com aquele LID; nao achou, descarta como antes.

/** `000000000000000@lid` e `000000000000000:12@lid` (dispositivo) -> a mesma chave; o resto -> null. */
export function lidCanonico(v: unknown): string | null {
  const m = /^(\d+)(?::\d+)?@lid$/i.exec(String(v ?? '').trim());
  return m ? `${m[1]}@lid` : null;
}

/** Telefone do contato deste tenant que tem o LID. O mesmo LID em outro tenant e outro contato. */
export async function telefoneDoLid(supabase: any, tenantId: string, lid: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('contacts')
    .select('phone_number')
    .eq('tenant_id', tenantId)
    .eq('whatsapp_lid', lid)
    // D21: contato apagado nao conta (o numero volta a criar contato novo).
    .is('deleted_at', null)
    .maybeSingle();
  if (error) {
    console.error(JSON.stringify({ evento: 'zapi_lid_erro_busca', tenant_id: tenantId, code: error.code ?? null }));
    return null;
  }
  return data?.phone_number ?? null;
}

/** Grava o LID no contato so se o campo estiver vazio; LID ja de outro contato do tenant (unique) fica como esta. */
export async function aprenderLid(
  supabase: any,
  contato: { id: string; tenant_id: string; whatsapp_lid?: string | null },
  lid: string | null,
): Promise<void> {
  if (!lid || contato.whatsapp_lid) return;
  const { error } = await supabase
    .from('contacts')
    .update({ whatsapp_lid: lid })
    .eq('id', contato.id)
    .eq('tenant_id', contato.tenant_id)
    .is('whatsapp_lid', null);
  if (error) {
    console.warn(JSON.stringify({ evento: 'zapi_lid_nao_aprendido', tenant_id: contato.tenant_id, contact_id: contato.id, code: error.code ?? null }));
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  // D03: a `zapi_webhook_log` (payload cru) deixou de ser gravada; o rastro por
  // mensagem é o `webhook_events`. O desfecho da invocação vai só para o log da
  // function, com sequências longas de dígitos (telefone) reduzidas aos 4 últimos.
  // `async` mantido: os chamadores usam `await updateLog(...)`.
  // H07: toda linha sai pelo `log` (só evento, provider, tenant, id da mensagem,
  // tipo, tamanho e motivo). O `detail` é montado só com contagem, id e código.
  const ctx = ctxEntrada('zapi');
  const log = logDeEntrada('[ZAPI-Webhook]', ctx);
  const updateLog = async (outcome: string, detail: string | null) => {
    const seguro = detail ? detail.replace(/\d{8,}/g, (d) => `****${d.slice(-4)}`) : null;
    log('log', 'desfecho', seguro ? `${outcome} ${seguro}` : outcome);
  };

  try {
    if (req.method !== 'POST') {
      return new Response('Method not allowed', { status: 405, headers: corsHeaders });
    }

    const bruto = await req.text().catch(() => '');
    let body: any = {};
    try { body = JSON.parse(bruto); } catch { body = {}; }
    ctx.evento = typeof body?.type === 'string' ? body.type : null;
    ctx.message_id = body?.messageId ?? body?.id ?? null;
    ctx.tamanho = bruto.length;
    log('log', 'recebido');


    // ========================================================================
    // GUARDA 1 — GRUPO. Permanente, e decisao de PRODUTO.
    // ========================================================================
    // Nenhum cliente quer a Nina respondendo em grupo de familia ou de
    // fornecedor. Nao e configuravel de proposito: nao ha caso em que a IA
    // atendendo grupo seja o comportamento desejado.
    // Fica AQUI, antes do parse e antes de resolver o tenant, porque nao precisa
    // de settings para decidir — `isGroup` vem no proprio payload. Quanto mais
    // cedo, menos trabalho e menos chance de escrita.
    // 200 e nao 4xx, pelo mesmo motivo do `no_tenant` abaixo: para a Z-API isto
    // nao e erro dela, e status de falha faz a instancia REENTREGAR o evento para
    // sempre. Quem registra a decisao e o log (H07: sem o nome do grupo).
    if (body?.isGroup === true) {
      await updateLog('group_ignored', null);
      return new Response(JSON.stringify({ status: 'group_ignored' }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    let parsed = parseZApiWebhook(body);

    let ownerId: string | null = null;
    let ownerTenantId: string | null = null;
    let ownerClientToken: string | null = null;
    let ownerZapiToken: string | null = null;
    let ownerTestPhones: unknown = null;
    // Janela de agrupamento deste tenant. Inicia no fallback e nao no valor da
    // coluna porque a instancia pode nao resolver para tenant nenhum — nesse caso
    // a requisicao para antes de chegar na fila, e o valor nem e usado.
    let ownerGroupingDelayMs = resolveGroupingDelayMs(null);
    // W05: empresa arquivada (`tenants.deleted_at`), lida no mesmo SELECT da instancia.
    let ownerArquivada = false;
    if (parsed.channelId) {
      const { data: ownerSettings } = await supabase
        .from('nina_settings')
        .select('user_id, tenant_id, zapi_client_token, zapi_token, test_phone_numbers, grouping_delay_seconds, tenant:tenants(deleted_at)')
        .eq('zapi_instance_id', parsed.channelId)
        .maybeSingle();
      ownerId = ownerSettings?.user_id || null;
      ownerTenantId = ownerSettings?.tenant_id || null;
      ownerClientToken = ownerSettings?.zapi_client_token || null;
      ownerZapiToken = ownerSettings?.zapi_token || null;
      ownerTestPhones = ownerSettings?.test_phone_numbers ?? null;
      ownerGroupingDelayMs = resolveGroupingDelayMs(ownerSettings);
      ownerArquivada = Boolean((ownerSettings?.tenant as unknown as { deleted_at?: string | null } | null)?.deleted_at);
    }

    // A ORDEM DESTES DOIS BLOCOS FOI INVERTIDA: o tenant primeiro, o token
    // depois. Antes, a verificacao de token vinha antes e, para uma instancia que
    // nao resolve, `ownerClientToken` era nulo pelo motivo errado — nao "o cliente
    // nao configurou", mas "nao existe cliente". Resolvendo o tenant primeiro, os
    // dois casos ficam com log proprio (`no_tenant` vs `no_zapi_token`) em vez
    // de virarem a mesma linha.

    // Instancia que nao resolve para nenhum tenant PARA AQUI. Nao segue com
    // tenant_id nulo: contato, conversa e deal nascidos sem tenant sao invisiveis
    // na interface e ainda processados pelo service_role, que bypassa RLS.
    // O 200 e proposital: para a Z-API isto nao e erro dela, e um status de falha
    // faria a instancia reentregar para sempre um evento que ninguem reclama. O
    // que registra o problema e o log, com o instance_id.
    ctx.tenant_id = ownerTenantId;
    if (!ownerTenantId) {
      log('warn', 'sem_tenant', 'no_tenant');
      await updateLog('no_tenant', `instance_id=${parsed.channelId ?? 'null'}`);
      return new Response(JSON.stringify({ status: 'no_tenant' }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // TOKEN DE INSTANCIA OBRIGATORIO. Antes era `if (ownerClientToken)` — e antes
    // disso nem isso: era `if (ownerClientToken)` envolvendo a propria
    // verificacao, com o comentario "when the tenant has one configured". Quem
    // nao tivesse configurado o token nao tinha verificacao NENHUMA, e o
    // `instanceId` — que viaja no corpo de todo evento e aparece no log — passava
    // a ser a unica coisa necessaria para forjar mensagem de lead em nome do
    // cliente. "Nao configurou" nao pode significar "nao verifica": e o mesmo
    // default aberto que este projeto ja acumulou em outros lugares, e que
    // sobrevive a fase em que fazia sentido.
    //
    // A COLUNA EXIGIDA AQUI E `zapi_token`, E NAO `zapi_client_token`. Motivo:
    // `zapi_token` e o token da instancia, que e o que a Z-API manda no header
    // (medido em 21/08 — ver o bloco da comparacao, abaixo) E o que sustenta o
    // ENVIO. `providerFromSettings` lanca sem ele
    // (`_shared/whatsapp-provider.ts:179`) e a URL de envio e
    // `instances/{id}/token/{token}` (`:114`). Ou seja: tenant sem `zapi_token`
    // nao deixa de receber por rigor — ele nao teria como RESPONDER de qualquer
    // forma. Recusar na porta troca "recebe e nunca responde" por "nao recebe, e
    // o log diz por que".
    //
    // ESTA GUARDA E DE PROPOSITO MAIS ESTRITA QUE A COMPARACAO logo abaixo. A
    // comparacao aceita `zapi_token` OU `zapi_client_token`; esta guarda exige
    // `zapi_token`. A assimetria e deliberada e nao e descuido: existe um caso em
    // que a comparacao autenticaria e esta guarda recusa antes — tenant com
    // `zapi_client_token` preenchido e `zapi_token` vazio. Esse tenant e um
    // tenant meio configurado, que recebe e nao envia, e o valor de recusa-lo e
    // justamente tornar esse meio-estado visivel em vez de silencioso. Se algum
    // dia a regra virar "pelo menos um dos dois", e decisao de produto, nao
    // conserto de bug.
    //
    // CUSTO DISSO, EXPLICITO: cliente cuja `nina_settings.zapi_token` esteja
    // vazia PARA de receber webhook, com 401 e `no_zapi_token` no log, ate salvar
    // o token. E requisito de configuracao, nao bug.
    if (!ownerZapiToken) {
      log('error', 'tenant_sem_zapi_token', 'no_zapi_token');
      await updateLog('no_zapi_token', `tenant=${ownerTenantId} instance_id=${parsed.channelId ?? 'null'}`);
      return new Response(JSON.stringify({ error: 'zapi_token_not_configured' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // O NOME DO HEADER E `z-api-token`, E ISSO FOI CONFIRMADO NA REQUISICAO REAL
    // Diagnostico de 21/08: o log listou os nomes de todos os headers de um
    // webhook de verdade da Z-API e `client-token` NAO estava entre eles. Era so
    // isso o `invalid_signature` que recusava webhook legitimo — o token vinha,
    // com o nome que a Z-API usa, e este codigo procurava por outro nome.
    //
    // NAO reordene isto de volta. `z-api-token` e o nome real e fica PRIMEIRO;
    // `client-token` e `x-client-token` ficam atras como tolerancia (proxy que
    // renomeie header, ou mudanca futura da Z-API), nao como preferencia.
    //
    // `Client-Token` saiu da lista: `Headers.get()` e case-insensitive por
    // especificacao, entao aquela linha repetia `client-token` e nao cobria nada.
    const incomingToken =
      req.headers.get('z-api-token') ||
      req.headers.get('client-token') ||
      req.headers.get('x-client-token');

    // ========================================================================
    // O HEADER TRAZ O TOKEN DA INSTANCIA (`zapi_token`), NAO O DA CONTA
    // ========================================================================
    // MEDIDO EM 21/08, nao inferido:
    //   no banco  -> length(zapi_token) = 24, length(zapi_client_token) = 34
    //   no log da requisicao real -> header `z-api-token` = 24 caracteres
    // Logo o que a Z-API manda e o token da INSTANCIA, e este codigo comparava
    // com o da CONTA. Nunca batia — era a segunda metade do `invalid_signature`,
    // depois de o nome do header ter sido a primeira.
    //
    // NAO reverta a verificacao principal para `zapi_client_token`. O numero
    // acima e a razao; se ele mudar, meça de novo antes de trocar.
    //
    // POR QUE ACEITAR OS DOIS, E POR QUE ISSO **NAO** E FROUXIDAO:
    // os dois valores sao segredos POR TENANT, lidos da linha de `nina_settings`
    // DESTE tenant, resolvida pelo `zapi_instance_id` que veio no payload.
    // Aceitar qualquer um dos dois nao amplia quem passa: continua sendo "quem
    // conhece um segredo deste tenant". Nao existe caminho cross-tenant aqui —
    // o token de OUTRO tenant nao esta na lista contra a qual se compara. A
    // tolerancia cobre conta Z-API que mande o outro token neste header, sem
    // precisar de um segundo deploy para descobrir qual.
    //
    // A COMPARACAO EXIGE TOKEN RECEBIDO NAO-VAZIO, e isso e obrigatorio, nao
    // zelo: com `incomingToken` nulo e um dos dois segredos nulo, um
    // `incomingToken !== ownerX` daria FALSE (null !== null), e requisicao SEM
    // header nenhum passaria. Comparar por lista de segredos nao-vazios fecha
    // isso independentemente de qual coluna esteja preenchida.
    const acceptedTokens = [ownerZapiToken, ownerClientToken]
      .filter((t): t is string => typeof t === 'string' && t.length > 0);
    const tokenOk = !!incomingToken && acceptedTokens.includes(incomingToken);

    if (!tokenOk) {
      log('warn', 'token_invalido', 'invalid_signature');
      await updateLog('invalid_signature', 'token mismatch (header z-api-token)');
      return new Response(JSON.stringify({ error: 'invalid_signature' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (parsed.statuses.length > 0) {
      // D05: helper unico (`_shared/status-entrega.ts`) — so avanca, nunca volta,
      // `failed` do provedor ignorado, e o UPDATE leva o tenant desta instancia.
      for (const s of parsed.statuses) {
        const entrega = entregaDaZapi(s.status);
        if (entrega && s.id) await gravarEntrega(supabase, ownerTenantId!, s.id, entrega);
      }
      await updateLog('status_callback', `count=${parsed.statuses.length}`);
      return new Response(JSON.stringify({ status: 'processed_statuses' }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // B6.4 — so depois do tenant e do token: a busca e por (tenant_id, whatsapp_lid).
    const lidDoRemetente = parsed.messages.length === 0 && body?.fromMe !== true
      ? lidCanonico(body?.phone || body?.from)
      : null;
    if (lidDoRemetente) {
      const telefone = await telefoneDoLid(supabase, ownerTenantId, lidDoRemetente);
      if (telefone) {
        log('log', 'zapi_lid_resolvido');
        parsed = parseZApiWebhook(body, telefone);
      }
    }

    // Parser returned zero messages. Classify the reason using the raw body.
    if (parsed.messages.length === 0) {
      const identificadorBruto = (body?.phone || body?.from || '').toString();
      const motivoIdentificadorRecusado = identificadorBruto
        ? motivoIdentificadorInvalido(identificadorBruto)
        : null;
      if (body?.fromMe === true) {
        await updateLog('from_me', `messageId=${body?.messageId ?? body?.id ?? 'null'}`);
      } else if (!(body?.phone || body?.from)) {
        await updateLog('no_phone', 'phone and from missing from payload');
      } else if (motivoIdentificadorRecusado) {
        // H07: o identificador saiu do log (e o endereco do remetente). O
        // `message_id` da linha acha o evento no `webhook_events`.
        await updateLog(
          'identificador_nao_telefone',
          `motivo=${motivoIdentificadorRecusado} — mensagem DESCARTADA, contato e conversa NAO criados`,
        );
      } else {
        await updateLog('no_messages', 'parser returned zero messages');
      }
      return new Response(JSON.stringify({ status: 'processed' }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // ========================================================================
    // GUARDA 2 — LISTA DE TESTE. Opt-in, DESLIGADA por padrao.
    // ========================================================================
    // ISTO E REDE DE SEGURANCA DE TESTE, NAO REGRA DE NEGOCIO. Com
    // `nina_settings.test_phone_numbers` nulo ou vazio, nada muda — e e assim que
    // todo cliente real fica. Ela existe para a janela em que o numero de
    // producao ja esta conectado e ainda nao se quer a Nina respondendo lead de
    // verdade; sem ela, a unica alternativa seria desligar `is_active`, que nao
    // responde ninguem, nem quem esta testando.
    // A coluna ja existia no schema e nenhum codigo a lia — esta guarda e o
    // primeiro leitor.
    //
    // FALHA ABERTA, DE PROPOSITO: qualquer valor que nao seja array com ao menos
    // um item utilizavel (nulo, `[]`, objeto, string) cai em "sem lista" e
    // processa tudo. Config malformada nao pode parar o lead de um cliente real —
    // aqui o custo de errar fechado (cliente perde lead calado) e maior que o de
    // errar aberto (volta ao comportamento de hoje).
    //
    // Compara SO OS DIGITOS: a lista e digitada por humano ("+55 11 9...") e o
    // payload traz o numero cru, entao comparacao literal erraria por formatacao.
    //
    // O telefone comparado e `m.from` — o mesmo campo que o resto deste arquivo
    // usa (`:218` e `:224`), preenchido pelo parser com `body.phone || body.from`
    // (`_shared/whatsapp-provider.ts:263,310`). O parser NAO conhece
    // `participantPhone`: no payload de grupo, `body.phone` e o id do grupo. Ou
    // seja, esta guarda depende da GUARDA 1 ter cortado grupo antes — se alguem
    // remover a guarda 1, aqui passa a comparar id de grupo com telefone e a lista
    // nunca casa. As duas andam juntas.
    //
    // Fica DEPOIS do bloco de status e do de "zero mensagens", e nao antes: o
    // callback de status nao tem remetente para testar, e barra-lo aqui faria
    // toda confirmacao de entrega parar sempre que a lista estivesse ligada —
    // efeito que ninguem pediu.
    // OS DOIS LADOS PASSAM PELA MESMA NORMALIZACAO, desde o conserto do nono
    // digito (29/08). Antes bastava comparar digitos, porque `m.from` vinha cru
    // do provedor; agora ele chega normalizado do parser
    // (`_shared/whatsapp-provider.ts`), e uma entrada de 12 digitos digitada na
    // lista — como as duas que existem hoje no tenant de teste — deixaria de
    // casar em silencio. A lista e digitada por humano, entao o fallback para
    // `onlyDigits` fica: numero que nao e brasileiro reconhecivel continua
    // comparado como antes, sem virar `null` e sumir da lista.
    const onlyDigits = (v: unknown) => String(v ?? '').replace(/\D/g, '');
    const paraComparar = (v: unknown) => normalizarTelefoneBR(v) ?? onlyDigits(v);
    const testList: string[] = Array.isArray(ownerTestPhones)
      ? ownerTestPhones.map(paraComparar).filter((d) => d.length > 0)
      : [];

    const messagesToProcess = testList.length === 0
      ? parsed.messages
      : parsed.messages.filter((m) => testList.includes(paraComparar(m.from)));

    if (messagesToProcess.length === 0) {
      await updateLog('not_in_test_allowlist', `mensagens=${parsed.messages.length}`);
      return new Response(JSON.stringify({ status: 'not_in_test_allowlist' }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // W05 · EMPRESA ARQUIVADA: depois do token (passo do `invalid_signature`),
    // antes de qualquer escrita de lead. Status de entrega ja passou acima
    // (decisao de 09/11). 200 para a Z-API nao reentregar.
    if (ownerArquivada) {
      const descartadas = await descartarEmpresaArquivada(supabase, 'zapi', ownerTenantId,
        messagesToProcess.map((m) => ({
          eventId: m.externalMessageId,
          resumo: resumoEvento(m.type, parsed.channelId, body?.momment ?? null),
        })));
      await updateLog('tenant_arquivado', `descartadas=${descartadas}`);
      return new Response(JSON.stringify({ status: 'tenant_arquivado', descartadas }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const processAfter = new Date(Date.now() + ownerGroupingDelayMs).toISOString();
    let lastMessageId: string | null = null;
    let sawContactError = false;
    let sawConversationError = false;
    // e58: leitura da conversa falhou no banco → 500 no fim, para a Z-API reenviar.
    let leituraDaConversaFalhou = false;
    let sawMessageError = false;
    let sawDuplicate = false;
    let sawEnqueueFailed = false;
    let lastErrorDetail: string | null = null;
    // D03: resultado por mensagem para fechar o `webhook_events` depois do laço
    // (começa 'erro'; só vira 'ok' no fim bem-sucedido ou na duplicata da `messages`).
    const resultadoEvento = new Map<string, 'ok' | 'erro'>();

    // `messagesToProcess`, nao `parsed.messages`: e o que a GUARDA 2 filtrou.
    for (const m of messagesToProcess) {
      ctx.message_id = m.externalMessageId ?? null;
      ctx.tipo = m.type ?? null;
      // D03: registra antes de processar; já processado antes → reenvio, pula.
      const decisao = await registrarEvento(supabase, {
        provider: 'zapi', eventId: m.externalMessageId, tenantId: ownerTenantId,
        resumo: resumoEvento(m.type, parsed.channelId, body?.momment ?? null),
      });
      if (decisao === 'ja_processado') {
        sawDuplicate = true;
        lastErrorDetail = `duplicate (webhook_events) whatsapp_message_id=${m.externalMessageId}`;
        continue;
      }
      if (m.externalMessageId) resultadoEvento.set(m.externalMessageId, 'erro');

      let { data: contact } = await supabase
        .from('contacts')
        .select('*')
        .eq('phone_number', m.from)
        .eq('tenant_id', ownerTenantId)
        // D21: contato apagado nao conta (o numero volta a criar contato novo).
        .is('deleted_at', null)
        .maybeSingle();

      if (!contact) {
        // D32: `[NX-<code>]` de link ativo DESTE tenant -> `tracking_link`; senao `whatsapp`.
        const origem = await origemDoContatoNovo(supabase, ownerTenantId!, m.content);
        const { data: newContact, error } = await supabase.from('contacts').insert({
          phone_number: m.from,
          whatsapp_id: m.waId,
          name: m.contactName,
          call_name: m.contactName?.split(' ')[0] || null,
          user_id: ownerId,
          tenant_id: ownerTenantId,
          // Canal, nao provedor: 'zapi' e infraestrutura e ja esta em
          // `nina_settings.whatsapp_provider`. Mesmo valor nas tres pontas de
          // WhatsApp de proposito — o lead veio do WhatsApp, e por qual
          // integracao ele entrou nao e pergunta do card nem do relatorio.
          // CHECK `contacts_source_vocabulario` (20260910140000).
          source: origem.source,
          tracking_link_id: origem.tracking_link_id,
        }).select().single();

        // ==================================================================
        // 23505 AQUI NAO E FALHA: E CORRIDA RESOLVIDA A FAVOR DO OUTRO
        // ==================================================================
        // ATUALIZADO NO B10a: a unique deixou de ser global.
        // `contacts_phone_number_unique UNIQUE (phone_number)` virou
        // `contacts_tenant_phone_number_unique UNIQUE (tenant_id, phone_number)`
        // (migration 20260826140000). Consequencia direta neste bloco: 23505
        // passou a ter UMA causa possivel, nao duas. Ele so acontece quando a
        // colisao e DENTRO deste tenant — ou seja, corrida real entre invocacoes
        // do mesmo cliente. O ramo "telefone pertence a outro tenant" ficou
        // INALCANCAVEL e por isso saiu daqui, junto com o outcome
        // `sawPhoneOwnedByOtherTenant` que existia so para ele: o cliente B
        // agora cadastra um numero que o cliente A ja tem, e a mensagem dele nao
        // e mais descartada.
        //
        // O re-SELECT continua escopado por `tenant_id`, e continua sendo o
        // certo: e ele que devolve a linha vencedora da corrida. O que mudou e o
        // significado de ele voltar VAZIO — antes era "numero do vizinho",
        // situacao esperada; agora nao ha causa conhecida para isso, entao virou
        // erro a investigar em vez de outcome de negocio.
        // Duas primeiras mensagens de um lead novo chegam juntas: a invocacao W1
        // insere o contato, a W2 leva unique violation e — antes deste conserto —
        // fazia `continue`. A mensagem da W2 nunca era gravada, e o webhook
        // devolvia sucesso. Perder mensagem porque outra invocacao ganhou a
        // corrida e o oposto do que a constraint deveria significar.
        //
        if (error) {
          if (error.code === '23505') {
            const { data: raced } = await supabase
              .from('contacts')
              .select('*')
              .eq('phone_number', m.from)
              .eq('tenant_id', ownerTenantId)
              // D21: contato apagado nao conta (o numero volta a criar contato novo).
              .is('deleted_at', null)
              .maybeSingle();

            if (raced) {
              log('log', 'corrida_no_contato_resolvida', '23505');
              contact = raced;
            } else {
              // Sem causa conhecida depois do B10a — a unique agora e por
              // tenant, entao 23505 sem linha vencedora neste tenant nao
              // deveria existir. Vira erro de contato, para aparecer no outcome
              // como qualquer outra falha inesperada em vez de ter um desfecho
              // de negocio proprio.
              // Esperado impossivel desde contacts_tenant_phone_number_unique (20260826140000).
              log('error', 'contato_23505_sem_vencedora', '23505');
              sawContactError = true;
              lastErrorDetail = 'contact 23505 sem vencedor';
              continue;
            }
          } else {
            log('error', 'erro_no_contato', codigoDe(error));
            sawContactError = true;
            lastErrorDetail = `contact code=${codigoDe(error)}`;
            continue;
          }
        } else {
          contact = newContact;
        }
      } else {
        const upd: any = { last_activity: new Date().toISOString() };
        if (m.contactName && !contact.name) {
          upd.name = m.contactName;
          upd.call_name = m.contactName.split(' ')[0];
        }
        await supabase.from('contacts').update(upd).eq('id', contact.id);
      }

      // B6.4 — aprende o par LID -> telefone quando o evento traz os dois.
      await aprenderLid(supabase, contact, lidCanonico(body?.chatLid));

      // e58: a ativa mais recente do contato (nunca falha com 2+ ativas); erro de
      // banco na leitura nao cria conversa e a resposta vira 500 para a Z-API
      // reenviar; 23505 no insert rele a vencedora (`_shared/conversa-ativa.ts`).
      const rc = await conversaAtivaOuNova(supabase, { tenantId: ownerTenantId, contactId: contact.id, ownerId });
      if ('erro' in rc) {
        log('error', rc.erro === 'leitura_falhou' ? 'conversa_leitura_falhou' : 'erro_na_conversa', rc.codigo);
        if (rc.erro === 'leitura_falhou') leituraDaConversaFalhou = true;
        sawConversationError = true;
        lastErrorDetail = `conversation code=${rc.codigo}`;
        continue;
      }
      if (rc.corrida) log('log', 'corrida_na_conversa_resolvida', '23505');
      const conversation = rc.conversa;

      const { data: dbMessage, error: msgError } = await supabase.from('messages').insert({
        conversation_id: conversation.id,
        whatsapp_message_id: m.externalMessageId,
        content: m.content,
        type: m.type,
        from_type: 'user',
        status: 'sent',
        media_type: ['image', 'audio', 'video', 'document'].includes(m.type) ? m.type : null,
        user_id: ownerId,
        tenant_id: ownerTenantId,
        sent_at: new Date(m.timestamp * 1000).toISOString(),
        metadata: { provider: 'zapi', media_url: m.mediaUrl, mime_type: m.mediaMimeType, raw: m.raw },
      }).select().single();

      if (msgError) {
        if (msgError.code === '23505') {
          log('log', 'mensagem_duplicada', '23505');
          sawDuplicate = true;
          lastErrorDetail = `duplicate whatsapp_message_id=${m.externalMessageId}`;
          if (m.externalMessageId) resultadoEvento.set(m.externalMessageId, 'ok'); // já estava gravada
          continue;
        }
        log('error', 'erro_na_mensagem', codigoDe(msgError));
        sawMessageError = true;
        lastErrorDetail = `message code=${codigoDe(msgError)}`;
        continue;
      }

      lastMessageId = dbMessage.id;

      // MIDIA RECEBIDA -> Storage (`chat-media`), fora do caminho da resposta. Tenant e
      // conversa saem da LINHA gravada; falha deixa `media_url` nulo e loga so o codigo.
      EdgeRuntime.waitUntil(guardarMidiaRecebida(supabase, dbMessage, { ...(m.raw as any), provider: 'zapi', media_url: m.mediaUrl }));

      await supabase.from('conversations')
        .update({ last_message_at: new Date().toISOString() })
        .eq('id', conversation.id);

      // TETO DA JANELA DESLIZANTE
      // Sem teto, um lead mandando algo a cada 20s estica a janela para sempre e
      // NUNCA e respondido — e essa linha fica invisivel tambem para o varredor de
      // fila, que procura `process_after` no passado enquanto o dela esta sempre no
      // futuro. Le a linha aberta mais velha deste telefone: se o grupo passou do
      // teto, descarrega o grupo INTEIRO (`process_after` no passado) e a mensagem
      // que acabou de chegar abre grupo novo. O porque de ser o grupo inteiro, e
      // nao so a linha velha, esta em `_shared/grouping.ts:isGroupPastCap`.
      const { data: oldestOpen, error: oldestOpenError } = await supabase
        .from('message_grouping_queue')
        .select('created_at')
        .eq('processed', false)
        .eq('tenant_id', ownerTenantId)
        .eq('phone_number_id', parsed.channelId)
        .filter('message_data->>from', 'eq', m.from)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();

      // Falha de leitura NAO descarrega. Descarregar por engano parte o grupo, que
      // e o dano que este teto existe para evitar; nao descarregar so adia.
      if (oldestOpenError) {
        log('error', 'teto_nao_avaliado', codigoDe(oldestOpenError));
      }
      const pastCap = !oldestOpenError
        && isGroupPastCap(oldestOpen?.created_at, ownerGroupingDelayMs);

      if (pastCap) {
        log('log', 'teto_da_janela_atingido');
      }

      await supabase
        .from('message_grouping_queue')
        .update({ process_after: pastCap ? groupingFlushIso() : processAfter })
        .eq('processed', false)
        .eq('tenant_id', ownerTenantId)
        .eq('phone_number_id', parsed.channelId)
        .filter('message_data->>from', 'eq', m.from);

      // ====================================================================
      // ENFILEIRAMENTO — o unico ponto que aciona a Nina
      // ====================================================================
      // Antes o resultado deste insert era DESCARTADO. Se ele falhava, contato,
      // conversa e mensagem existiam, a Nina nunca era acionada, e a selecao de
      // outcome logo abaixo gravava 'processed' porque `lastMessageId` estava
      // setado. Ou seja: o log dizia sucesso exatamente no caso em que o lead
      // nao seria atendido. Uma retentativa cobre a falha transitoria; o que
      // sobra vira outcome proprio, porque o ponto todo e o log parar de mentir.
      const queueRow = {
        whatsapp_message_id: m.externalMessageId,
        phone_number_id: parsed.channelId,
        message_id: dbMessage.id,
        tenant_id: ownerTenantId,
        message_data: { ...(m.raw as any), from: m.from, type: m.type, provider: 'zapi', media_url: m.mediaUrl },
        contacts_data: { profile: { name: m.contactName }, wa_id: m.waId },
        process_after: processAfter,
      };

      let enqueueError: any = null;
      for (let tentativa = 1; tentativa <= 2; tentativa++) {
        const { error } = await supabase.from('message_grouping_queue').insert(queueRow);
        enqueueError = error;
        if (!error) break;
        log('error', `falha_ao_enfileirar_tentativa_${tentativa}_de_2`, codigoDe(error));
      }

      // POR QUE NAO DEVOLVEMOS FALHA PARA A Z-API AQUI
      // Reentrega nao conserta nada: a linha de `messages` JA EXISTE, e o
      // tratamento de 23505 em `:399` faria o reenvio pular a mensagem com
      // `continue` — o fluxo nunca voltaria a chegar neste enfileiramento.
      // Devolver 4xx/5xx so produziria reentrega infinita sem efeito, e ainda
      // esconderia o problema atras de "a Z-API vai tentar de novo".
      //
      // A RECUPERACAO DURAVEL NAO E AQUI, E ISSO E DIVIDA REGISTRADA
      // "linha em `messages` sem linha correspondente em
      // `message_grouping_queue`" e uma CLASSE NOVA de linha presa — e ela nao
      // aparece em nenhum dos predicados de fila, porque a linha que faltou nem
      // chegou a existir. Quem fecha isso e o varredor do Passo 7, comparando
      // `messages` recentes contra a fila. Anotado em `docs/fases/fase-b.md`,
      // junto do requisito do varredor.
      if (enqueueError) {
        sawEnqueueFailed = true;
        lastErrorDetail = `enqueue code=${codigoDe(enqueueError)} message_id=${dbMessage.id}`;
        // MENSAGEM GRAVADA E NAO ENFILEIRADA — a Nina nao vai ser acionada para ela.
        log('error', 'gravada_e_nao_enfileirada', codigoDe(enqueueError));
      } else if (m.externalMessageId) {
        resultadoEvento.set(m.externalMessageId, 'ok');
      }
    }

    // D03: fecha cada evento desta chamada (falha aberta, não muda a resposta).
    for (const [eventId, r] of resultadoEvento) {
      await marcarEvento(supabase, 'zapi', ownerTenantId, eventId, r === 'ok' ? null : 'processamento incompleto (ver log da function)');
    }

    // Choose the outcome that best represents this invocation.
    //
    // `enqueue_failed` vem ANTES de `processed`, e a ordem e o conserto: gravar a
    // mensagem sem enfileirar deixa `lastMessageId` setado, entao a ordem antiga
    // reportava sucesso justamente na invocacao em que o lead nao seria atendido.
    // Entre "gravei a mensagem" e "acionei a Nina", o que importa para quem le o
    // log e o segundo.
    //
    // O OUTCOME E CALCULADO UMA VEZ E SERVE OS DOIS DESTINOS: o log e o CORPO da
    // resposta. Antes o corpo era o literal `{"status":"processed"}`,
    // incondicional — ele dizia sucesso inclusive quando o log dizia
    // `enqueue_failed`. Era a mesma falha-tratada-como-sucesso do log antigo, um
    // nivel acima e no lugar mais visivel: quem testa o webhook por curl le o
    // corpo, nao a tabela de log.
    //
    // O STATUS HTTP CONTINUA 200 DE PROPOSITO, e as duas coisas nao se misturam:
    // 4xx/5xx fariam a Z-API reentregar, e reentrega nao conserta nada aqui (a
    // linha de `messages` ja existe e o 23505 de `:399` faria o reenvio pular a
    // mensagem). 200 significa "recebi e nao me reenvie"; o corpo e que diz o que
    // aconteceu de fato.
    let outcome: string | null = null;
    let outcomeDetail: string | null = lastErrorDetail;

    // `phone_owned_by_other_tenant` saiu daqui no B10a: com
    // `contacts_tenant_phone_number_unique` (20260826140000) esse desfecho ficou
    // inalcancavel, e desfecho que nao pode acontecer confunde quem le o log.
    // Linhas antigas de webhook_logs com esse valor continuam validas — eram
    // verdade sob a constraint global.
    if (sawEnqueueFailed) {
      outcome = 'enqueue_failed';
    } else if (lastMessageId) {
      outcome = 'processed';
      outcomeDetail = `message_id=${lastMessageId}`;
    } else if (sawMessageError) {
      outcome = 'message_error';
    } else if (sawConversationError) {
      outcome = 'conversation_error';
    } else if (sawContactError) {
      outcome = 'contact_error';
    } else if (sawDuplicate) {
      outcome = 'duplicate';
    }

    // `outcome` nulo nao chama `updateLog`: a linha de log conserva o valor que
    // recebeu no insert, que ja e honesto. Quem passa a ficar visivel e o corpo,
    // com `no_outcome` em vez de um `processed` inventado.
    if (outcome) {
      await updateLog(outcome, outcomeDetail);
    }

    EdgeRuntime.waitUntil(fetch(`${supabaseUrl}/functions/v1/message-grouper`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${supabaseServiceKey}` },
      body: JSON.stringify({ triggered_by: 'zapi-webhook' }),
      signal: AbortSignal.timeout(TEMPO_LIMITE.edgeMs), // 17/11, _shared/tempo-limite.ts
    }).catch(err => log('error', 'falha_ao_acionar_grouper', nomeDoErro(err))));

    // e58: nada foi criado para a mensagem cuja conversa nao pode ser lida, e o
    // evento dela ficou sem `processed_at`: o 500 faz a Z-API reenviar.
    if (leituraDaConversaFalhou) {
      return new Response(JSON.stringify({ status: 'conversa_leitura_falhou' }), {
        status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ status: outcome ?? 'no_outcome' }), {
      status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    // H07: resposta generica (mesmo 500); a `message` nao sai nem no log nem aqui.
    await updateLog('exception', nomeDoErro(error));
    return new Response(JSON.stringify({ error: 'erro_interno' }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
