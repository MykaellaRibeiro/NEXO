import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { COLUNAS_DO_PROVEDOR, providerFromSettings } from "../_shared/whatsapp-provider.ts";
import { codigoDe, nomeDoErro } from "../_shared/log-entrada.ts";
import { falhaDoEnvio, falhaPermanenteDaMeta, motivoDoCodigoMeta } from "../_shared/status-entrega.ts";
import { motivoInconsistencia } from "./consistencia.ts";
import { BUCKET_CHAT_MEDIA, mensagemParaProvedor, VALIDADE_URL_ASSINADA_S } from "./midia.ts";
import { type MensagemDeModelo, mensagemDeModelo } from "./modelo.ts";
import { codigoDaFalha, desfechoDaFalha } from "./falha.ts";
import { argumentosDoClaim } from "./filtro.ts";
import { comRetentativaDeRede } from "./rede.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Falha que NAO deve ser retentada. Mesma classe e mesmo motivo do
// nina-orchestrator (`nina-orchestrator/index.ts:14-22`): nenhuma retentativa
// cria a `nina_settings` do tenant — so um humano configurando. Retentar 3 vezes
// com 1 e 2 minutos de espera nao muda o resultado, so atrasa o item ficar
// visivel como `failed`.
class NoRetryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoRetryError';
  }
}


serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const { requireServiceRole } = await import("../_shared/auth.ts");
  const authFail = requireServiceRole(req, corsHeaders);
  if (authFail) return authFail;

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  // `tenant_id` opcional no corpo (ver `filtro.ts`): com ele, so a fila daquele tenant.
  const filtro = argumentosDoClaim(await req.json().catch(() => null));
  if (!filtro.ok) {
    return new Response(JSON.stringify({ error: 'tenant_id_invalido' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
  const tenantDoFiltro = filtro.args.p_tenant_id;

  try {
    console.log('[Sender] Starting send process...');

    const MAX_EXECUTION_TIME = 25000; // 25 seconds
    const startTime = Date.now();
    let totalSent = 0;
    let iterations = 0;
    let semTenant = 0; // Codex R8: itens sem tenant_id (legado de antes de 15/07), nao escritos

    console.log('[Sender] Starting polling loop');

    // Cache de settings POR TENANT para evitar múltiplas queries. A chave é o
    // `tenant_id` e nada mais — ver o comentário longo na resolução, abaixo.
    const settingsCache: Record<string, any> = {};

    while (Date.now() - startTime < MAX_EXECUTION_TIME) {
      iterations++;
      console.log(`[Sender] Iteration ${iterations}, elapsed: ${Date.now() - startTime}ms`);

      // Claim batch of messages to send
      const { data: queueItems, error: claimError } = await supabase
        .rpc('claim_send_queue_batch', filtro.args);

      if (claimError) {
        console.error('[Sender] Error claiming batch: code=', codigoDe(claimError));
        throw claimError;
      }

      if (!queueItems || queueItems.length === 0) {
        console.log('[Sender] No messages ready to send, checking for scheduled messages...');
        
        // Check for messages scheduled in the next 5 seconds (do tenant do filtro, se houver)
        let upcomingQuery = supabase
          .from('send_queue')
          .select('id, scheduled_at')
          .eq('status', 'pending')
          .gte('scheduled_at', new Date().toISOString())
          .lte('scheduled_at', new Date(Date.now() + 5000).toISOString());
        if (tenantDoFiltro) upcomingQuery = upcomingQuery.eq('tenant_id', tenantDoFiltro);
        const { data: upcoming, error: upcomingError } = await upcomingQuery
          .order('scheduled_at', { ascending: true })
          .limit(1);

        if (upcomingError) {
          console.error('[Sender] Error checking upcoming messages: code=', codigoDe(upcomingError));
        }

        if (upcoming && upcoming.length > 0) {
          const scheduledAt = new Date(upcoming[0].scheduled_at).getTime();
          const now = Date.now();
          const waitTime = Math.min(
            Math.max(scheduledAt - now + 100, 0),
            5000
          );
          
          if (waitTime > 0 && (Date.now() - startTime + waitTime) < MAX_EXECUTION_TIME) {
            console.log(`[Sender] Waiting ${waitTime}ms for scheduled message at ${upcoming[0].scheduled_at}`);
            await new Promise(resolve => setTimeout(resolve, waitTime));
            continue;
          }
        }
        
        // No more messages to process
        console.log('[Sender] No more messages to process, exiting loop');
        break;
      }

      console.log(`[Sender] Processing batch of ${queueItems.length} messages`);

      for (const item of queueItems) {
        // Item legado sem tenant (a coluna send_queue.tenant_id nasceu em 15/07,
        // 20260715032122; os dois escritores de hoje, api.ts e nina-orchestrator, mandam o
        // tenant da conversa; 0 itens assim no banco em 13/11). Codex R8: NENHUMA escrita so
        // por id — nao escreve, loga o codigo e conta. Fica em `processing` (o claim nao o
        // pega de novo).
        if (!item.tenant_id) {
          semTenant++;
          console.error(JSON.stringify({ event: 'sender_fila_sem_tenant', queue_id: item.id }));
          continue;
        }

        try {
          // Buscar tenant_id + user_id da conversation para multi-tenancy
          const { data: conversation, error: convError } = await supabase
            .from('conversations')
            .select('id, user_id, tenant_id, contact_id')
            .eq('id', item.conversation_id)
            // Codex R8: o tenant do item na propria consulta (conversa de outro tenant = nao achada).
            .eq('tenant_id', item.tenant_id)
            .single();

          if (convError || !conversation) {
            console.error(`[Sender] Error fetching conversation ${item.conversation_id}: code=`, codigoDe(convError));
            throw new Error('conversa_nao_encontrada');
          }

          const tenantId = conversation.tenant_id;
          const userId = conversation.user_id;

          // ====================================================================
          // Resolucao de settings POR TENANT, e nada mais. Sem degrau legado.
          // ====================================================================
          // O QUE CAIU DAQUI, e por que este era o pior site da classe:
          //
          //   .eq('user_id', userId)  -> o degrau legado. Ele NAO conferia que o
          //     `tenant_id` da linha encontrada era o da conversa: bastava a
          //     conversa carregar um `user_id` cuja `nina_settings` vive em outro
          //     tenant para as credenciais vindas daqui serem de outro cliente.
          //     E as credenciais deste ponto nao sao lidas, sao USADAS: sao elas
          //     que `sendMessage` entrega ao provider. O resultado nao e vazamento
          //     de leitura, e a mensagem para o lead do cliente A SAINDO PELO
          //     NUMERO do cliente B — do lado de fora, a conversa do cliente A
          //     aparece no WhatsApp do cliente B, e a resposta do lead volta para
          //     a caixa dele. Este e o escritor final do fluxo; o que passa aqui
          //     nao tem camada depois para corrigir.
          //
          //   const settingsError = null;  -> variavel morta que fazia o
          //     `if (settingsError || ...)` logo abaixo nunca poder ser verdadeiro
          //     pelo lado do erro. O `error` das duas queries era descartado, que
          //     e o agravante da classe inteira: `.maybeSingle()` com varias
          //     linhas devolve ERRO e `data` nulo, e o codigo concluia "nao achei"
          //     e descia para o degrau mais frouxo em vez de falhar.
          //
          // A mensagem de erro tambem mentia: dizia `'... for tenant ' + userId`,
          // reportando um user_id no lugar do tenant.
          //
          // Isso roda com service_role, que bypassa RLS: nenhuma policy protege
          // este caminho — a unica barreira e esta logica.
          //
          // Cache por `tenantId` puro, e nao mais `tenantId || userId`: chave que
          // aceitava user_id fazia duas conversas de tenants diferentes com o
          // mesmo user_id legado compartilharem a MESMA entrada de cache, ou seja,
          // o vazamento reaparecia pelo cache mesmo com a query certa.
          // As tres colunas de Evolution entraram em 08/09/2026. A lista e FIXA
          // (nao `*`) de proposito — ver o comentario de `api.ts:1585` sobre `*`
          // nesta tabela —, e por isso provider novo exige somar coluna AQUI:
          // sem isto `providerFromSettings` recebia os tres campos `undefined` e
          // lancava "Evolution not configured", com o item indo para `failed`.
          // Esta leitura e a que ja filtra por `tenant_id` logo abaixo, e roda
          // com service_role (bypassa RLS): o filtro dela e a unica tranca.
          // `tenant:tenants(is_qa)` (B1.8): o provider 'stub' so e aceito com
          // is_qa true. Embed pela FK da linha ja filtrada por tenant_id.
          // + a WABA: o envio de modelo (modelo.ts) le o modelo aprovado nela. Nao e segredo.
          const cols = `${COLUNAS_DO_PROVEDOR}, whatsapp_business_account_id`;

          if (!tenantId) {
            // NoRetryError: conversa sem tenant e conversa orfa (o whatsapp-webhook
            // cria assim quando nao acha o tenant pelo phone_number_id). Nenhuma
            // retentativa preenche o tenant de uma conversa que ja existe.
            // So o codigo (lista fixa de falha.ts): o motivo vai para a fila e para a tela.
            throw new NoRetryError('conversa_sem_tenant');
          }

          // Fila consistente com a conversa, antes de ler credenciais e enviar.
          let message: { conversation_id: string } | null = null;
          if (item.message_id) {
            const { data: msgData, error: msgReadError } = await supabase
              .from('messages')
              .select('conversation_id')
              .eq('id', item.message_id)
              .eq('tenant_id', tenantId)
              .maybeSingle();
            if (msgReadError) throw msgReadError;
            message = msgData;
          }
          const motivo = motivoInconsistencia(item, conversation, message);
          if (motivo) {
            console.error(JSON.stringify({
              event: 'sender_fila_inconsistente',
              motivo,
              queue_id: item.id,
              queue_tenant_id: item.tenant_id,
              conversation_id: conversation.id,
              conversation_tenant_id: tenantId,
              contact_id: item.contact_id,
              message_id: item.message_id ?? null,
            }));
            throw new NoRetryError('fila_inconsistente');
          }

          let settings = settingsCache[tenantId];
          if (!settings) {
            const { data: settingsData, error: settingsError } = await supabase
              .from('nina_settings')
              .select(cols)
              .eq('tenant_id', tenantId)
              .maybeSingle();

            // `error` conferido de verdade, e separado de "nao achei": erro de
            // PostgREST (inclusive duas linhas para o mesmo tenant) e falha de
            // leitura, nao ausencia de configuracao.
            if (settingsError) {
              // So o codigo: a `.message` do PostgREST nao vai para a fila nem para a tela.
              console.error('[Sender] Error reading nina_settings: code=', codigoDe(settingsError));
              throw new NoRetryError('sem_configuracao');
            }
            if (!settingsData) {
              throw new NoRetryError('sem_configuracao');
            }
            settings = settingsData;
            settingsCache[tenantId] = settings;
          }


          await sendMessage(supabase, settings, item, tenantId);

          // Mark as completed
          await supabase
            .from('send_queue')
            .update({
              status: 'completed',
              sent_at: new Date().toISOString()
            })
            .eq('id', item.id)
            .eq('tenant_id', item.tenant_id);
          
          totalSent++;
          console.log(`[Sender] Successfully sent message ${item.id} (${totalSent} total)`);
        } catch (error) {
          // So CODIGO de lista fixa (falha.ts) na fila e na mensagem, nunca a `.message` do
          // storage, do PostgREST ou do provedor (ecoam numero, texto e valor de coluna).
          // Erro da Meta: o motivo do codigo ou `meta_<codigo>` (§8 142 a).
          const codigo = codigoDaFalha(error, motivoDoCodigoMeta);
          // H07 (§8 item 84): no log, so o nome.
          console.error(`[Sender] Error sending item ${item.id}:`, nomeDoErro(error), `code=${codigoDe(error)}`);
          
          // Mark as failed with retry — exceto quando a falha nao e transitoria.
          // Mesma decisao do nina-orchestrator (`:288-297`): `pending` neste
          // projeto nao significa "volta em 30s", porque o varredor de fila do
          // Passo 7 ainda nao existe — a fila so e relida quando alguem invoca
          // esta function de novo. Item de envio que espera trafego alheio e
          // mensagem que o lead nunca recebe, sem ninguem ver. `failed` na hora e
          // visivel e nao promete o que nao acontece.
          // Codigo permanente da Meta (131047 fora da janela de 24h etc.) tambem falha na hora.
          const desfecho = desfechoDaFalha(item.retry_count, error instanceof NoRetryError || falhaPermanenteDaMeta(error), Date.now());

          await supabase
            .from('send_queue')
            .update({ ...desfecho.fila, error_message: codigo })
            .eq('id', item.id)
            .eq('tenant_id', item.tenant_id);

          // A mensagem ligada termina junto (ver `falha.ts`). service_role: o
          // filtro por `tenant_id` do item e a tranca — em `fila_inconsistente`
          // a message pode ser de outro tenant, e ai nada casa e nada muda.
          // O motivo vai em `metadata.erro_envio` para a tela mostrar; erro da Meta leva o
          // código (`erro_codigo`) e 131047 vira 'fora_da_janela_24h' (§8 142 a).
          if (desfecho.mensagemFalhou && item.message_id) {
            const { data: msg } = await supabase
              .from('messages')
              .select('metadata')
              .eq('id', item.message_id)
              .eq('tenant_id', item.tenant_id)
              .maybeSingle();
            if (msg) {
              const { error: msgFailError } = await supabase
                .from('messages')
                .update({ status: 'failed', metadata: { ...(msg.metadata ?? {}), ...falhaDoEnvio(error, codigo) } })
                .eq('id', item.message_id)
                .eq('tenant_id', item.tenant_id);
              if (msgFailError) console.error('[Sender] Error marking message failed: code=', codigoDe(msgFailError));
            }
          }
        }
      }
    }

    const executionTime = Date.now() - startTime;
    if (semTenant) console.error(JSON.stringify({ event: 'sender_fila_sem_tenant_total', n: semTenant }));
    console.log(`[Sender] Completed: sent ${totalSent} messages in ${iterations} iterations (${executionTime}ms)`);

    return new Response(JSON.stringify({ 
      sent: totalSent,
      sem_tenant: semTenant,
      iterations,
      executionTime 
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });

  } catch (error) {
    console.error('[Sender] Error:', nomeDoErro(error), `code=${codigoDe(error)}`);
    // Codex R7: resposta fixa (codigo da lista do send-human-message), nunca Error.message.
    return new Response(JSON.stringify({ error: 'erro_interno' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});

async function sendMessage(supabase: any, settings: any, queueItem: any, tenantId: string) {
  console.log(`[Sender] Sending message: ${queueItem.id}`);

  // Get contact phone number
  const { data: contact } = await supabase
    .from('contacts')
    .select('phone_number, whatsapp_id, deleted_at')
    .eq('id', queueItem.contact_id)
    .eq('tenant_id', tenantId)
    .maybeSingle();

  if (!contact) {
    throw new Error('contato_nao_encontrado');
  }
  // D21: contato apagado (`delete_contact`) nao recebe mais nada. Sem retentar:
  // a fila vai a `failed` com o motivo e a mensagem ligada tambem (`falha.ts`).
  if (contact.deleted_at) {
    throw new NoRetryError('contato_apagado');
  }

  const recipient = contact.whatsapp_id || contact.phone_number;

  // Modelo (template) da API oficial: le o modelo aprovado na Graph e monta o texto final aqui
  // (modelo.ts). Recusa (fora da cloud_api, nao aprovado, variaveis) nao e retentada.
  let doModelo: { msg: MensagemDeModelo; textoFinal: string } | null = null;
  if (queueItem.message_type === 'template') {
    const r = await mensagemDeModelo(queueItem, recipient, settings);
    if ('motivo' in r) {
      console.error(JSON.stringify({ event: `sender_${r.motivo}`, queue_id: queueItem.id, queue_tenant_id: queueItem.tenant_id }));
      throw new NoRetryError(r.motivo);
    }
    doModelo = r;
  }

  // Caminho do `chat-media` vira URL assinada aqui; caminho de outro tenant ou
  // acima do teto do tipo falha sem retentar (ver `midia.ts`). service_role
  // le e assina qualquer objeto do bucket: a conferencia da 1a pasta, feita
  // antes das duas chamadas abaixo, e a unica tranca.
  const montado = doModelo ? { msg: doModelo.msg } : await mensagemParaProvedor(queueItem, recipient, {
    tamanho: async (caminho) => {
      // `size` do metadata do storage.objects, pela listagem da pasta do
      // proprio tenant (<tenant>/<conversa>) com o nome exato do arquivo.
      const corte = caminho.lastIndexOf('/');
      const nome = caminho.slice(corte + 1);
      const { data, error } = await supabase.storage
        .from(BUCKET_CHAT_MEDIA)
        .list(caminho.slice(0, corte), { search: nome, limit: 100 });
      const bytes = Number(data?.find((o: any) => o.name === nome)?.metadata?.size);
      if (error || !Number.isFinite(bytes)) {
        // So o codigo: a `.message` do storage nao vai para a fila nem para a tela.
        throw new Error('midia_nao_encontrada');
      }
      return bytes;
    },
    assinar: async (caminho) => {
      const { data, error } = await supabase.storage
        .from(BUCKET_CHAT_MEDIA)
        .createSignedUrl(caminho, VALIDADE_URL_ASSINADA_S);
      if (error || !data?.signedUrl) {
        throw new Error('midia_url_falhou');
      }
      return data.signedUrl;
    },
  });
  if ('motivo' in montado) {
    console.error(JSON.stringify({
      event: `sender_${montado.motivo}`,
      queue_id: queueItem.id,
      queue_tenant_id: queueItem.tenant_id,
      // Codex R8: o caminho da midia nao vai para o log (traz tenant/conversa de outro).
      tem_midia: !!queueItem.media_url,
    }));
    throw new NoRetryError(montado.motivo);
  }

  const provider = providerFromSettings(settings);

  // H07 (§8 item 84): sem o destino (telefone do lead) no log.
  console.log(`[Sender] Sending via ${provider.kind}, type=${montado.msg.type}, queue=${queueItem.id}`);

  // Falha de DNS/rede ate o provedor: 2 tentativas imediatas antes de devolver
  // o item a fila (ver `rede.ts`).
  const sendResult = await comRetentativaDeRede(() => provider.sendMessage(montado.msg as any));
  // Normalize: empty string breaks the unique index (WHERE ... IS NOT NULL)
  const whatsappMessageId = sendResult?.messageId && sendResult.messageId.length > 0
    ? sendResult.messageId
    : null;

  console.log('[Sender] Message sent, WA ID:', whatsappMessageId);


  // Update or create message record in database
  if (queueItem.message_id) {
    // UPDATE existing message (for human messages)
    console.log('[Sender] Updating existing message:', queueItem.message_id);
    const { error: msgError } = await supabase
      .from('messages')
      .update({
        whatsapp_message_id: whatsappMessageId,
        status: 'sent',
        sent_at: new Date().toISOString(),
        // Modelo: a mensagem guarda o texto FINAL montado aqui (o da tela era previa).
        ...(doModelo ? { content: doModelo.textoFinal } : {}),
      })
      .eq('id', queueItem.message_id)
      .eq('tenant_id', tenantId);

    if (msgError) {
      console.error('[Sender] Error updating message record: code=', codigoDe(msgError));
      // Don't throw - message was sent successfully
    }
  } else {
    // INSERT new message (for Nina messages)
    console.log('[Sender] Creating new message record');
    const { data: conv } = await supabase
      .from('conversations')
      .select('user_id, tenant_id')
      .eq('id', queueItem.conversation_id)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    const { error: msgError } = await supabase
      .from('messages')
      .insert({
        conversation_id: queueItem.conversation_id,
        user_id: conv?.user_id ?? queueItem.user_id ?? null,
        tenant_id: conv?.tenant_id ?? queueItem.tenant_id ?? null,
        whatsapp_message_id: whatsappMessageId,
        content: doModelo ? doModelo.textoFinal : queueItem.content,
        // `messages.type` e o enum message_type (sem 'template'): modelo e texto.
        type: doModelo ? 'text' : queueItem.message_type,
        from_type: queueItem.from_type,
        status: 'sent',
        media_url: queueItem.media_url || null,
        sent_at: new Date().toISOString(),
        metadata: queueItem.metadata || {}
      });

    if (msgError) {
      console.error('[Sender] Error creating message record: code=', codigoDe(msgError));
      // Don't throw - message was sent successfully
    }
  }

  // Update conversation last_message_at
  await supabase
    .from('conversations')
    .update({ last_message_at: new Date().toISOString() })
    .eq('id', queueItem.conversation_id)
    .eq('tenant_id', tenantId);
}
