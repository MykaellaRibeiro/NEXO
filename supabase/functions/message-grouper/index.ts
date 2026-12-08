import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { codigoDe, ctxEntrada, logDeEntrada, nomeDoErro } from "../_shared/log-entrada.ts";
import { COLUNAS_DO_PROVEDOR } from "../_shared/whatsapp-provider.ts";
// A escada de bytes da midia (base64 da Evolution -> key.id -> URL da Z-API -> media_id
// da Meta) mora em _shared/midia-recebida.ts, a mesma que os webhooks usam para subir
// a midia ao Storage.
import { buscarBytesDaMidia } from "../_shared/midia-recebida.ts";
import { assumirComIaDesligada } from "./ia-desligada.ts";
import { TEMPO_LIMITE } from "../_shared/tempo-limite.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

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
  // H07: o que fala de um grupo sai pelo `log` (tenant, id da mensagem, tipo,
  // tamanho do texto combinado e motivo), nunca o telefone, o nome nem o texto.
  const ctx = ctxEntrada(null);
  const log = logDeEntrada('[MessageGrouper]', ctx);

  try {
    console.log('[MessageGrouper] Starting message grouping...');

    // REIVINDICA E DEVOLVE NUMA OPERACAO SO.
    //
    // Eram DUAS: um SELECT por `.eq('processed', false).lte('process_after', ...)`
    // e, trinta linhas depois, um UPDATE por `.in('id', readyIds)` — que nem
    // repetia `processed = false`. Entre as duas cabia uma invocacao inteira, e
    // elas chegam juntas de proposito: os quatro chamadores (whatsapp-webhook:531,
    // zapi-webhook:675, evolution-webhook:464, gravar-lead:639) mais a
    // auto-reinvocacao daqui (`scheduleNextProcessing`) convergem no instante em
    // que o `process_after` vence. Dois isolates liam as MESMAS linhas e os dois
    // seguiam ate o insert em `nina_processing_queue` (:275). Era isso que
    // enchia a fila de itens com `context_data` identico criados com menos de 1ms
    // de diferenca — uma resposta ao lead por invocacao, dez no pior caso medido.
    //
    // POR QUE UPDATE BLOQUEANTE E NAO `FOR UPDATE SKIP LOCKED`: os dois sao
    // atomicos, mas SKIP LOCKED tranca linha a linha, e dois claimers varrendo na
    // mesma ordem se intercalam — tx1 tranca a linha 1, tx2 pula e tranca a 2, tx1
    // pula a 2. O GRUPO SE PARTE EM DOIS: duas metades viram dois itens na fila, o
    // lead recebe duas respostas, e o sintoma fica PIOR de diagnosticar porque o
    // `context_data` deixa de ser identico. Aqui o perdedor bloqueia ate o commit
    // do vencedor, reavalia `processed = false` contra a versao nova e volta com
    // ZERO linhas. Grupo inteiro ou nada — que e o contrato que o agrupamento
    // precisa.
    //
    // O `.select()` no fim E o RETURNING: daqui para baixo so se processa o que
    // voltou dele.
    const { data: claimed, error: fetchError } = await supabase
      .from('message_grouping_queue')
      .update({ processed: true })
      .eq('processed', false)
      .lte('process_after', new Date().toISOString())
      .select('*');

    if (fetchError) {
      log('error', 'falha_ao_reivindicar', codigoDe(fetchError));
      throw fetchError;
    }

    // Ordem cronologica, que o RETURNING nao garante. Ela nao e cosmetica: e a
    // ordem em que `combineMessages` concatena os fragmentos (`contentParts.join`),
    // ou seja a ordem em que a Nina le o que o lead escreveu.
    const readyMessages = (claimed ?? []).sort(
      (a: any, b: any) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );

    if (readyMessages.length === 0) {
      console.log('[MessageGrouper] No messages claimed (nothing ready, or outra invocacao levou o lote)');
      
      // Check if there are pending messages with future process_after and schedule re-invocation
      await scheduleNextProcessing(supabase, supabaseUrl, supabaseServiceKey);
      
      return new Response(JSON.stringify({ processed: 0, groups: 0 }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // "claimed", nao "found": estas linhas ja estao marcadas `processed` e sao
    // desta invocacao. Nenhuma outra as vera.
    console.log(`[MessageGrouper] Claimed ${readyMessages.length} messages`);

    // Group messages by phone number
    const grouped: Record<string, typeof readyMessages> = {};
    for (const msg of readyMessages) {
      const phone = msg.message_data?.from;
      if (!phone) continue;
      if (!grouped[phone]) grouped[phone] = [];
      grouped[phone].push(msg);
    }

    const groupCount = Object.keys(grouped).length;
    console.log(`[MessageGrouper] Grouped into ${groupCount} phone numbers`);

    let processedCount = 0;

    // Process each group
    for (const [, messages] of Object.entries(grouped)) {
      ctx.provider = messages[0].message_data?.provider ?? null;
      ctx.tenant_id = messages[0].tenant_id ?? null;
      ctx.message_id = messages[messages.length - 1].message_id ?? null;
      ctx.tipo = messages[messages.length - 1].message_data?.type ?? null;
      ctx.tamanho = null;
      try {
        log('log', 'grupo', `mensagens=${messages.length}`);

        // Get the phone_number_id (channel id) from the first message
        const phoneNumberId = messages[0].phone_number_id;

        // Get all message_ids from the queue entries
        const messageIds = messages.map(m => m.message_id).filter(Boolean);

        if (messageIds.length === 0) {
          log('log', 'grupo_sem_message_id');
          continue;
        }

        // Fetch the actual messages from the database
        const { data: dbMessages, error: dbMsgError } = await supabase
          .from('messages')
          .select('*')
          .in('id', messageIds)
          .order('sent_at', { ascending: true });

        if (dbMsgError || !dbMessages || dbMessages.length === 0) {
          log('error', 'falha_ao_ler_mensagens', dbMsgError ? codigoDe(dbMsgError) : 'sem_linhas');
          continue;
        }

        // Get the last message's conversation for context
        const lastDbMessage = dbMessages[dbMessages.length - 1];
        const conversationId = lastDbMessage.conversation_id;

        // Get conversation details (includes tenant user_id)
        const { data: conversation } = await supabase
          .from('conversations')
          .select('*, contacts(*)')
          .eq('id', conversationId)
          .single();

        if (!conversation) {
          console.error('[MessageGrouper] Conversation not found:', conversationId);
          continue;
        }

        // Resolve tenant settings by tenant_id first, then legacy user_id.
        //
        // O TERCEIRO DEGRAU FOI REMOVIDO, e o que ele fazia era:
        //   .or(`whatsapp_phone_number_id.eq.${phoneNumberId},zapi_instance_id.eq.${phoneNumberId}`)
        // Duas coisas erradas na mesma linha.
        //
        // (1) INJECAO NA LINGUAGEM DE CONSULTA, nao curinga. O `.or()` do
        //     PostgREST recebe uma STRING de filtro e nao tem forma
        //     parametrizada; `phoneNumberId` vem do payload do webhook (:80,
        //     gravado cru pelas duas pontas) e uma virgula no valor acrescenta
        //     termo ao filtro. `"x,id.eq.<uuid>"` virava
        //     `whatsapp_phone_number_id.eq.x,id.eq.<uuid>,...` e trazia a linha
        //     de OUTRO tenant — com os cinco tokens, porque o select era `*`.
        //
        // (2) SEM FILTRO DE TENANT, o valor bem-formado ja bastava: os
        //     identificadores de canal sao unicos GLOBALMENTE
        //     (20260820130000:66-72), entao mandar o id de canal do vizinho
        //     resolvia a configuracao do vizinho sem injecao nenhuma.
        //
        // POR QUE APAGAR E NAO FILTRAR: este degrau so era alcancado com
        // `conversation.tenant_id` nulo, e o unico tenant que se poderia filtrar
        // e esse mesmo — o filtro o tornaria identico ao degrau 1. E ele ja nao
        // era alcancavel: as duas pontas PARAM com `no_tenant` antes de
        // enfileirar (whatsapp-webhook:177-183, zapi-webhook:124-131), entao
        // nenhuma linha entra na fila sem tenant. Sobrava so linha antiga, de
        // antes daquelas guardas — e para ela o certo e nao achar settings, nao
        // achar as de um estranho.
        //
        // NAO ACHAR AGORA E FALHA, e ela aparece: `ownerSettings` fica null e o
        // unico consumidor (o console.error de audio em combineMessages) diz que
        // nao resolveu, em vez de afirmar um provider que ninguem confirmou.
        // Nada mais neste arquivo le `ownerSettings` — o enfileiramento para a
        // Nina usa `conversation.tenant_id` (:207), nunca esta variavel.
        //
        // O degrau legado `user_id` logo abaixo NAO faz parte desta remocao: e o
        // B9c, passo proprio.
        // §8 item 86: service_role le so o que `providerFromSettings` usa.
        let ownerSettings: any = null;
        // Passo 3 (IA desligada): `is_active` da empresa DA CONVERSA, no mesmo SELECT.
        let iaDesligada = false;
        if (conversation.tenant_id) {
          const { data } = await supabase
            .from('nina_settings')
            .select(`${COLUNAS_DO_PROVEDOR}, is_active`)
            .eq('tenant_id', conversation.tenant_id)
            .maybeSingle();
          ownerSettings = data;
          iaDesligada = data?.is_active === false;
        }
        if (!ownerSettings && conversation.user_id) {
          const { data } = await supabase
            .from('nina_settings')
            .select(COLUNAS_DO_PROVEDOR)
            .eq('user_id', conversation.user_id)
            .maybeSingle();
          ownerSettings = data;
        }

        // Junta o conteudo das mensagens do grupo. Audio E TRANSCRITO aqui
        // (Grok STT); falha de transcricao vira placeholder e nao para o grupo.
        const combinedContent = await combineMessages(
          supabase,
          messages,
          dbMessages,
          ownerSettings,
          conversation.tenant_id
        );

        ctx.tamanho = combinedContent.length;
        log('log', 'conteudo_combinado');

        // Update the last message with combined content if multiple messages
        // §8 120: o `content` desta linha (a ultima mensagem REAL do grupo) vira a
        // juncao e o texto que o lead mandou nela se perdia da linha. Fica em
        // `metadata.texto_original`. Se a linha ja tem um (grupo reprocessado), ele
        // e mantido: o `content` lido ja seria a juncao.
        if (dbMessages.length > 1) {
          await supabase
            .from('messages')
            .update({
              content: combinedContent,
              metadata: {
                ...lastDbMessage.metadata,
                texto_original: lastDbMessage.metadata?.texto_original ?? lastDbMessage.content,
                grouped_messages: messageIds,
                message_count: messageIds.length
              }
            })
            .eq('id', lastDbMessage.id);
          
          console.log(`[MessageGrouper] Updated last message with combined content`);
        } else if (dbMessages[0].type === 'audio' && combinedContent !== dbMessages[0].content) {
          // Audio sozinho: grava o que combineMessages resolveu — a transcricao,
          // ou o placeholder da falha — no lugar do placeholder de "processando".
          // `combineMessages` ja gravou o mesmo valor na propria mensagem; este
          // update segue aqui porque e ele que cobre o caso de o conteudo do
          // grupo divergir da mensagem unica, e reescrever o mesmo texto e
          // barato. NAO transcreve nada por si: aqui nao ha chamada de rede.
          await supabase
            .from('messages')
            .update({ content: combinedContent })
            .eq('id', dbMessages[0].id);

          console.log(`[MessageGrouper] Conteudo da mensagem de audio gravado`);
        }

        // IA da empresa DESLIGADA: a conversa vai para a equipe ('human' + responsável
        // pela `atribuir_vendedor`), ver ia-desligada.ts. Falha aqui não derruba o grupo:
        // a conversa segue como estava (se continuar 'nina', o orquestrador só fecha o item).
        if (iaDesligada) {
          try {
            const origem = await assumirComIaDesligada(supabase, conversation);
            log('log', 'ia_desligada', `origem=${origem}`);
          } catch (erro) {
            log('error', 'ia_desligada_falhou', codigoDe(erro));
          }
        }

        // If conversation is handled by Nina, queue for AI processing
        if (conversation.status === 'nina') {
          // GUARD DE DUPLICATA — duas coisas erradas nele, e as duas contavam.
          //
          // (1) O ERRO ERA DESCARTADO NA DESESTRUTURACAO. `.maybeSingle()` sobre
          //     DUAS linhas ou mais nao devolve linha nenhuma: o PostgREST
          //     responde erro (PGRST116) e `data` vem null. Como so `data` era
          //     lido, o guard concluia "nao tem nada na fila" EXATAMENTE no caso
          //     em que ja havia duas — a partir da primeira duplicata ele parava
          //     de barrar qualquer coisa. E o degrau que leva de 2 para as 10
          //     respostas que o lead recebeu. `count` com `head` nao tem esse
          //     buraco: contar 2 e uma resposta valida, nao um erro.
          //
          // (2) LER E DEPOIS INSERIR NAO E ATOMICO, e nenhuma reescrita deste
          //     bloco torna. Quem fecha de vez e o UNIQUE em
          //     `nina_processing_queue(message_id)`, tratado como "ja enfileirado"
          //     logo abaixo. Com a trava do claim (:50-67) duas invocacoes ja nao
          //     pegam o mesmo grupo, entao este guard virou terceira camada — e e
          //     bom que continue barato: ele poupa o insert no caso comum.
          const { count: jaNaFila, error: existingError } = await supabase
            .from('nina_processing_queue')
            .select('id', { count: 'exact', head: true })
            .eq('message_id', lastDbMessage.id);

          if (existingError) {
            // Falhou a leitura: nao da para AFIRMAR que nao esta na fila. Pular
            // arriscaria o lead sem resposta; seguir arrisca duplicata — e so
            // este segundo risco e recuperavel, porque o UNIQUE devolve 23505 e o
            // insert para sozinho. Entao segue, e quem decide e o banco.
            // Seguindo para o insert: o UNIQUE decide.
            log('error', 'falha_ao_checar_fila_da_nina', codigoDe(existingError));
          }

          if (!existingError && (jaNaFila ?? 0) > 0) {
            console.log('[MessageGrouper] Message already in Nina queue, skipping');
          } else {
            const { error: ninaQueueError } = await supabase
              .from('nina_processing_queue')
              .insert({
                message_id: lastDbMessage.id,
                conversation_id: conversationId,
                contact_id: conversation.contact_id,
                tenant_id: conversation.tenant_id,
                priority: 1,
                context_data: {
                  phone_number_id: phoneNumberId,
                  contact_name: conversation.contacts?.name || conversation.contacts?.call_name,
                  message_type: lastDbMessage.type,
                  grouped_count: messageIds.length,
                  combined_content: combinedContent
                }
              });

            // 23505 = violacao do UNIQUE(message_id). NAO E ERRO: e outra
            // invocacao tendo enfileirado este mesmo grupo entre a checagem acima
            // e este insert, e o banco recusando a duplicata — o mecanismo
            // fazendo o que existe para fazer. Por isso `console.log` e nao
            // `console.error`: barulho aqui manda alguem procurar defeito
            // justamente onde o sistema se protegeu. E NAO dispara o orquestrador:
            // quem inseriu de fato ja disparou.
            if (ninaQueueError?.code === '23505') {
              console.log(
                '[MessageGrouper] Grupo ja enfileirado por outra invocacao (unique message_id) — nada a fazer.',
                'message_id:', lastDbMessage.id,
              );
            } else if (ninaQueueError) {
              log('error', 'falha_ao_enfileirar_para_a_nina', codigoDe(ninaQueueError));
            } else {
              console.log('[MessageGrouper] Message queued for Nina processing');
              
              // Trigger nina-orchestrator
              fetch(`${supabaseUrl}/functions/v1/nina-orchestrator`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'Authorization': `Bearer ${supabaseServiceKey}`
                },
                body: JSON.stringify({ triggered_by: 'message-grouper' }),
                signal: AbortSignal.timeout(TEMPO_LIMITE.edgeMs), // 17/11, _shared/tempo-limite.ts
              }).catch(err => log('error', 'falha_ao_acionar_orquestrador', nomeDoErro(err)));
            }
          }
        }

        processedCount += messages.length;
        log('log', 'grupo_processado');

      } catch (groupError) {
        log('error', 'falha_no_grupo', nomeDoErro(groupError));
      }
    }

    console.log(`[MessageGrouper] Completed. Processed ${processedCount} messages in ${groupCount} groups`);

    // Check if there are more pending messages and schedule re-invocation
    await scheduleNextProcessing(supabase, supabaseUrl, supabaseServiceKey);

    return new Response(JSON.stringify({ 
      processed: processedCount, 
      groups: groupCount 
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });

  } catch (error) {
    log('error', 'excecao', codigoDe(error) !== 'sem_codigo' ? codigoDe(error) : nomeDoErro(error));
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});

// PLACEHOLDERS DE AUDIO — sao TRES textos distintos, e a distincao e o produto:
// quem le o chat precisa saber, sem abrir log, se o secret nao esta setado ou se
// deu erro. Um texto so para os dois casos manda a pessoa errada mexer.
//
//   PLACEHOLDER_ENTRADA  gravado pelas pontas de webhook, significa "ainda nao
//                        passou pelo grouper" (whatsapp-webhook:387,
//                        whatsapp-provider:506,651). Nunca chega a IA.
//   PLACEHOLDER_SEM_STT  o secret XAI_API_KEY nao esta no ambiente. Nao e erro,
//                        e configuracao que falta — quem resolve e quem tem
//                        acesso ao projeto Supabase, nao quem debuga codigo.
//   PLACEHOLDER_FALHA    tentou e falhou (download, Grok, timeout, orcamento).
//                        Aqui o motivo esta no log, e o log diz qual dos quatro.
const PLACEHOLDER_ENTRADA = '[áudio - processando transcrição...]';
const PLACEHOLDER_SEM_STT = '[áudio recebido do lead — transcrição de áudio não está configurada neste ambiente]';
const PLACEHOLDER_FALHA = '[áudio recebido do lead — falha ao transcrever; motivo no log do message-grouper]';

// Orcamento SOMADO de audio por invocacao do grouper. Os tetos por audio vivem
// nos dois lados da operacao: 10s no download (`whatsapp-provider`, o
// `AbortController` do `getBase64FromMediaMessage`) e 20s na transcricao
// (`_shared/transcricao.ts`) — 30s de pior caso por audio. Este e o teto do
// GRUPO: em 90s cabem tres falhas completas, e o isolate ainda tem de sobreviver
// ao `waitUntil` da auto-reinvocacao (:376-402) depois disso. Era 60s enquanto o
// download nao tinha teto nenhum — subiu junto com a fonte nova da Evolution.
// Audio que nao couber NAO e perdido: recebe PLACEHOLDER_FALHA com etapa
// `orcamento` e a cadeia segue. No caminho de sucesso nada disso morde: 27KB de
// opus sao ~1-3s de download e outro tanto de STT.
const ORCAMENTO_TRANSCRICAO_MS = 90_000;

// Combine content from multiple messages and transcribe audio
async function combineMessages(
  supabase: any,
  queueMessages: any[],
  dbMessages: any[],
  settings: any,
  // e93: empresa da conversa, para o uso do STT em ai_usage.
  tenantId: string | null
): Promise<string> {
  const contentParts: string[] = [];
  const inicioTranscricao = Date.now();

  // Provider PREGUICOSO e memoizado: grupo sem audio nao instancia nada, e
  // grupo com tres audios instancia uma vez. `providerFromSettings` LANCA quando
  // a linha de settings esta incompleta (whatsapp-provider:306-349) — o erro
  // fica guardado aqui e vira etapa de falha do audio, em vez de derrubar o
  // grupo inteiro. A Evolution nem passa por aqui: o binario dela vem no proprio
  // payload, em base64.
  let providerCache: any = null;
  let providerErro: string | null = null;
  const obterProvider = async (): Promise<any | null> => {
    if (providerCache || providerErro) return providerCache;
    try {
      const { providerFromSettings } = await import("../_shared/whatsapp-provider.ts");
      providerCache = providerFromSettings(settings);
    } catch (err) {
      providerErro = err instanceof Error ? err.message : String(err);
    }
    return providerCache;
  };

  for (let i = 0; i < queueMessages.length; i++) {
    const queueMsg = queueMessages[i];
    const dbMsg = dbMessages.find(m => m.id === queueMsg.message_id);
    const messageData = queueMsg.message_data;

    if (!dbMsg) continue;

    let content = dbMsg.content || '';

    // AUDIO: transcrito por Grok STT (`_shared/transcricao.ts`).
    //
    // Antes deste passo nao havia transcricao nenhuma — o audio recebia marca de
    // "nao configurada" e a Nina respondia sem saber o que o lead falou. O
    // caminho antigo era o gateway do Lovable (/v1/audio/transcriptions,
    // Whisper), removido.
    //
    // O condicional cobre as tres pontas: `type === 'audio'` vale para Z-API e
    // Evolution, que gravam `message_data.type` explicito (zapi-webhook:578,
    // evolution-webhook:428), e para a Meta, cujo `message_data` E a mensagem
    // crua; `message_data.audio` e o cinto de seguranca do formato Meta.
    //
    // NADA AQUI LANCA. Cada etapa devolve motivo e o audio cai em placeholder de
    // falha — mensagem de texto no mesmo grupo nao e afetada, e a cadeia segue
    // para a Nina como seguia antes.
    if (messageData?.type === 'audio' || messageData?.audio) {
      // Rotulo do provider para o log. Vem primeiro do dado gravado pela ponta
      // que recebeu (`metadata.provider`/`message_data.provider`, gravados por
      // zapi-webhook:500,578 e evolution-webhook:361,428) e so depois das
      // settings — a ponta Meta nao grava rotulo nenhum. `settings` pode chegar
      // null desde que o terceiro degrau saiu do resolvedor (:118-153), e nesse
      // caso o log DIZ que nao resolveu em vez de afirmar um provider.
      const provider = dbMsg.metadata?.provider
        ?? messageData?.provider
        ?? settings?.whatsapp_provider
        ?? 'nao resolvido (sem nina_settings para esta conversa)';

      // Mime do provedor quando existe (Evolution e Z-API gravam em
      // `metadata.mime_type`; a Meta nao grava mime).
      const mimeType = dbMsg.metadata?.mime_type ?? null;

      const decorrido = Date.now() - inicioTranscricao;
      if (decorrido > ORCAMENTO_TRANSCRICAO_MS) {
        console.error(
          '[MessageGrouper] AUDIO NAO TRANSCRITO — orcamento do grupo esgotado.',
          'etapa:', 'orcamento',
          'message_id:', dbMsg.id,
          'provider:', provider,
          'bytes:', 0,
          `decorrido: ${decorrido}ms de ${ORCAMENTO_TRANSCRICAO_MS}ms`,
          'A Nina vai responder sem saber o que o lead falou.'
        );
        content = PLACEHOLDER_FALHA;
        await supabase.from('messages').update({ content }).eq('id', dbMsg.id);
        contentParts.push(content);
        continue;
      }

      // ---- 1. BYTES ----
      const { bytes, origem, erro: erroDownload } = await buscarBytesDaMidia(
        messageData, dbMsg, obterProvider,
      );

      if (!bytes || bytes.byteLength === 0) {
        console.error(
          '[MessageGrouper] AUDIO NAO TRANSCRITO — nao consegui os bytes.',
          'etapa:', 'download',
          'message_id:', dbMsg.id,
          'provider:', provider,
          'bytes:', bytes?.byteLength ?? 0,
          'origem:', origem,
          'motivo:', erroDownload ?? (bytes ? 'binario vazio' : 'sem fonte de midia no payload'),
          // Aparece quando a fabrica do provider recusou a linha de settings —
          // e a diferenca entre "o audio nao veio" e "nao sei falar com o
          // provedor deste cliente".
          'provider_erro:', providerErro ?? 'nenhum',
          'A Nina vai responder sem saber o que o lead falou.'
        );
        content = PLACEHOLDER_FALHA;
        await supabase.from('messages').update({ content }).eq('id', dbMsg.id);
        contentParts.push(content);
        continue;
      }

      // ---- 2. TRANSCRICAO ----
      const { transcreverAudio } = await import("../_shared/transcricao.ts");
      // e93: o uso do STT vai para ai_usage com a empresa da conversa e os segundos que o
      // WhatsApp manda na mensagem (Evolution: `audioMessage.seconds`). Sem eles (Meta, Z-API,
      // mensagem embrulhada): segundos e custo null.
      const segundos = messageData?.message?.audioMessage?.seconds;
      const resultado = await transcreverAudio(bytes, mimeType, tenantId
        ? { tenantId, segundos: typeof segundos === 'number' ? segundos : null }
        : undefined);

      if (resultado.texto === null) {
        // `sem_secret` NAO e erro de execucao: e configuracao que falta. Por isso
        // placeholder proprio, o mesmo texto que existia antes deste passo.
        const semSecret = resultado.etapa === 'sem_secret';
        console.error(
          semSecret
            ? '[MessageGrouper] AUDIO NAO TRANSCRITO — XAI_API_KEY nao esta setada.'
            : '[MessageGrouper] AUDIO NAO TRANSCRITO — Grok STT nao devolveu texto.',
          'etapa:', resultado.etapa,
          'message_id:', dbMsg.id,
          'provider:', provider,
          'bytes:', bytes.byteLength,
          'origem:', origem,
          'mime:', mimeType ?? 'nao informado pelo provedor',
          'motivo:', resultado.detalhe,
          'A Nina vai responder sem saber o que o lead falou.'
        );
        content = semSecret ? PLACEHOLDER_SEM_STT : PLACEHOLDER_FALHA;
        await supabase.from('messages').update({ content }).eq('id', dbMsg.id);
        contentParts.push(content);
        continue;
      }

      console.log(
        '[MessageGrouper] Audio transcrito.',
        'message_id:', dbMsg.id,
        'provider:', provider,
        'bytes:', bytes.byteLength,
        'origem:', origem,
        `caracteres: ${resultado.texto.length}`,
      );

      // Grava a transcricao na propria mensagem: e o que a tela do chat mostra
      // no lugar do placeholder de entrada, e o que o contexto da IA recebe
      // atraves de `combinedContent` (:173-178, :231).
      content = resultado.texto;
      await supabase.from('messages').update({ content }).eq('id', dbMsg.id);
    }

    if (content && content !== PLACEHOLDER_ENTRADA) {
      contentParts.push(content);
    }
  }

  return contentParts.join('\n');
}

// Schedule next processing if there are pending messages with future process_after
async function scheduleNextProcessing(
  supabase: any,
  supabaseUrl: string,
  supabaseServiceKey: string
): Promise<void> {
  try {
    // Check for pending messages with future process_after
    const { data: pendingMessages, error } = await supabase
      .from('message_grouping_queue')
      .select('id, process_after')
      .eq('processed', false)
      .not('tenant_id', 'is', null)
      .gt('process_after', new Date().toISOString())
      .order('process_after', { ascending: true })
      .limit(1);

    if (error) {
      console.error('[MessageGrouper] Error checking pending messages: code=', codigoDe(error));
      return;
    }

    if (!pendingMessages || pendingMessages.length === 0) {
      console.log('[MessageGrouper] No pending messages to schedule');
      return;
    }

    const nextProcessAt = new Date(pendingMessages[0].process_after);
    const now = Date.now();
    const delayMs = Math.max(nextProcessAt.getTime() - now + 500, 1000); // +500ms buffer, min 1s
    
    // Cap delay at 30 seconds to prevent edge function timeout issues
    const cappedDelayMs = Math.min(delayMs, 30000);

    console.log(`[MessageGrouper] Scheduling self-invocation in ${cappedDelayMs}ms for pending message ${pendingMessages[0].id}`);

    // Use EdgeRuntime.waitUntil for background task
    (globalThis as any).EdgeRuntime?.waitUntil?.(
      new Promise<void>((resolve) => {
        setTimeout(async () => {
          try {
            console.log('[MessageGrouper] Self-invoking after scheduled delay');
            await fetch(`${supabaseUrl}/functions/v1/message-grouper`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${supabaseServiceKey}`
              },
              body: JSON.stringify({ triggered_by: 'self-reschedule' }),
              signal: AbortSignal.timeout(TEMPO_LIMITE.edgeMs), // 17/11, _shared/tempo-limite.ts
            });
            console.log('[MessageGrouper] Self-invocation completed');
          } catch (err) {
            console.error('[MessageGrouper] Self-reschedule error:', err);
          }
          resolve();
        }, cappedDelayMs);
      })
    );
  } catch (error) {
    console.error('[MessageGrouper] Error scheduling next processing:', nomeDoErro(error));
  }
}
