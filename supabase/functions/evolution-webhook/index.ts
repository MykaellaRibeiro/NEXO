import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { parseEvolutionWebhook, motivoIdentificadorInvalido } from "../_shared/whatsapp-provider.ts";
import { resolveGroupingDelayMs, isGroupPastCap, groupingFlushIso } from "../_shared/grouping.ts";
import { normalizarTelefoneBR } from "../_shared/telefone.ts";
import { altEhTelefone, aprenderLid, comTelefoneAoLado, lidCanonico, telefoneDoLid } from "../_shared/lid.ts";
import { descartarEmpresaArquivada, fecharEntrada, guardarEntrada, resumoEvento, TENANT_ARQUIVADO, type Desfecho } from "../_shared/webhook-events.ts";
import { contatoDaAtrasada, corpoParaGuardar, destinoDaAtrasada, ehAtrasada } from "./atrasada.ts";
import { decidirEstadoDaConexao, ehConnectionUpdate } from "./conexao.ts";
import { origemDoContatoNovo } from "../_shared/codigo-rastreio.ts";
import { entregaDaEvolution, gravarEntrega } from "../_shared/status-entrega.ts";
import { nomeDoErro } from "../_shared/log-entrada.ts";
import { guardarMidiaDaEvolution, rawSemBase64 } from "./midia-sem-base64.ts";
import { gravarDoCelular, transcreverAudioDoCelular } from "./do-celular.ts";
import { origemDoAnuncio } from "./origem-anuncio.ts";
import { gravarOrigemNoDeal } from "../_shared/origem-anuncio.ts";
import { respostaDaMensagem } from "./resposta.ts";
import { TEMPO_LIMITE } from "../_shared/tempo-limite.ts";
import { conversaAtivaOuNova } from "../_shared/conversa-ativa.ts";
import { buscarNumeroDoLid, proximaBuscaDoLid } from "./lid-busca.ts";
import { ehContactsUpsert, gravarAgendaEmLotes, itensDaAgenda } from "./agenda.ts";

/** D05: `messages.update` (Evolution v2) ou `MESSAGES_UPDATE`. */
function ehMessagesUpdate(evento: unknown): boolean {
  return typeof evento === 'string' && evento.toLowerCase().replace(/_/g, '.') === 'messages.update';
}

declare const EdgeRuntime: { waitUntil(promise: Promise<any>): void };

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// ============================================================================
// RECEPCAO PELA EVOLUTION API
// ============================================================================
// Irma do `zapi-webhook`, e a ORDEM E COPIADA DELE de proposito:
//   1. corta grupo (nao precisa de settings para decidir)
//   2. parse
//   3. resolve o tenant pelo nome da instancia — SEM FALLBACK
//   4. exige o segredo DAQUELE tenant
//   5. so entao escreve
// Inverter 4 e 5 e o que transforma um webhook publico em porta de escrita.
//
// ESTA FUNCTION E PUBLICA: `verify_jwt = false` no `config.toml`, porque a
// Evolution nao emite JWT do Supabase. Nao existe auth de plataforma aqui — o
// header `x-nexo-secret` E a autenticacao inteira.
//
// E RODA COM `service_role`, QUE BYPASSA RLS. Nenhuma policy protege nada deste
// arquivo: a unica tranca de tenant e o `ownerTenantId` resolvido no passo 3 e o
// `.eq('tenant_id', ownerTenantId)` explicito em TODA leitura e escrita abaixo.
// Se alguem remover um desses filtros, a mensagem do lead de um cliente entra na
// caixa de outro, e nenhuma tela mostra isso porque toda tela filtra por tenant.
//
// SEM TABELA DE LOG NESTE CORTE (decidido em 08/09/2026). O `zapi-webhook` grava
// cada invocacao em `zapi_webhook_log`, inclusive o payload cru (`:52-61`).
// Copiar isso aqui exigiria migration E gravaria credencial: o corpo da Evolution
// traz `apikey` no topo. Enquanto nao houver tabela, o rastro e o `console`, e o
// `apikey` e removido antes de qualquer impressao.
//
// EVENTOS ASSINADOS: MESSAGES_UPSERT (mensagens), CONNECTION_UPDATE (W03, status
// da conexao) e MESSAGES_UPDATE (D05, entregue/lida das que NOS enviamos, pela regra
// unica de `_shared/status-entrega.ts`, a mesma da Z-API e da Meta).
serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  const responder = (payload: Record<string, unknown>, status: number) =>
    new Response(JSON.stringify(payload), {
      status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  // LOG SEM DADO DO LEAD (SECURITY). Toda linha sai como `[Evolution-Webhook]
  // <etapa> {event, instance, message_id, tenant, motivo}` e nada mais: nunca
  // pushName, telefone, remoteJid, texto nem o objeto de erro do PostgREST —
  // o `details` dele traz a linha inteira ("Failing row contains (...)",
  // "Key (tenant_id, phone_number)=(...)"). De erro de banco sai so o `code`.
  // O contexto e preenchido conforme o handler descobre cada campo.
  const ctx: { event: string | null; instance: string | null; message_id: string | null; tenant: string | null } =
    { event: null, instance: null, message_id: null, tenant: null };
  const log = (nivel: 'log' | 'warn' | 'error', etapa: string, motivo: string | null = null, messageId?: string | null) =>
    console[nivel](`[Evolution-Webhook] ${etapa}`, JSON.stringify({
      ...ctx,
      message_id: messageId === undefined ? ctx.message_id : messageId,
      motivo,
    }));
  const codigo = (e: { code?: string } | null | undefined) => e?.code ?? 'sem_codigo';
  // e87: preenchido quando o evento ja esta guardado — a excecao vira nova tentativa (200).
  let retentarNaExcecao: (() => Promise<boolean>) | null = null;

  try {
    if (req.method !== 'POST') {
      return new Response('Method not allowed', { status: 405, headers: corsHeaders });
    }

    const body = await req.json().catch(() => ({} as any));
    ctx.event = body?.event ?? null;
    ctx.instance = body?.instance ?? null; // = parsed.channelId (parseEvolutionWebhook)
    ctx.message_id = body?.data?.key?.id ?? null;

    // e25: `contacts.upsert` em OBJETO ÚNICO chega a cada mensagem com o nome do PERFIL (Evolution
    // 2.3.7 :1544): não serve. 200 antes de qualquer leitura do banco (sem log: é um por mensagem).
    if (ehContactsUpsert(body?.event) && !Array.isArray(body?.data)) {
      return responder({ status: 'contacts_upsert_ignorado' }, 200);
    }

    // ========================================================================
    // GUARDA 1 — GRUPO. Permanente, e decisao de PRODUTO.
    // ========================================================================
    // Identica em intencao a `zapi-webhook:67-85`: nenhum cliente quer a Nina
    // respondendo em grupo, e nao e configuravel. O que muda e COMO se sabe: o
    // Z-API manda `isGroup` no corpo; aqui o sinal e o sufixo `@g.us` do
    // `remoteJid`. Fica antes do parse e antes de resolver tenant porque nao
    // precisa de settings para decidir.
    //
    // 200 e nao 4xx, pelo mesmo motivo de la: para a Evolution isto nao e erro
    // dela, e status de falha faz o servidor REENTREGAR o evento.
    const remoteJid: string = (body?.data?.key?.remoteJid ?? '').toString();
    if (remoteJid.endsWith('@g.us')) {
      log('log', 'Grupo ignorado', 'group_ignored');
      return responder({ status: 'group_ignored' }, 200);
    }

    // fromMe (11/11): a mensagem do proprio celular vem marcada; o laco abaixo a grava como humana.
    let parsed = parseEvolutionWebhook(body, { incluirFromMe: true });

    // ========================================================================
    // PASSO 3 — TENANT PELO NOME DA INSTANCIA, SEM FALLBACK
    // ========================================================================
    // `parsed.channelId` e `body.instance`, o NOME da instancia, e casa com
    // `nina_settings.evolution_instance_name`. Nao e `data.instanceId` (UUID
    // interno da Evolution, que nao existe em coluna nossa).
    //
    // O FILTRO E DUPLO E ISSO E DE PROPOSITO: casa o nome da instancia E exige
    // `whatsapp_provider = 'evolution'`. Sem a segunda condicao, um tenant que
    // tivesse esse nome gravado e estivesse em `zapi` seria escolhido — e a
    // mensagem entraria num cliente que nem usa Evolution.
    let ownerId: string | null = null;
    let ownerTenantId: string | null = null;
    let ownerWebhookSecret: string | null = null;
    let ownerTestPhones: unknown = null;
    // W03: o que esta gravado da conexao, para o `connection.update` decidir.
    let ownerStatus: string | null = null;
    let ownerNumero: string | null = null;
    // W05: empresa arquivada (`tenants.deleted_at`), lida no mesmo SELECT da instancia.
    let ownerArquivada = false;
    // Comeca no fallback, e nao no valor da coluna: a instancia pode nao
    // resolver para tenant nenhum, e ai a requisicao para antes da fila.
    let ownerGroupingDelayMs = resolveGroupingDelayMs(null);

    if (parsed.channelId) {
      const { data: ownerSettings, error: ownerError } = await supabase
        .from('nina_settings')
        .select('user_id, tenant_id, evolution_webhook_secret, test_phone_numbers, grouping_delay_seconds, whatsapp_provider, whatsapp_connection_status, whatsapp_number, tenant:tenants(is_qa, deleted_at)')
        .eq('evolution_instance_name', parsed.channelId)
        // 'stub' (B1.8): a entrada simulada do tenant de QA usa este webhook,
        // com a mesma resolucao por instancia e o mesmo segredo.
        .in('whatsapp_provider', ['evolution', 'stub'])
        .maybeSingle();

      // `error` CONFERIDO, e separado de "nao achei". `.maybeSingle()` com duas
      // linhas devolve ERRO e `data` nulo — dois tenants com o mesmo nome de
      // instancia cairiam em "sem tenant" e o motivo real ficaria invisivel.
      // Mesma classe de defeito corrigida em `whatsapp-sender:176-180`.
      if (ownerError) {
        log('error', 'Erro lendo nina_settings pela instancia', codigo(ownerError));
        return responder({ error: 'settings_lookup_failed' }, 500);
      }

      // 'stub' SO PARA TENANT DE QA (espec §6). O banco ja recusa gravar stub
      // fora de `tenants.is_qa` (trigger, 2f4b806); esta e a segunda tranca, para
      // linha que chegue ate aqui por service_role: responde como instancia que
      // nao casa, sem tocar em contato, conversa ou fila. Falha fechada.
      // Embed muitos-para-um: volta objeto (o tipo inferido diz array).
      const tenantEhQa = (ownerSettings?.tenant as unknown as { is_qa?: boolean } | null)?.is_qa === true;
      if (ownerSettings?.whatsapp_provider === 'stub' && !tenantEhQa) {
        ctx.tenant = ownerSettings?.tenant_id ?? null;
        log('warn', 'Provedor stub em tenant fora de QA — recusado', 'stub_fora_de_qa');
        return responder({ error: 'no_tenant' }, 200);
      }

      ownerId = ownerSettings?.user_id || null;
      ownerTenantId = ownerSettings?.tenant_id || null;
      ownerWebhookSecret = ownerSettings?.evolution_webhook_secret || null;
      ownerTestPhones = ownerSettings?.test_phone_numbers ?? null;
      ownerStatus = ownerSettings?.whatsapp_connection_status ?? null;
      ownerNumero = ownerSettings?.whatsapp_number ?? null;
      ownerGroupingDelayMs = resolveGroupingDelayMs(ownerSettings);
      ownerArquivada = Boolean((ownerSettings?.tenant as unknown as { deleted_at?: string | null } | null)?.deleted_at);
    }
    ctx.tenant = ownerTenantId;

    // RECEBIMENTO SEM O CORPO (B9.1, SECURITY). Imprimia ate 500 caracteres do
    // payload: texto da mensagem, telefone e nome do lead no log da plataforma.
    // So o que identifica o evento; o conteudo fica no banco, com RLS. (A
    // `apikey` do topo do corpo — credencial da instancia — tambem nao sai.)
    log('log', 'Received');

    // SEM FALLBACK DE TENANT. Recusa e o comportamento correto: contato, conversa
    // e mensagem nascidos sem tenant sao invisiveis em toda tela (que filtra por
    // tenant) e sao o gatilho da classe de fallback cross-tenant inteira — ver
    // `docs/fallbacks-cross-tenant.md`. Escolher um tenant aqui seria escrever o
    // dado de um desconhecido na caixa de um cliente.
    if (!ownerTenantId) {
      log('warn', 'Nenhum tenant em evolution casa a instancia', 'no_tenant');
      return responder({ error: 'no_tenant' }, 200);
    }

    // ========================================================================
    // PASSO 4 — O SEGREDO DAQUELE TENANT, E DE MAIS NENHUM
    // ========================================================================
    // Formato de `zapi-webhook:220-222`: compara contra o segredo lido da linha
    // DESTE tenant, resolvida pelo nome da instancia que veio no payload. O
    // segredo de outro tenant nao esta na comparacao, entao nao existe caminho
    // cross-tenant.
    //
    // NAO comparamos com a `apikey` da Evolution, e isso e decisao registrada: o
    // `apikey` do corpo e o token da INSTANCIA, enquanto `evolution_api_key`
    // guarda a key GLOBAL — valores diferentes. Comparar com a coluna errada foi
    // exatamente o `invalid_signature` do Z-API (`zapi-webhook:194-204`), que
    // recusou webhook legitimo por dois deploys.
    //
    // EXIGE OS DOIS LADOS NAO-VAZIOS, e isto e obrigatorio e nao zelo: com o
    // header ausente (null) e a coluna nula, um `header !== coluna` daria FALSE e
    // requisicao SEM header nenhum passaria. E a licao de `zapi-webhook:215-219`.
    const incomingSecret = req.headers.get('x-nexo-secret');
    const secretOk = !!incomingSecret
      && !!ownerWebhookSecret
      && incomingSecret === ownerWebhookSecret;

    if (!secretOk) {
      // NUNCA o valor recebido nem o esperado. O motivo distingue "header nao
      // chegou" de "chegou diferente" sem publicar segredo em log.
      log('warn', 'Segredo invalido', !incomingSecret ? 'header_ausente'
        : !ownerWebhookSecret ? 'tenant_sem_segredo'
        : 'segredo_diferente');
      return responder({ error: 'invalid_signature' }, 401);
    }

    // e25 · CONTACTS_UPSERT em LISTA = o nome da AGENDA do celular (Evolution 2.3.7 :809-819).
    // Mesmo tenant (o da instancia) e mesmo segredo dos passos 3 e 4. Responde 200 na hora e grava
    // em segundo plano, em lotes, pela RPC `gravar_nomes_da_agenda` (service_role; ela filtra por
    // tenant_id, nunca cria contato nem toca em name/call_name). Sem IA, sem fila, sem webhook_events.
    // Empresa arquivada: nada. Log so com contagens.
    if (ehContactsUpsert(body?.event)) {
      const { itens, descartados } = itensDaAgenda(body?.data);
      const recebidos = itens.length + descartados;
      if (ownerArquivada) {
        log('log', 'contacts_upsert', `empresa_arquivada recebidos=${recebidos}`);
        return responder({ status: 'contacts_upsert', recebidos, validos: 0 }, 200);
      }
      log('log', 'contacts_upsert', `recebidos=${recebidos} validos=${itens.length}`);
      if (itens.length) {
        EdgeRuntime.waitUntil(gravarAgendaEmLotes(supabase, ownerTenantId!, itens).then((r) =>
          log(r.falhas ? 'error' : 'log', 'contacts_upsert_gravado',
            `gravados=${r.gravados} lotes=${r.lotes} falhas=${r.falhas}${r.codigos.length ? ` codigos=${r.codigos.join(',')}` : ''}`)));
      }
      return responder({ status: 'contacts_upsert', recebidos, validos: itens.length }, 200);
    }

    // W03 · CONNECTION_UPDATE. Mesmo tenant (o da instancia) e mesmo segredo dos
    // passos 3 e 4; nao passa por `webhook_events` (nao e mensagem). A decisao e
    // de `conexao.ts`; a gravacao e condicionada ao status lido acima, para nao
    // atropelar uma mudanca feita no meio (a `whatsapp-connect` grava tambem).
    // O aviso de connected -> disconnected e o trigger do banco, nao este codigo.
    // service_role: o `.eq('tenant_id', ownerTenantId)` e a tranca.
    if (ehConnectionUpdate(body?.event)) {
      const decisao = decidirEstadoDaConexao(body?.data, { status: ownerStatus, numero: ownerNumero });
      if (!decisao.gravar) {
        log('log', 'connection_update', decisao.motivo);
        return responder({ status: 'connection_update', gravado: null, motivo: decisao.motivo }, 200);
      }
      let q = supabase.from('nina_settings')
        .update({ whatsapp_connection_status: decisao.gravar })
        .eq('tenant_id', ownerTenantId);
      q = ownerStatus === null ? q.is('whatsapp_connection_status', null) : q.eq('whatsapp_connection_status', ownerStatus);
      const { data: gravadas, error: erroGravar } = await q.select('tenant_id');
      if (erroGravar) {
        log('error', 'connection_update', codigo(erroGravar));
        return responder({ status: 'connection_update', gravado: null, motivo: 'erro_ao_gravar' }, 200);
      }
      if (!gravadas || gravadas.length === 0) {
        log('warn', 'connection_update', 'status_mudou_no_meio');
        return responder({ status: 'connection_update', gravado: null, motivo: 'status_mudou_no_meio' }, 200);
      }
      log('log', 'connection_update', `${ownerStatus ?? 'null'}->${decisao.gravar}`);
      return responder({ status: 'connection_update', gravado: decisao.gravar, motivo: decisao.motivo }, 200);
    }

    // D05 · MESSAGES_UPDATE: entregue/lida das mensagens QUE NOS enviamos
    // (`fromMe`). Mesmo tenant e mesmo segredo; nao passa por `webhook_events`
    // (o UPDATE e idempotente e so avanca). Regra unica em
    // `_shared/status-entrega.ts`; o "erro" da Evolution e ignorado.
    // FORMATO NAO MEDIDO no nosso servidor: documentado da v2 (`data.keyId`,
    // `data.status`, `data.fromMe`); aceita tambem `key.id`/`update.status` e lista.
    if (ehMessagesUpdate(body?.event)) {
      const itens: any[] = Array.isArray(body?.data) ? body.data : [body?.data];
      let gravadas = 0;
      let consideradas = 0;
      for (const d of itens) {
        const fromMe = d?.fromMe ?? d?.key?.fromMe;
        const entrega = entregaDaEvolution(d?.status ?? d?.update?.status);
        const id = d?.keyId ?? d?.key?.id ?? d?.messageId;
        if (fromMe !== true || !entrega) continue;
        consideradas++;
        const n = await gravarEntrega(supabase, ownerTenantId, id, entrega);
        if (n > 0) gravadas += n;
      }
      log('log', 'messages_update', `consideradas=${consideradas} gravadas=${gravadas}`);
      return responder({ status: 'messages_update', consideradas, gravadas }, 200);
    }

    // ========================================================================
    // e87 · CAIXA DE ENTRADA: o evento fica guardado ANTES de processar
    // ========================================================================
    // `webhook_events.corpo` (sem a apikey; binario so ate 2 MB) com o tenant da instancia.
    // Daqui para baixo toda saida fecha a linha (`fecharEntrada`): processado, parado
    // (espera alguem; o corpo some em 15 dias) ou retentar (falha de banco: o cron
    // `reenviar_eventos_pendentes` manda o corpo de novo a este webhook e a resposta e 200).
    // Nao guardou (erro de banco): segue como antes, e a falha volta a ser 500.
    const eventoId: string | null = body?.data?.key?.id ?? null;
    const entrada = await guardarEntrada(supabase, {
      provider: 'evolution', eventId: eventoId, tenantId: ownerTenantId,
      resumo: resumoEvento(parsed.messages[0]?.type ?? null, parsed.channelId, body?.data?.messageTimestamp),
      corpo: corpoParaGuardar(body),
    });
    if (entrada.jaProcessado) {
      log('log', 'webhook_events: ja processado', 'duplicate');
      return responder({ status: 'duplicate' }, 200);
    }
    const tenantDaEntrada: string = ownerTenantId;
    const fechar = (d: Desfecho, id: string | null = eventoId) =>
      fecharEntrada(supabase, 'evolution', tenantDaEntrada, id, d, entrada.tentativas);
    if (entrada.guardado) retentarNaExcecao = () => fechar({ tipo: 'retentar', motivo: 'excecao' });

    // D06 · REMETENTE SO POR LID (Evolution). O `@lid` sem telefone ao lado zera
    // as mensagens no parser. Antes de descartar, procura o contato DESTE tenant
    // com aquele LID (`contacts.whatsapp_lid`, aprendido quando o LID veio com o
    // telefone, abaixo). Achou: o parser roda de novo com o telefone em
    // `remoteJidAlt`, o MESMO ramo do "LID com telefone ao lado" — o parser nao
    // muda. Nao achou: o descarte de sempre, com etapa propria para contar.
    // Nunca o LID nem o telefone no log.
    const lidRemetente = lidCanonico(remoteJid);
    let motivoLid: string | null = null; // 'lid_sem_contato' | 'lid_erro_busca' quando o LID nao resolveu
    if (parsed.messages.length === 0 && lidRemetente && !altEhTelefone(body?.data?.key?.remoteJidAlt)) {
      const { telefone, erro } = await telefoneDoLid(supabase, ownerTenantId, lidRemetente);
      if (telefone) {
        parsed = parseEvolutionWebhook(comTelefoneAoLado(body, telefone), { incluirFromMe: true });
        log('log', 'evolution_lid_resolvido_pelo_contato');
      } else {
        motivoLid = erro ? 'lid_erro_busca' : 'lid_sem_contato';
        if (erro) log('error', 'evolution_lid_erro_busca', erro);
      }
    }

    // Parser devolveu zero mensagens. Classifica com o corpo cru, como
    // `zapi-webhook:253-264`, para o motivo nao virar "processed" mudo.
    if (parsed.messages.length === 0) {
      // H01.1: tipo sem valor no enum `message_type` (reacao, figurinha,
      // edicao...). So as CHAVES do objeto `message` vao para o log — nunca o
      // conteudo nem o telefone. 200: reentregar nao muda o tipo.
      if (parsed.chavesNaoSuportadas) {
        log('warn', 'tipo_nao_suportado', parsed.chavesNaoSuportadas.join(','));
        await fechar({ tipo: 'processado', motivo: 'tipo_nao_suportado' });
        return responder({ status: 'tipo_nao_suportado' }, 200);
      }
      const motivoIdentificador = remoteJid ? motivoIdentificadorInvalido(remoteJid) : null;
      const motivo = body?.data?.key?.fromMe === true
        ? 'from_me'
        : !body?.data
          ? 'sem_data'
          : !remoteJid
            ? 'sem_remote_jid'
            : motivoIdentificador
              ? 'identificador_nao_telefone'
              : 'sem_mensagem';
      // O `remoteJid` recusado NAO vai para o log (SECURITY): e identificador do
      // lead. Para conferir um descarte, o `message_id` acha o evento na Evolution.
      if (motivoIdentificador) {
        // B6.4: LID sem `remoteJidAlt` de telefone (o parser ja usou o alt quando
        // havia). A etapa e fixa para dar para contar: mensagem DESCARTADA,
        // contato e conversa NAO criados.
        // D06: mesma etapa de sempre; o motivo diz por que o LID nao resolveu —
        // `lid_sem_contato` (nenhum contato do tenant com esse LID) ou
        // `lid_erro_busca`. Contar: log da function `evolution-webhook`, etapa
        // `evolution_identificador_descartado`, motivo `lid_sem_contato`, por tenant.
        log('warn', 'evolution_identificador_descartado', motivoLid ?? motivoIdentificador);
      } else {
        log('log', 'Nada a processar', motivo);
      }
      // e87/e100: LID sem contato AGUARDA com o corpo (o cron manda de novo em 10 min ou
      // 1 h, `proximaBuscaDoLid`) e a busca do numero real roda FORA da resposta
      // (`lid-busca.ts`, waitUntil, 5 s); erro de banco na busca do LID vira nova
      // tentativa; o resto terminou aqui.
      if (motivoLid === 'lid_sem_contato') {
        const tsMensagem = Number(body?.data?.messageTimestamp) > 0 ? Number(body.data.messageTimestamp) : Date.now() / 1000;
        await fechar({ tipo: 'aguardar', motivo: motivoLid, proximaEm: proximaBuscaDoLid(tsMensagem, Date.now()) });
        if (entrada.guardado && eventoId && lidRemetente && ownerWebhookSecret) {
          EdgeRuntime.waitUntil(buscarNumeroDoLid(supabase, {
            tenantId: tenantDaEntrada, eventId: eventoId, lid: lidRemetente, corpo: corpoParaGuardar(body),
            urlDoWebhook: `${supabaseUrl}/functions/v1/evolution-webhook`, segredo: ownerWebhookSecret,
          }));
        }
      } else {
        await fechar(motivoLid === 'lid_erro_busca' ? { tipo: 'retentar', motivo: motivoLid } : { tipo: 'processado', motivo });
      }
      return responder({ status: motivo }, 200);
    }

    // ========================================================================
    // GUARDA 2 — LISTA DE TESTE. Opt-in, DESLIGADA por padrao.
    // ========================================================================
    // Copia de `zapi-webhook:307-324`, incluindo a normalizacao dos DOIS lados: a
    // lista e digitada por humano e `m.from` chega normalizado do parser, entao
    // uma entrada de 12 digitos deixaria de casar em silencio. Falha ABERTA de
    // proposito: qualquer valor que nao seja array utilizavel processa tudo —
    // config malformada nao pode parar o lead de um cliente real.
    //
    // Depende da GUARDA 1 ter cortado grupo antes, igual la: em payload de grupo
    // o `remoteJid` e o id do grupo, e a lista nunca casaria.
    const onlyDigits = (v: unknown) => String(v ?? '').replace(/\D/g, '');
    const paraComparar = (v: unknown) => normalizarTelefoneBR(v) ?? onlyDigits(v);
    const testList: string[] = Array.isArray(ownerTestPhones)
      ? ownerTestPhones.map(paraComparar).filter((d) => d.length > 0)
      : [];

    const messagesToProcess = testList.length === 0
      ? parsed.messages
      : parsed.messages.filter((m) => testList.includes(paraComparar(m.from)));

    if (messagesToProcess.length === 0) {
      log('log', 'Remetente fora da lista de teste', 'not_in_test_allowlist');
      await fechar({ tipo: 'processado', motivo: 'not_in_test_allowlist' });
      return responder({ status: 'not_in_test_allowlist' }, 200);
    }

    // W05 · EMPRESA ARQUIVADA: depois do segredo (passo 4), antes de qualquer
    // escrita de lead. `connection.update` e `messages.update` ja passaram acima
    // (decisao de 09/11). 200 para a Evolution nao reenviar.
    if (ownerArquivada) {
      // e87: evento ja guardado -> mesma marca do W05, com o corpo apagado.
      if (entrada.guardado) {
        await fechar({ tipo: 'descartado', motivo: TENANT_ARQUIVADO });
        log('log', 'Empresa arquivada: mensagem descartada', 'tenant_arquivado');
        return responder({ status: 'tenant_arquivado', descartadas: messagesToProcess.length }, 200);
      }
      const descartadas = await descartarEmpresaArquivada(supabase, 'evolution', ownerTenantId,
        messagesToProcess.map((m) => ({
          eventId: m.externalMessageId,
          resumo: resumoEvento(m.type, parsed.channelId, body?.data?.messageTimestamp),
        })));
      log('log', 'Empresa arquivada: mensagem descartada', 'tenant_arquivado');
      return responder({ status: 'tenant_arquivado', descartadas }, 200);
    }

    const processAfter = new Date(Date.now() + ownerGroupingDelayMs).toISOString();
    let lastMessageId: string | null = null;
    let sawError = false;
    let sawDuplicate = false;
    // e58: leitura da conversa falhou no banco → 500 no fim, para a Evolution reenviar.
    let leituraDaConversaFalhou = false;
    // e63: a mensagem nao foi gravada por erro de banco (nao 23505) → 500 no fim.
    let gravacaoFalhou = false;
    // D03/e87: desfecho por mensagem para fechar o `webhook_events` depois do laço.
    // Começa 'retentar' e só muda no fim bem-sucedido (ou na duplicata da `messages`,
    // que já está gravada) ou quando a mensagem fica parada: toda saída por erro de
    // banco fica 'retentar' sozinha. (O registro do evento é o `guardarEntrada` acima.)
    const resultadoEvento = new Map<string, Desfecho>();
    const OK: Desfecho = { tipo: 'processado', motivo: null };

    for (const m of messagesToProcess) {
      if (m.externalMessageId) resultadoEvento.set(m.externalMessageId, { tipo: 'retentar', motivo: 'processamento incompleto (ver log da function)' });

      // e87: mais de 1 h entre a hora da mensagem e agora (`atrasada.ts`).
      const atrasada = ehAtrasada(m.timestamp, Date.now());

      // Anuncio do Meta que trouxe o lead (`origem-anuncio.ts`); nulo em fromMe.
      const anuncio = origemDoAnuncio(m.raw, m.fromMe);

      // ---------------- CONTATO DA MENSAGEM ATRASADA (e87) ----------------
      // Nunca cria e nunca mexe no contato; procura o telefone em todas as formas.
      // deno-lint-ignore no-explicit-any
      let contact: any = null;
      if (atrasada) {
        const r = await contatoDaAtrasada(supabase, ownerTenantId, m.from);
        if ('erro' in r) {
          log('error', 'atrasada_contato_leitura_falhou', r.erro, m.externalMessageId);
          sawError = true;
          continue;
        }
        if ('parado' in r) {
          log('warn', 'atrasada_parada', r.parado, m.externalMessageId);
          if (m.externalMessageId) resultadoEvento.set(m.externalMessageId, { tipo: 'parado', motivo: r.parado });
          continue;
        }
        contact = r.contato;
      }

      // ---------------- CONTATO ----------------
      // Em tempo real (nao atrasada): como sempre — acha ou cria; a atrasada ja tem contato aqui.
      if (!atrasada) ({ data: contact } = await supabase
        .from('contacts')
        .select('*')
        .eq('phone_number', m.from)
        .eq('tenant_id', ownerTenantId)
        // D21: contato apagado nao conta (o numero volta a criar contato novo).
        .is('deleted_at', null)
        .maybeSingle());

      if (!contact) {
        // D32: `[NX-<code>]` de link ativo DESTE tenant -> `tracking_link`; senao `whatsapp`.
        const origem = await origemDoContatoNovo(supabase, ownerTenantId, m.content);
        const { data: newContact, error } = await supabase.from('contacts').insert({
          phone_number: m.from,
          whatsapp_id: m.waId,
          name: m.contactName,
          call_name: m.contactName?.split(' ')[0] || null,
          user_id: ownerId,
          tenant_id: ownerTenantId,
          // Canal de origem, nao provedor: 'evolution' e infraestrutura deste
          // cliente e ja vive em `nina_settings.whatsapp_provider`. O card do
          // pipeline e o relatorio de "leads por canal" perguntam de onde o
          // LEAD veio. Vocabulario fechado no banco pelo CHECK
          // `contacts_source_vocabulario` (20260910140000). Anuncio do Meta
          // vira 'meta_ads' (valor do CHECK), salvo se o link [NX-] ja casou.
          source: anuncio && origem.source === 'whatsapp' ? 'meta_ads' : origem.source,
          tracking_link_id: origem.tracking_link_id,
        }).select().single();

        if (error) {
          // 23505 e corrida resolvida a favor do outro, nao falha: duas mensagens
          // do mesmo lead novo chegam juntas e a segunda invocacao perde a
          // corrida. A unique e `(tenant_id, phone_number)` desde 20260826140000,
          // entao a linha vencedora e necessariamente deste tenant e o re-SELECT
          // escopado a acha. Ver o comentario longo em `zapi-webhook:355-380`.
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
              log('log', 'Corrida no contato resolvida — seguindo com a vencedora', '23505', m.externalMessageId);
              contact = raced;
            } else {
              log('error', '23505 no contato SEM linha vencedora neste tenant — investigar', '23505', m.externalMessageId);
              sawError = true;
              continue;
            }
          } else {
            log('error', 'contact err', codigo(error), m.externalMessageId);
            sawError = true;
            continue;
          }
        } else {
          contact = newContact;
        }
      } else if (!atrasada) {
        const upd: any = { last_activity: new Date().toISOString() };
        if (m.contactName && !contact.name) {
          upd.name = m.contactName;
          upd.call_name = m.contactName.split(' ')[0];
        }
        // Origem so quando vazia; `contacts_origem_imutavel` aceita NULL -> valor.
        if (anuncio && !contact.source) upd.source = 'meta_ads';
        await supabase.from('contacts').update(upd).eq('id', contact.id).eq('tenant_id', ownerTenantId);
      }

      // D06: o LID veio com o telefone ao lado -> grava em `whatsapp_lid`, so se
      // o contato ainda nao tem. Mensagem com telefone (sem @lid): nada.
      const erroLid = await aprenderLid(supabase, contact, lidRemetente);
      if (erroLid) log('warn', 'evolution_lid_nao_aprendido', erroLid, m.externalMessageId);

      // ---------------- CONVERSA ----------------
      // e58: a ativa mais recente do contato (nunca falha com 2+ ativas); erro de
      // banco na leitura nao cria conversa e a resposta vira 500 para a Evolution
      // reenviar (`_shared/conversa-ativa.ts`).
      // e87: a atrasada nunca cria conversa; encerrada (Ganho/Perdido, ou sem conversa
      // ativa) = `soHistorico`: a mensagem entra e para ali (sem IA, sem fila).
      // deno-lint-ignore no-explicit-any
      let conversation: any;
      let soHistorico = false;
      if (atrasada) {
        const d = await destinoDaAtrasada(supabase, ownerTenantId, contact.id);
        if ('erro' in d) {
          log('error', 'conversa_leitura_falhou', d.erro, m.externalMessageId);
          leituraDaConversaFalhou = true;
          sawError = true;
          continue;
        }
        if ('parado' in d) {
          log('warn', 'atrasada_parada', d.parado, m.externalMessageId);
          if (m.externalMessageId) resultadoEvento.set(m.externalMessageId, { tipo: 'parado', motivo: d.parado });
          continue;
        }
        conversation = d.conversa;
        soHistorico = d.soHistorico;
      } else {
        const rc = await conversaAtivaOuNova(supabase, { tenantId: ownerTenantId, contactId: contact.id, ownerId });
        if ('erro' in rc) {
          log('error', rc.erro === 'leitura_falhou' ? 'conversa_leitura_falhou' : 'conv err', rc.codigo, m.externalMessageId);
          if (rc.erro === 'leitura_falhou') leituraDaConversaFalhou = true;
          sawError = true;
          continue;
        }
        if (rc.corrida) log('log', 'corrida_na_conversa_resolvida', '23505', m.externalMessageId);
        conversation = rc.conversa;
      }

      // ---------------- MENSAGEM DO PROPRIO CELULAR (fromMe) ----------------
      // A equipe respondeu pelo celular: entra como mensagem HUMANA enviada, sem fila,
      // sem grouper, sem IA; eco do que o proprio Nexo enviou nao duplica; conversa com
      // a IA vira humana. Regras e corrida com o whatsapp-sender em `do-celular.ts`.
      if (m.fromMe) {
        const r = await gravarDoCelular(supabase, { m, tenantId: ownerTenantId, ownerId, conversationId: conversation.id });
        log(r.desfecho === 'erro' ? 'error' : 'log', 'from_me', r.codigo ? `${r.desfecho} ${r.codigo}` : r.desfecho, m.externalMessageId);
        // e63: erro de banco ao gravar (leitura do eco, fila, INSERT que nao e 23505) → 500 no
        // fim, para a Evolution reenviar; o evento fica sem `processed_at` e o unico
        // (tenant_id, whatsapp_message_id) segura a duplicata no reenvio. Handoff que falha
        // vem com a mensagem gravada (`gravada`) e segue 200.
        if (r.desfecho === 'erro') { gravacaoFalhou = true; sawError = true; continue; }
        if (r.desfecho === 'duplicata') sawDuplicate = true;
        if (r.linha) {
          lastMessageId = String(r.linha.id);
          // Midia enviada pelo celular: mesmo helper da recebida (chat-media), com os bytes
          // em memoria; na falha, base64 de volta na linha so ate 2 MB (e63, `midia-sem-base64.ts`).
          EdgeRuntime.waitUntil(guardarMidiaDaEvolution(supabase, r.linha as any, { ...(m.raw as any), provider: 'evolution', media_url: null }));
          // Áudio da equipe: a MESMA transcrição do áudio do contato, sem grouper e sem IA (e35).
          EdgeRuntime.waitUntil(transcreverAudioDoCelular(supabase, r.linha, { ...(m.raw as any), provider: 'evolution', media_url: null }));
        }
        if (m.externalMessageId) resultadoEvento.set(m.externalMessageId, OK);
        continue;
      }

      // ---------------- MENSAGEM ----------------
      // `metadata.raw` e `m.raw`, que o parser preencheu com `data` e NAO com o
      // corpo inteiro — e o que mantem o `apikey` fora desta tabela.
      // `media_url` vai nulo: com base64 ligado a Evolution nao manda URL. e63: o binario
      // NAO vai para a linha (`rawSemBase64`): video grande estourava o tempo do INSERT
      // (57014) e a mensagem se perdia. O upload usa os bytes em memoria.
      // Mensagem marcada (`resposta.ts`): `reply_to_id` da original deste tenant, ou
      // `metadata.resposta_a` quando ela nao esta no Nexo. Nunca impede o INSERT.
      const resposta = await respostaDaMensagem(supabase, ownerTenantId, m.raw);
      if (resposta?.codigo) log('warn', 'resposta_busca_falhou', resposta.codigo, m.externalMessageId);
      const mediaType = ['image', 'audio', 'video', 'document'].includes(m.type) ? m.type : null;
      const sentAt = new Date(m.timestamp * 1000).toISOString();
      const metadata = {
        provider: 'evolution', media_url: null, mime_type: m.mediaMimeType, raw: rawSemBase64(m.raw),
        ...(resposta?.respostaA ? { resposta_a: resposta.respostaA } : {}),
      };

      // e87 · ATRASADA DE CONVERSA ENCERRADA = HISTORICO. E87-C1: grava pela MESMA funcao da
      // recuperacao (`gravar_mensagens_recuperadas`, 20261126020000): os 3 gatilhos de
      // `messages` nao agem (conversa nao sobe, follow-up nao zera, sem aviso new_message),
      // created_at = hora da mensagem; sem fila, sem IA, sem mexer no negocio.
      if (soHistorico) {
        const { data: h, error: erroHist } = await supabase.rpc('gravar_mensagens_recuperadas', {
          p_tenant_id: ownerTenantId,
          p_itens: [{
            conversation_id: conversation.id, whatsapp_message_id: m.externalMessageId, type: m.type,
            content: m.content, media_type: mediaType, sent_at: sentAt, reply_to_id: resposta?.replyToId ?? null, metadata,
          }],
        });
        if (erroHist) {
          log('error', 'atrasada_so_historico_falhou', codigo(erroHist), m.externalMessageId);
          gravacaoFalhou = true;
          sawError = true;
          continue;
        }
        if (h?.recusadas) {
          // Sem id da mensagem (ou conversa fora da empresa): reenviar nao muda nada.
          log('warn', 'atrasada_parada', 'atrasada_so_historico_recusada', m.externalMessageId);
          if (m.externalMessageId) resultadoEvento.set(m.externalMessageId, { tipo: 'parado', motivo: 'atrasada_so_historico_recusada' });
          continue;
        }
        const idGravado: string | null = Array.isArray(h?.ids) && h.ids.length ? String(h.ids[0]) : null;
        if (idGravado) {
          lastMessageId = idGravado;
          EdgeRuntime.waitUntil(guardarMidiaDaEvolution(supabase,
            { id: idGravado, tenant_id: ownerTenantId, conversation_id: conversation.id, type: m.type, media_type: mediaType, metadata },
            { ...(m.raw as any), provider: 'evolution', media_url: null }));
        } else {
          sawDuplicate = true; // ja estava gravada
        }
        log('log', 'atrasada_so_historico', null, m.externalMessageId);
        if (m.externalMessageId) resultadoEvento.set(m.externalMessageId, { tipo: 'processado', motivo: 'atrasada_so_historico' });
        continue;
      }

      const { data: dbMessage, error: msgError } = await supabase.from('messages').insert({
        conversation_id: conversation.id,
        whatsapp_message_id: m.externalMessageId,
        content: m.content,
        type: m.type,
        from_type: 'user',
        status: 'sent',
        media_type: mediaType,
        user_id: ownerId,
        tenant_id: ownerTenantId,
        sent_at: sentAt,
        ...(resposta?.replyToId ? { reply_to_id: resposta.replyToId } : {}),
        metadata,
      }).select().single();

      if (msgError) {
        if (msgError.code === '23505') {
          log('log', 'dup', '23505', m.externalMessageId);
          sawDuplicate = true;
          if (m.externalMessageId) resultadoEvento.set(m.externalMessageId, OK); // já estava gravada
          continue;
        }
        log('error', 'msg err', codigo(msgError), m.externalMessageId);
        // e63: a mensagem NAO foi gravada → 500 no fim, para a Evolution reenviar (o
        // evento fica sem `processed_at`; o unico de `messages` segura a duplicata).
        gravacaoFalhou = true;
        sawError = true;
        continue;
      }

      lastMessageId = dbMessage.id;

      // ORIGEM DO ANUNCIO NO CARD. O deal nasce no INSERT do contato (trigger
      // `auto_create_deal_on_contact`, AFTER INSERT), entao ja existe aqui mesmo
      // na primeira mensagem. Falha so loga: o lead segue para a Nina.
      if (anuncio) {
        const r = await gravarOrigemNoDeal(supabase, ownerTenantId, contact.id, anuncio);
        log(r.desfecho === 'erro' ? 'error' : 'log', 'origem_anuncio', r.codigo ? `${r.desfecho} ${r.codigo}` : r.desfecho, m.externalMessageId);
      }

      // MIDIA RECEBIDA -> Storage (`chat-media`), fora do caminho da resposta. Tenant e
      // conversa saem da LINHA gravada; falha deixa `media_url` nulo e loga so o codigo.
      // e63: bytes em memoria; na falha, base64 de volta na linha so ate 2 MB (`midia-sem-base64.ts`).
      EdgeRuntime.waitUntil(guardarMidiaDaEvolution(supabase, dbMessage, { ...(m.raw as any), provider: 'evolution', media_url: null }));

      await supabase.from('conversations')
        .update({ last_message_at: new Date().toISOString() })
        .eq('id', conversation.id)
        .eq('tenant_id', ownerTenantId);

      // ---------------- TETO DA JANELA DESLIZANTE ----------------
      // Sem teto, lead mandando algo a cada 20s estica a janela para sempre e
      // NUNCA e respondido. Le a linha aberta mais velha deste telefone; se o
      // grupo passou do teto, descarrega o grupo INTEIRO. Logica e helpers sao os
      // mesmos do `zapi-webhook:510-549` — `_shared/grouping.ts` e a fonte unica.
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

      // Falha de leitura NAO descarrega: descarregar por engano parte o grupo,
      // que e o dano que o teto existe para evitar. Nao descarregar so adia.
      if (oldestOpenError) {
        log('error', 'Falha ao ler a linha aberta mais velha — teto nao avaliado', codigo(oldestOpenError), m.externalMessageId);
      }
      const pastCap = !oldestOpenError
        && isGroupPastCap(oldestOpen?.created_at, ownerGroupingDelayMs);

      await supabase
        .from('message_grouping_queue')
        .update({ process_after: pastCap ? groupingFlushIso() : processAfter })
        .eq('processed', false)
        .eq('tenant_id', ownerTenantId)
        .eq('phone_number_id', parsed.channelId)
        .filter('message_data->>from', 'eq', m.from);

      // ---------------- ENFILEIRAMENTO ----------------
      // O UNICO ponto que aciona a Nina. O resultado NAO e descartado: se este
      // insert falha, contato/conversa/mensagem existem e a IA nunca e acionada —
      // o lead fica sem resposta e o log diria sucesso. Uma retentativa cobre a
      // falha transitoria, como em `zapi-webhook:570-579`.
      //
      // `phone_number_id` recebe o NOME da instancia aqui. E metadado carregado,
      // nao chave: o `message-grouper` resolve as settings por
      // `conversation.tenant_id` (`message-grouper:155-165`), nao por este campo.
      // Conferido em 08/09/2026 antes de escrever isto.
      const queueRow = {
        whatsapp_message_id: m.externalMessageId,
        phone_number_id: parsed.channelId,
        message_id: dbMessage.id,
        tenant_id: ownerTenantId,
        // e63: o base64 so vai na fila para o AUDIO (o grouper so usa os bytes para transcrever).
        message_data: { ...((m.type === 'audio' ? m.raw : rawSemBase64(m.raw)) as any), from: m.from, type: m.type, provider: 'evolution', media_url: null },
        contacts_data: { profile: { name: m.contactName }, wa_id: m.waId },
        process_after: processAfter,
      };

      let enqueueError: any = null;
      for (let tentativa = 1; tentativa <= 2; tentativa++) {
        const { error } = await supabase.from('message_grouping_queue').insert(queueRow);
        enqueueError = error;
        if (!error) break;
        log('error', `Falha ao enfileirar — tentativa ${tentativa} de 2`, codigo(error), m.externalMessageId);
      }

      // NAO devolvemos falha para a Evolution aqui, mesmo motivo de
      // `zapi-webhook:581-586`: a linha de `messages` JA EXISTE, entao a
      // reentrega cairia no tratamento de 23505 e pularia a mensagem com
      // `continue` — nunca voltaria a este enfileiramento. 4xx/5xx aqui produz
      // reentrega infinita sem efeito.
      if (enqueueError) {
        log('error', 'Mensagem gravada mas NAO enfileirada — a Nina nao sera acionada', codigo(enqueueError), m.externalMessageId);
        sawError = true;
      } else if (m.externalMessageId) {
        resultadoEvento.set(m.externalMessageId, OK);
      }
    }

    // D03/e87: fecha cada evento desta chamada (falha aberta).
    // E87-C1: a nova tentativa so existe se o `retentar` foi GRAVADO (proxima_tentativa);
    // fechamento que falhou = nada agendado, e a resposta nao pode ser 200 por ela.
    let retentarGravado = true;
    for (const [eventId, d] of resultadoEvento) {
      const gravou = await fechar(d, eventId);
      if (d.tipo === 'retentar' && !gravou) retentarGravado = false;
    }
    const temRetentar = [...resultadoEvento.values()].some((d) => d.tipo === 'retentar');
    const novaTentativa = entrada.guardado && temRetentar && retentarGravado;

    // ---------------- DISPARO DA CADEIA ----------------
    // Identico a `zapi-webhook:656-660`: `message-grouper` com a service key. Daqui
    // para frente a cadeia e a MESMA da Z-API — grouper, orquestrador, sender.
    // Nada foi tocado depois deste ponto.
    EdgeRuntime.waitUntil(fetch(`${supabaseUrl}/functions/v1/message-grouper`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${supabaseServiceKey}` },
      body: JSON.stringify({ triggered_by: 'evolution-webhook' }),
      signal: AbortSignal.timeout(TEMPO_LIMITE.edgeMs), // 17/11, _shared/tempo-limite.ts
    // H07: codigo fixo + nome do erro; a `message` de erro de rede cita a URL.
    }).catch(err => log('error', 'falha_ao_acionar_grouper', nomeDoErro(err))));

    const outcome = sawError ? 'partial_error'
      : sawDuplicate && !lastMessageId ? 'duplicate'
      : lastMessageId ? 'processed'
      : 'no_outcome';

    // e58: a conversa nao pode ser lida (erro de banco). Nada foi criado para essa
    // mensagem e o evento dela ficou sem `processed_at`: o 500 faz a Evolution
    // reenviar o lote; o que ja entrou e pulado no reenvio (`webhook_events`).
    // e87: com o evento guardado, a nova tentativa e nossa (cron) e a resposta e 200;
    // o 500 so fica para quando nao ha copia guardada.
    if (leituraDaConversaFalhou) return responder({ status: 'conversa_leitura_falhou', nova_tentativa: novaTentativa }, novaTentativa ? 200 : 500);
    // e63: a mensagem (do lead ou do celular) nao foi gravada por erro de banco: 500 para
    // a Evolution reenviar. O que ja entrou e pulado no reenvio (`webhook_events`), e o
    // unico (tenant_id, whatsapp_message_id) transforma regravacao em duplicata.
    if (gravacaoFalhou) return responder({ status: 'gravacao_falhou', nova_tentativa: novaTentativa }, novaTentativa ? 200 : 500);
    // E87-C1: evento guardado com falha e a nova tentativa NAO gravada: 500 para a
    // Evolution reenviar (o que ja entrou e pulado; o unico de `messages` segura a duplicata).
    if (entrada.guardado && temRetentar && !novaTentativa) return responder({ status: outcome, nova_tentativa: false }, 500);

    return responder({ status: outcome, ...(novaTentativa ? { nova_tentativa: true } : {}) }, 200);

  } catch (error) {
    // H07: log com codigo fixo + nome do erro; resposta generica (mesmo 500).
    log('error', 'excecao', nomeDoErro(error));
    // e87: evento guardado -> nova tentativa pelo cron, 200. E87-C1: so se o `retentar`
    // foi gravado; senao 500, como sem copia.
    if (retentarNaExcecao && await retentarNaExcecao()) {
      return responder({ error: 'erro_interno', nova_tentativa: true }, 200);
    }
    return responder({ error: 'erro_interno' }, 500);
  }
});
