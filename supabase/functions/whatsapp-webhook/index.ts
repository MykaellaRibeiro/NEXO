import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveGroupingDelayMs, isGroupPastCap, groupingFlushIso } from "../_shared/grouping.ts";
import { normalizarTelefoneBR } from "../_shared/telefone.ts";
import { motivoIdentificadorInvalido } from "../_shared/whatsapp-provider.ts";
import { descartarEmpresaArquivada, marcarEvento, registrarEvento, resumoEvento } from "../_shared/webhook-events.ts";
import { codigoDe, ctxEntrada, logDeEntrada, nomeDoErro } from "../_shared/log-entrada.ts";
import { origemDoContatoNovo } from "../_shared/codigo-rastreio.ts";
import { codigoDaFalhaMeta, entregaDaMeta, gravarEntrega, gravarFalhaDaMeta } from "../_shared/status-entrega.ts";
import { guardarMidiaRecebida } from "../_shared/midia-recebida.ts";
import { TEMPO_LIMITE } from "../_shared/tempo-limite.ts";
import { conversaAtivaOuNova } from "../_shared/conversa-ativa.ts";
import { gravarOrigemNoDeal, origemDoReferral } from "../_shared/origem-anuncio.ts";
import { iguaisEmTempoConstante } from "./tempo-constante.ts";

declare const EdgeRuntime: {
  waitUntil(promise: Promise<any>): void;
};

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// A constante `GROUPING_DELAY_MS = 10000` saiu daqui: a janela agora e config do
// tenant (`nina_settings.grouping_delay_seconds`, default 25s), lida junto com o
// resto das settings deste canal. O fallback e o teto vivem em
// `_shared/grouping.ts`, que e a fonte unica — antes o mesmo numero estava aqui,
// no `zapi-webhook` e, divergente em 20s, no DEFAULT da coluna.

// Todas as mudancas do POST (entry[] x changes[]): a Meta pode juntar varias num POST
// so. Antes, so `entry[0].changes[0]` era lida e o resto se perdia.
// deno-lint-ignore no-explicit-any
function mudancasDoPayload(body: any): any[] {
  const entries = Array.isArray(body?.entry) ? body.entry : [];
  // deno-lint-ignore no-explicit-any
  return entries.flatMap((e: any) => (Array.isArray(e?.changes) ? e.changes : []));
}

// Os `phone_number_id` do POST, sem repetir. AINDA NAO CONFIAVEIS (o corpo nao foi
// verificado): servem so para achar QUAL segredo confere a assinatura.
// deno-lint-ignore no-explicit-any
function numerosDoPayload(body: any): string[] {
  const numeros = mudancasDoPayload(body)
    // deno-lint-ignore no-explicit-any
    .map((c: any) => c?.value?.metadata?.phone_number_id)
    .filter((n: unknown): n is string => typeof n === 'string' && n.length > 0);
  return [...new Set(numeros)];
}

/** Texto do botao que o lead tocou (Cloud API): modelo (`button.text`), botao interativo
 *  (`interactive.button_reply.title`) ou item de lista (`interactive.list_reply.title`). */
// deno-lint-ignore no-explicit-any
function textoDoBotao(message: any): string | null {
  const t = message?.button?.text ?? message?.interactive?.button_reply?.title ?? message?.interactive?.list_reply?.title;
  return typeof t === 'string' && t.trim() !== '' ? t.trim() : null;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, supabaseServiceKey);
  // H07: log do POST só com evento, provider, tenant, id da mensagem, tipo,
  // tamanho e motivo (nunca payload, telefone, nome ou objeto de erro).
  const ctx = ctxEntrada('cloud_api');
  const log = logDeEntrada('[Webhook]', ctx);

  try {
    if (req.method === 'GET') {
      const url = new URL(req.url);
      const mode = url.searchParams.get('hub.mode');
      const token = url.searchParams.get('hub.verify_token');
      const challenge = url.searchParams.get('hub.challenge');

      // ANTES: buscava `.not('whatsapp_verify_token','is',null).limit(1)`, pegava o
      // token de UM tenant qualquer e comparava. Consequencia: apresentar o token
      // de QUALQUER cliente validava o handshake, ou seja, o token do cliente A
      // autenticava a inscricao de webhook do numero do cliente B. E o
      // `|| 'webhook-verify-token'` fazia um literal versionado no repo — legivel
      // por qualquer um que veja o codigo — validar o handshake quando a tabela
      // estivesse vazia. Falha aberta.
      //
      // AGORA a direcao e invertida: nao se busca token para comparar, busca-se o
      // TENANT pelo token que a Meta mandou. Esta function nao sabe o tenant nesta
      // etapa — nao ha o que filtrar por tenant_id aqui, e por isso o conserto nao
      // e "poe .eq(tenant_id)". O token E o segredo: quem o apresenta prova que
      // detem a configuracao DAQUELE tenant, e de nenhum outro.

      // 1. Guarda antes de tocar o banco. Sem isso, um token vazio viraria
      //    `.eq('whatsapp_verify_token', '')` e casaria com um tenant que tenha
      //    salvo string vazia no campo.
      if (mode !== 'subscribe' || !token) {
        console.warn('[Webhook] Handshake recusado: mode ou hub.verify_token ausente/invalido');
        return new Response('Forbidden', { status: 403, headers: corsHeaders });
      }

      // 2. Acha o tenant PELO token.
      const { data: owner, error: ownerError } = await supabase
        .from('nina_settings')
        .select('tenant_id')
        .eq('whatsapp_verify_token', token)
        .maybeSingle();

      // 3. Ambiguidade e recusa, e recusa COM NOME. Nao existe UNIQUE em
      //    `whatsapp_verify_token`, entao dois tenants podem guardar o mesmo
      //    valor; nesse caso `.maybeSingle()` devolve erro e `data` vem nulo.
      //    Sem este ramo, isso viraria um 403 mudo indistinguivel de token errado.
      //    A UNIQUE parcial tem dono: entra na MESMA migration da unicidade de
      //    `whatsapp_phone_number_id` do Passo 5. Ela importa mais depois desta
      //    inversao, nao menos — um cliente que descubra o token do vizinho pode
      //    copia-lo para o proprio campo e derrubar a inscricao dele.
      if (ownerError) {
        // H07: so o codigo do erro de banco, nunca a `message`.
        console.error(`[Webhook] Handshake recusado: whatsapp_verify_token AMBIGUO entre tenants — codigo=${codigoDe(ownerError)}`);
        return new Response('Forbidden', { status: 403, headers: corsHeaders });
      }

      if (!owner) {
        console.warn('[Webhook] Handshake recusado: nenhum tenant tem este verify token');
        return new Response('Forbidden', { status: 403, headers: corsHeaders });
      }

      // 4. Casou. O log agora diz PARA QUEM o handshake foi feito — antes nao
      //    dizia, e era impossivel saber de qual cliente era a inscricao.
      console.log('[Webhook] Handshake validado para o tenant:', owner.tenant_id);
      return new Response(challenge, { status: 200, headers: corsHeaders });
    }

    if (req.method === 'POST') {
      // ASSINATURA OBRIGATORIA, COM O SEGREDO DA EMPRESA (API oficial, 11/11).
      // Cada cliente tem o PROPRIO app Meta, e a Meta assina o POST
      // (X-Hub-Signature-256) com o segredo DESSE app. Ordem, tudo ANTES de
      // qualquer escrita:
      //  1. corpo cru -> JSON, so para LER os phone_number_id (ainda sem confiar);
      //  2. empresa pelo numero (unico em nina_settings) -> o segredo DELA
      //     (`whatsapp_app_secret`); sem o proprio, o global `META_APP_SECRET`
      //     (app da Wolf); sem nenhum, 401 (D02: nunca aceitar sem verificar);
      //  3. HMAC do corpo cru com esse segredo; diferente -> 401.
      // Payload com numeros de empresas diferentes (ou um conhecido e outro nao)
      // e recusado: um segredo so nao autentica duas empresas. O log diz so a
      // fonte do segredo (proprio/global), nunca o valor.
      // Roda com service_role (bypassa RLS): a leitura do segredo e pelo numero.
      const rawBody = await req.text();
      ctx.tamanho = rawBody.length;
      const recusar = (etapa: string, motivo: string, status = 401, erro = 'invalid_signature') => {
        log('error', etapa, motivo);
        return new Response(JSON.stringify({ error: erro }), {
          status,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      };

      // deno-lint-ignore no-explicit-any
      let body: any;
      try {
        body = JSON.parse(rawBody);
      } catch {
        return recusar('corpo_invalido', 'json_invalido');
      }

      const numeros = numerosDoPayload(body);
      let segredoProprio: string | null = null;
      if (numeros.length > 0) {
        const { data: donos, error: erroDono } = await supabase
          .from('nina_settings')
          .select('tenant_id, whatsapp_app_secret')
          .in('whatsapp_phone_number_id', numeros);
        if (erroDono) return recusar('leitura_do_segredo_falhou', `codigo=${codigoDe(erroDono)}`, 500, 'erro_interno');
        // deno-lint-ignore no-explicit-any
        const linhas: any[] = donos ?? [];
        const empresas = new Set(linhas.map((d) => d.tenant_id));
        if (empresas.size > 1 || (linhas.length > 0 && linhas.length < numeros.length)) {
          return recusar('payload_de_empresas_diferentes', 'payload_misto', 400, 'payload_misto');
        }
        segredoProprio = linhas[0]?.whatsapp_app_secret || null;
      }
      const segredo = segredoProprio || Deno.env.get('META_APP_SECRET') || null;
      const fonte = segredoProprio ? 'proprio' : 'global';
      if (!segredo) return recusar('sem_segredo_de_assinatura', 'sem_segredo');

      const sigHeader = req.headers.get('x-hub-signature-256') || '';
      const expectedSig = sigHeader.startsWith('sha256=') ? sigHeader.slice(7) : '';
      try {
        const key = await crypto.subtle.importKey(
          'raw',
          new TextEncoder().encode(segredo),
          { name: 'HMAC', hash: 'SHA-256' },
          false,
          ['sign']
        );
        const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody));
        const computed = Array.from(new Uint8Array(mac))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
        // e67: comparacao em tempo constante (`tempo-constante.ts`), nao `!==`.
        if (!expectedSig || !iguaisEmTempoConstante(computed, expectedSig)) return recusar('assinatura_invalida', fonte);
      } catch (e) {
        log('error', 'falha_na_verificacao_da_assinatura', nomeDoErro(e));
        return new Response(JSON.stringify({ error: 'signature_verification_failed' }), {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
      log('log', 'assinatura_ok', fonte);

      // TODOS os entry[]/changes[] do POST, cada um pelo mesmo caminho de antes
      // (`tratar`). Um so: a resposta e a dele, como sempre foi.
      // deno-lint-ignore no-explicit-any
      const tratar = async (changes: any): Promise<Response> => {
        const value = changes?.value;
        ctx.evento = typeof changes?.field === 'string' ? changes.field : null;
        ctx.message_id = value?.messages?.[0]?.id ?? value?.statuses?.[0]?.id ?? null;
        ctx.tipo = value?.messages?.[0]?.type ?? (value?.statuses ? 'status' : null);
        log('log', 'recebido');

        if (!value) {
          return new Response(JSON.stringify({ status: 'ignored' }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }

        const messages = value.messages;
        const contacts = value.contacts;
        const phoneNumberId = value.metadata?.phone_number_id;

        // Resolve tenant + owner from settings
        const { data: ownerSettings } = await supabase
          .from('nina_settings')
          .select('user_id, tenant_id, whatsapp_access_token, grouping_delay_seconds, tenant:tenants(deleted_at)')
          .eq('whatsapp_phone_number_id', phoneNumberId)
          .maybeSingle();

        const ownerId = ownerSettings?.user_id || null;
        const ownerTenantId = ownerSettings?.tenant_id || null;
        // W05: empresa arquivada (`tenants.deleted_at`), lida no mesmo SELECT do numero.
        const ownerArquivada = Boolean((ownerSettings?.tenant as unknown as { deleted_at?: string | null } | null)?.deleted_at);
        // Janela de agrupamento deste tenant. Cai no fallback de
        // `_shared/grouping.ts` se a coluna nao vier utilizavel.
        const groupingDelayMs = resolveGroupingDelayMs(ownerSettings);

        ctx.tenant_id = ownerTenantId;
        if (!ownerTenantId) {
          log('error', 'sem_tenant', 'no_tenant');
          return new Response(JSON.stringify({ status: 'no_tenant' }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }

        if (value.statuses) {
          // D05: helper unico (`_shared/status-entrega.ts`) — so avanca, nunca volta,
          // e o UPDATE leva o tenant deste numero. §8 142 (a): `failed` grava a falha
          // com o codigo da Meta (131047 = fora da janela de 24h).
          for (const status of value.statuses) {
            const entrega = entregaDaMeta(status.status);
            if (entrega && status.id) await gravarEntrega(supabase, ownerTenantId, status.id, entrega);
            else if (status.status === 'failed' && status.id) await gravarFalhaDaMeta(supabase, ownerTenantId, status.id, codigoDaFalhaMeta(status));
          }
          return new Response(JSON.stringify({ status: 'processed_statuses' }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }

        // W05 · EMPRESA ARQUIVADA: depois da assinatura (acima), antes de qualquer
        // escrita de lead. Status de entrega ja passou (decisao de 09/11). A Cloud
        // API nao tem logout: e este filtro que corta a entrada. 200 para nao reenviar.
        if (ownerArquivada && messages && messages.length > 0) {
          const descartadas = await descartarEmpresaArquivada(supabase, 'cloud_api', ownerTenantId,
            messages.map((message: any) => ({
              eventId: message.id,
              resumo: resumoEvento(message.type, phoneNumberId, message.timestamp),
            })));
          log('log', 'empresa_arquivada', 'tenant_arquivado');
          return new Response(JSON.stringify({ status: 'tenant_arquivado', descartadas }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }

        if (messages && messages.length > 0) {
          const processAfter = new Date(Date.now() + groupingDelayMs).toISOString();
          // D03: resultado por mensagem para fechar o `webhook_events` depois do laço
          // (começa 'erro'; só vira 'ok' no fim bem-sucedido ou na duplicata da `messages`).
          const resultadoEvento = new Map<string, 'ok' | 'erro'>();
          // e58: leitura da conversa falhou no banco → 500 no fim, para a Meta reenviar.
          let leituraDaConversaFalhou = false;

          for (const message of messages) {
            ctx.message_id = message.id ?? null;
            ctx.tipo = message.type ?? null;
            // D03: 1 linha por mensagem do lote, antes de processar; já processada → pula.
            const decisao = await registrarEvento(supabase, {
              provider: 'cloud_api', eventId: message.id, tenantId: ownerTenantId,
              resumo: resumoEvento(message.type, phoneNumberId, message.timestamp),
            });
            if (decisao === 'ja_processado') continue;
            if (message.id) resultadoEvento.set(message.id, 'erro');

            const contactInfo = contacts?.find((c: any) => c.wa_id === message.from);
            // NORMALIZADO para virar `contacts.phone_number`, CRU para virar
            // `contacts.whatsapp_id`. Esta function le o payload da Cloud API
            // direto, sem passar pelo parser de `_shared/whatsapp-provider.ts`, e
            // por isso o conserto do nono digito precisa aparecer aqui tambem — o
            // parser sozinho cobriria so a Z-API.
            //
            // A Cloud API e justamente a que reporta numero brasileiro sem o nono
            // digito. Sem isto, a mesma pessoa que chegou pela LP como
            // `5500000000000` volta como `5500000000000`, nao casa com o contato
            // que ja existe, e abre um segundo — com segunda conversa e segundo
            // card. `?? message.from` mantem o valor cru quando nao e telefone
            // brasileiro reconhecivel.
            // GUARDA DO LID — mesma regra dos outros dois caminhos, aplicada aqui
            // porque esta function nao passa pelo parser (ver o paragrafo acima).
            // A Cloud API manda `wa_id`, que hoje e sempre telefone, e por isso
            // isto NAO deve disparar aqui: e rede, nao conserto de defeito
            // observado. Fica porque um identificador opaco chegando por este
            // caminho produziria o mesmo contato-lixo que o Z-API produziu em
            // 03/09, e o `?? message.from` da linha abaixo o deixaria passar
            // inteiro. `continue` e nao `return`: o lote pode ter outras
            // mensagens legitimas, e derrubar o lote inteiro faria a Meta
            // reentregar todas.
            const motivoRecusa = motivoIdentificadorInvalido(message.from);
            if (motivoRecusa) {
              // Mensagem DESCARTADA, contato e conversa NAO criados (H07: sem o `from`).
              log('warn', 'identificador_recusado', motivoRecusa);
              continue;
            }

            const phoneNumber = normalizarTelefoneBR(message.from) ?? message.from;
            const whatsappId = contactInfo?.wa_id || message.from;
            const contactName = contactInfo?.profile?.name || null;
            // e43: anuncio do Meta que trouxe o lead (`messages[].referral`), mesma regra
            // da Evolution (`_shared/origem-anuncio.ts`).
            const anuncio = origemDoReferral(message);

            let { data: contact } = await supabase
              .from('contacts')
              .select('*')
              .eq('phone_number', phoneNumber)
              .eq('tenant_id', ownerTenantId)
              // D21: contato apagado nao conta (o numero volta a criar contato novo).
              .is('deleted_at', null)
              .maybeSingle();

            if (!contact) {
              // D32: `[NX-<code>]` de link ativo DESTE tenant -> `tracking_link`; senao
              // `whatsapp`. O texto e o do lead (corpo ou legenda), lido do payload.
              const textoDoLead = message.text?.body ?? message.image?.caption ?? message.video?.caption ?? message.document?.caption ?? null;
              const origem = await origemDoContatoNovo(supabase, ownerTenantId, textoDoLead);
              const { data: newContact, error: contactError } = await supabase
                .from('contacts')
                .insert({
                  phone_number: phoneNumber,
                  whatsapp_id: whatsappId,
                  name: contactName,
                  call_name: contactName?.split(' ')[0] || null,
                  user_id: ownerId,
                  tenant_id: ownerTenantId,
                  // Canal, nao provedor: a Cloud API da Meta e infraestrutura, e
                  // o valor e o mesmo das outras duas pontas de WhatsApp. Lead que
                  // veio de ANUNCIO (clique para o WhatsApp, `referral` com
                  // source_type 'ad') vira 'meta_ads', salvo se o link [NX-] ja
                  // casou — mesma regra da Evolution (e43). CHECK
                  // `contacts_source_vocabulario` (20260910140000).
                  source: anuncio && origem.source === 'whatsapp' ? 'meta_ads' : origem.source,
                  tracking_link_id: origem.tracking_link_id,
                })
                .select()
                .single();

              // 23505 NAO E FALHA: E CORRIDA RESOLVIDA A FAVOR DO OUTRO.
              // Mesma correcao e mesmo raciocinio da ponta Z-API (`zapi-webhook`,
              // mesmo bloco): duas primeiras mensagens de um lead novo chegando
              // juntas faziam a segunda invocacao desistir com `continue`, perdendo
              // a mensagem enquanto o webhook devolvia sucesso.
              //
              // ATUALIZADO NO B10a, junto com o mesmo bloco do zapi-webhook: a
              // unique deixou de ser global. `contacts_phone_number_unique` virou
              // `contacts_tenant_phone_number_unique UNIQUE (tenant_id,
              // phone_number)` (migration 20260826140000), entao 23505 aqui passou
              // a ter UMA causa: colisao DENTRO deste tenant, isto e, corrida real
              // entre invocacoes do mesmo cliente. O ramo "telefone e de outro
              // tenant" ficou inalcancavel — o cliente B agora cadastra um numero
              // que o A ja tem, e a mensagem dele nao e mais descartada.
              //
              // O re-SELECT segue escopado por tenant, porque e ele que devolve a
              // linha vencedora da corrida. O que mudou e o significado de voltar
              // vazio: nao ha causa conhecida, logo e erro a investigar.
              if (contactError) {
                let racedContact: any = null;
                if (contactError.code === '23505') {
                  const { data: raced } = await supabase
                    .from('contacts')
                    .select('*')
                    .eq('phone_number', phoneNumber)
                    .eq('tenant_id', ownerTenantId)
                    // D21: contato apagado nao conta (o numero volta a criar contato novo).
                    .is('deleted_at', null)
                    .maybeSingle();
                  racedContact = raced;

                  if (!raced) {
                    // Esperado impossivel desde contacts_tenant_phone_number_unique (20260826140000).
                    log('error', 'contato_23505_sem_vencedora', '23505');
                    continue;
                  }
                  log('log', 'corrida_no_contato_resolvida', '23505');
                }

                if (!racedContact) { log('error', 'erro_no_contato', codigoDe(contactError)); continue; }
                contact = racedContact;
              } else {
                contact = newContact;
              }
            } else {
              const updates: any = { last_activity: new Date().toISOString() };
              if (contactName && !contact.name) {
                updates.name = contactName;
                updates.call_name = contactName.split(' ')[0];
              }
              // e43: origem so quando vazia; `contacts_origem_imutavel` aceita NULL -> valor.
              if (anuncio && !contact.source) updates.source = 'meta_ads';
              await supabase.from('contacts').update(updates).eq('id', contact.id).eq('tenant_id', ownerTenantId);
            }

            // e58: a ativa mais recente do contato (nunca falha com 2+ ativas); erro
            // de banco na leitura nao cria conversa e a parte responde 500 para a
            // Meta reenviar; 23505 no insert rele a vencedora (`_shared/conversa-ativa.ts`).
            const rc = await conversaAtivaOuNova(supabase, { tenantId: ownerTenantId, contactId: contact.id, ownerId });
            if ('erro' in rc) {
              log('error', rc.erro === 'leitura_falhou' ? 'conversa_leitura_falhou' : 'erro_na_conversa', rc.codigo);
              if (rc.erro === 'leitura_falhou') leituraDaConversaFalhou = true;
              continue;
            }
            if (rc.corrida) log('log', 'corrida_na_conversa_resolvida', '23505');
            const conversation = rc.conversa;

            let messageContent = '';
            let messageType = 'text';
            let mediaType: string | null = null;

            switch (message.type) {
              case 'text':
                messageContent = message.text?.body || '';
                messageType = 'text';
                break;
              case 'image':
                messageContent = message.image?.caption || '[imagem recebida]';
                messageType = 'image'; mediaType = 'image';
                break;
              case 'audio':
                messageContent = '[áudio - processando transcrição...]';
                messageType = 'audio'; mediaType = 'audio';
                break;
              case 'video':
                messageContent = message.video?.caption || '[vídeo recebido]';
                messageType = 'video'; mediaType = 'video';
                break;
              case 'document':
                messageContent = message.document?.filename || '[documento recebido]';
                messageType = 'document'; mediaType = 'document';
                break;
              // Resposta por botao: o lead TOCOU num botao, e o texto do botao e o que
              // ele disse. Sem estes dois casos entrava "[button]"/"[interactive]" e a
              // IA e a tela perdiam a resposta (fluxos com botao, ex. vindos do ManyChat).
              //   button      = resposta rapida de MODELO: `button.text`;
              //   interactive = botao (`button_reply.title`) ou lista (`list_reply.title`).
              case 'button':
                messageContent = textoDoBotao(message) ?? '[button]';
                break;
              case 'interactive':
                messageContent = textoDoBotao(message) ?? '[interactive]';
                break;
              default:
                messageContent = `[${message.type}]`;
            }

            const { data: dbMessage, error: msgError } = await supabase
              .from('messages')
              .insert({
                conversation_id: conversation.id,
                whatsapp_message_id: message.id,
                content: messageContent,
                type: messageType,
                from_type: 'user',
                status: 'sent',
                media_type: mediaType,
                user_id: ownerId,
                tenant_id: ownerTenantId,
                sent_at: new Date(parseInt(message.timestamp) * 1000).toISOString(),
                metadata: {
                  original_type: message.type,
                  media_id: message.audio?.id || message.image?.id || message.video?.id || message.document?.id || null
                }
              })
              .select()
              .single();

            if (msgError) {
              if (msgError.code === '23505') {
                if (message.id) resultadoEvento.set(message.id, 'ok'); // D03: já estava gravada
                continue;
              }
              log('error', 'erro_na_mensagem', codigoDe(msgError)); continue;
            }

            // e43: ORIGEM DO ANUNCIO NO CARD, como na Evolution. O deal nasce no INSERT
            // do contato (trigger `auto_create_deal_on_contact`); nunca sobrescreve
            // (trava no WHERE). Falha so loga: o lead segue para a Nina.
            if (anuncio) {
              const r = await gravarOrigemNoDeal(supabase, ownerTenantId, contact.id, anuncio);
              log(r.desfecho === 'erro' ? 'error' : 'log', 'origem_anuncio', r.codigo ? `${r.desfecho} ${r.codigo}` : r.desfecho);
            }

            // MIDIA RECEBIDA -> Storage (`chat-media`), fora do caminho da resposta. Tenant e
            // conversa saem da LINHA gravada; falha deixa `media_url` nulo e loga so o codigo.
            EdgeRuntime.waitUntil(guardarMidiaRecebida(supabase, dbMessage, message));

            await supabase.from('conversations')
              .update({ last_message_at: new Date().toISOString() })
              .eq('id', conversation.id)
              .eq('tenant_id', ownerTenantId);

            // TETO DA JANELA DESLIZANTE — mesma logica da ponta Z-API
            // (`zapi-webhook`, mesmo bloco). Sem teto, um lead mandando algo a cada
            // 20s estica a janela para sempre e NUNCA e respondido, e a linha fica
            // invisivel tambem para o varredor de fila. Se o grupo aberto passou do
            // teto, descarrega o grupo INTEIRO e a mensagem que acabou de chegar abre
            // grupo novo — o porque em `_shared/grouping.ts:isGroupPastCap`.
            const { data: oldestOpen, error: oldestOpenError } = await supabase
              .from('message_grouping_queue')
              .select('created_at')
              .eq('processed', false)
              .eq('tenant_id', ownerTenantId)
              .eq('phone_number_id', phoneNumberId)
              .filter('message_data->>from', 'eq', phoneNumber)
              .order('created_at', { ascending: true })
              .limit(1)
              .maybeSingle();

            // Falha de leitura NAO descarrega: descarregar por engano parte o grupo,
            // que e o dano que este teto existe para evitar; nao descarregar so adia.
            if (oldestOpenError) {
              log('error', 'teto_nao_avaliado', codigoDe(oldestOpenError));
            }
            const pastCap = !oldestOpenError
              && isGroupPastCap(oldestOpen?.created_at, groupingDelayMs);

            if (pastCap) {
              log('log', 'teto_da_janela_atingido');
            }

            await supabase
              .from('message_grouping_queue')
              .update({ process_after: pastCap ? groupingFlushIso() : processAfter })
              .eq('processed', false)
              .eq('tenant_id', ownerTenantId)
              .eq('phone_number_id', phoneNumberId)
              .filter('message_data->>from', 'eq', phoneNumber);

            // ================================================================
            // ENFILEIRAMENTO — o unico ponto que aciona a Nina
            // ================================================================
            // Mesma correcao da ponta Z-API (`zapi-webhook`, mesmo bloco), com UMA
            // diferenca que importa: esta function NAO TEM log de outcome. O
            // `zapi_webhook_log` existe so do outro lado, entao aqui nao ha log
            // para parar de mentir — ha um `console.error` que era discreto e
            // engolia 23505 sem dizer nada. Falha de enfileiramento passa a gritar
            // com o `message_id`, que e o que permite achar a mensagem orfa depois.
            //
            // NAO criei tabela de log para esta ponta: seria caminho paralelo ao
            // `zapi_webhook_log` para um caso so. Fica como pendencia registrada.
            const queueRow = {
              whatsapp_message_id: message.id,
              phone_number_id: phoneNumberId,
              message_id: dbMessage.id,
              tenant_id: ownerTenantId,
              message_data: message,
              contacts_data: contactInfo || null,
              process_after: processAfter
            };

            let enqueueError: any = null;
            for (let tentativa = 1; tentativa <= 2; tentativa++) {
              const { error } = await supabase.from('message_grouping_queue').insert(queueRow);
              enqueueError = error;
              if (!error) break;
              log('error', `falha_ao_enfileirar_tentativa_${tentativa}_de_2`, codigoDe(error));
            }

            // POR QUE NAO DEVOLVEMOS FALHA PARA A META AQUI
            // Reentrega nao conserta: a linha de `messages` JA EXISTE, e o
            // tratamento de 23505 em `:323` faria o reenvio pular a mensagem com
            // `continue` — o fluxo nunca voltaria a chegar neste enfileiramento.
            // Devolver 4xx/5xx so produz reentrega infinita sem efeito.
            //
            // A recuperacao duravel nao e aqui: "linha em `messages` sem linha
            // correspondente em `message_grouping_queue`" e classe nova de linha
            // presa, invisivel aos predicados de fila porque a linha que faltou nem
            // chegou a existir. Quem fecha e o varredor do Passo 7. Anotado em
            // `docs/fases/fase-b.md`.
            if (enqueueError) {
              // MENSAGEM GRAVADA E NAO ENFILEIRADA — a Nina nao vai ser acionada para ela.
              log('error', 'gravada_e_nao_enfileirada', codigoDe(enqueueError));
            } else if (message.id) {
              resultadoEvento.set(message.id, 'ok');
            }
          }

          // D03: fecha cada evento desta chamada (falha aberta, não muda a resposta).
          for (const [eventId, r] of resultadoEvento) {
            await marcarEvento(supabase, 'cloud_api', ownerTenantId, eventId, r === 'ok' ? null : 'processamento incompleto (ver log da function)');
          }

          EdgeRuntime.waitUntil(
            fetch(`${supabaseUrl}/functions/v1/message-grouper`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${supabaseServiceKey}`
              },
              body: JSON.stringify({ triggered_by: 'whatsapp-webhook' }),
              signal: AbortSignal.timeout(TEMPO_LIMITE.edgeMs), // 17/11, _shared/tempo-limite.ts
            }).catch(err => log('error', 'falha_ao_acionar_grouper', nomeDoErro(err)))
          );

          // e58: nada foi criado para a mensagem cuja conversa nao pode ser lida, e o
          // evento dela ficou sem `processed_at`: o 500 faz a Meta reenviar o POST.
          if (leituraDaConversaFalhou) {
            return new Response(JSON.stringify({ status: 'conversa_leitura_falhou' }), {
              status: 500,
              headers: { ...corsHeaders, 'Content-Type': 'application/json' }
            });
          }
        }

        return new Response(JSON.stringify({ status: 'processed' }), {
          status: 200,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      };

      const partes = mudancasDoPayload(body);
      if (partes.length <= 1) return await tratar(partes[0]);
      // Varias: a primeira que nao for 200 decide a resposta (a Meta reenvia o POST
      // inteiro, e o `webhook_events` pula o que ja foi processado); senao, 200 com o
      // desfecho de cada parte.
      const respostas: Response[] = [];
      for (const parte of partes) respostas.push(await tratar(parte));
      const falha = respostas.find((r) => r.status !== 200);
      if (falha) return falha;
      const desfechos = await Promise.all(
        // deno-lint-ignore no-explicit-any
        respostas.map((r) => r.json().then((j: any) => j?.status ?? null).catch(() => null)),
      );
      return new Response(JSON.stringify({ status: 'processed', partes: desfechos }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    return new Response('Method not allowed', { status: 405, headers: corsHeaders });
  } catch (error) {
    log('error', 'excecao', nomeDoErro(error));
    // H07: resposta generica (mesmo 500); nunca a `message`.
    return new Response(JSON.stringify({ error: 'erro_interno' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
