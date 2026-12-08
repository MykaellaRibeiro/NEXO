import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { nextBusinessSlot } from "../_shared/next-business-slot.ts";
import { semCodigoDeRastreio } from "../_shared/codigo-rastreio.ts";
import {
  BLOCO_CATALOGO, MAX_BUSCAS_POR_TURNO, TEMPO_LIMITE_BUSCA_MS, TEXTO_GUARD_PRODUTO, centavosCitados,
  respostaDoBloqueio, decidirQualificacao, garantirApresentacao, getDefaultSystemPrompt, formatarResultadoBusca, getModelSettings, precoInventado,
  processPromptTemplate, rodadaIA, semCarinha, semTravessao, tenantNow, type PerguntaObrigatoria, tamanhoNoLog, codigoNoLog,
  verificarMensagemDoBloqueio, baseDaPassagem, mensagemDePassagem, textoDoProximoHorario,
} from "../_shared/rodada-ia.ts";
import { TEMPO_LIMITE } from "../_shared/tempo-limite.ts";
// Reexportados: os testes (nina-orchestrator.test.ts) os importam daqui.
export {
  BLOCO_CATALOGO, MAX_BUSCAS_POR_TURNO, TEMPO_LIMITE_BUSCA_MS, TEXTO_GUARD_PRODUTO, centavosCitados,
  formatarResultadoBusca, garantirApresentacao, getDefaultSystemPrompt, getModelSettings, precoInventado,
  processPromptTemplate, semCarinha, semTravessao, textoDoProximoHorario,
};

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// ANTHROPIC_API_URL por env (B1.8): so a bancada local (scripts/qa) seta, para
// apontar um mock. Sem env, o default e a URL de sempre.
const ANTHROPIC_API_URL = Deno.env.get('ANTHROPIC_API_URL') ?? "https://api.anthropic.com/v1/messages";
// Contencao da bancada local: com ela, o claim so ve a fila deste tenant.
const QA_ONLY_TENANT_ID = Deno.env.get('QA_ONLY_TENANT_ID') ?? null;
// Rodando contra mock SEM contencao, o claim global pegaria item de cliente
// real e responderia com texto de mock. Recusa antes de servir.
if (Deno.env.get('ANTHROPIC_API_URL') && !QA_ONLY_TENANT_ID) {
  throw new Error('ANTHROPIC_API_URL setada sem QA_ONLY_TENANT_ID — recusado: o claim seria global');
}

// Falha que NAO deve ser retentada. Ver o comentario no catch do loop da fila:
// resposta truncada, recusa e historico invalido produzem o MESMO resultado na
// segunda tentativa, e `pending` neste projeto nao significa "volta em 30s".
class NoRetryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoRetryError';
  }
}

// Motivo pelo qual o item da fila NAO pode ser processado, ou null se ele e
// consistente com a conversa. Mesmo papel de `motivoInconsistencia` no
// whatsapp-sender: a conversa e buscada pelo id do item, e sem esta checagem o
// tenant DELA passaria a valer no lugar do tenant da fila — um item gravado no
// tenant B (inclusive kind='followup', que nao tem message) faria a Nina
// responder, com as settings de A, a conversa de A.
export function motivoInconsistenciaFila(
  item: { tenant_id: string; message_id?: string | null },
  conversation: { id: string; tenant_id: string; contact_tenant_id: string | null },
  message: { conversation_id: string } | null,
): string | null {
  if (item.tenant_id !== conversation.tenant_id) return 'tenant do item difere do tenant da conversa';
  if (conversation.contact_tenant_id !== conversation.tenant_id) return 'contato da conversa e de outro tenant';
  if (item.message_id && message?.conversation_id !== conversation.id) return 'message do item nao pertence a conversa';
  return null;
}

// ============================================================================
// AS TRES TOOLS DE AGENDAMENTO SAIRAM DAQUI — PASSO B7b, 25/08
// ============================================================================
// Decisao de produto: a Nina qualifica e passa para o humano. Ela nao agenda.
// `create_appointment`, `reschedule_appointment` e `cancel_appointment` eram
// definidas aqui e oferecidas ao modelo mais abaixo, condicionadas a
// `nina_settings.ai_scheduling_enabled`. A flag nascia `DEFAULT true`, entao a
// capacidade vinha ligada por omissao — e depois do B7, que tirou do prompt o
// texto que explicava essas tools, o estado era ferramenta na mao do modelo sem
// instrucao nenhuma sobre ela.
//
// O que saiu: as tres definicoes, a montagem do array, `requestBody.tools` /
// `tool_choice`, e o laco que tratava os blocos `tool_use` da resposta (ele so
// atendia estas tres tools — ficou orfao e saiu junto).
//
// B6.1 (27/09): as tres funcoes `*FromAI` que escreviam em `appointments`, sem
// chamador desde entao, sairam tambem, com os dois helpers que so elas usavam
// (`isWallClockInPast`, `parseTimeToMinutes`). Estao no historico do Git.
//
// O QUE NAO SAIU, DE PROPOSITO: a tabela `appointments` e o fluxo humano de
// agendamento, que nao passam por aqui. A flag
// tambem fica, agora `DEFAULT false` e `false` em toda linha
// (20260825120000_nina_nao_agenda.sql), como salvaguarda: nada no codigo le ela
// no caminho da IA hoje, e reativar agendamento e decisao nova, nao um toggle.

// `Deno.serve`, e nao o `serve` do std (B9.1): o teste troca `Deno.serve`
// antes do import para capturar o handler sem subir a :8000.
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  // Exige a service role key, e SO ela. O comentario anterior dizia "service role
  // (internal triggers) or signed-in user", descrevendo uma abertura que o codigo
  // nunca teve — `requireServiceRole` recusa JWT de usuario. Comentario que promete
  // mais permissao do que o codigo da e convite para alguem "consertar" o codigo
  // para bater com o comentario.
  const { requireServiceRole } = await import("../_shared/auth.ts");
  const authFail = requireServiceRole(req, corsHeaders);
  if (authFail) return authFail;

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const anthropicApiKey = Deno.env.get('ANTHROPIC_API_KEY')!;
  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  try {
    console.log('[Nina] Starting orchestration...');

    // Claim batch of messages to process
    const { data: queueItems, error: claimError } = await supabase
      .rpc('claim_nina_processing_batch', { p_limit: 10, p_tenant_id: QA_ONLY_TENANT_ID });

    if (claimError) {
      console.error(`[Nina] Error claiming batch: erro=${codigoNoLog(claimError)}`);
      throw claimError;
    }

    if (!queueItems || queueItems.length === 0) {
      console.log('[Nina] No messages to process');
      return new Response(JSON.stringify({ processed: 0 }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    console.log(`[Nina] Processing ${queueItems.length} messages`);

    let processed = 0;
    // UPDATE de fim de item que falhou ou casou 0 linhas: o item fica em
    // `processing` ate a lease do claim retoma-lo. Nao responde 200 com isso.
    let falhasAoMarcar = 0;

    for (const item of queueItems) {
      // Item sem tenant: falha fechado antes de qualquer leitura, como no
      // whatsapp-sender. O UPDATE e so por id (o id veio do claim): com
      // `.eq('tenant_id', null)` ele casaria zero linhas e o item ficaria preso.
      if (!item.tenant_id) {
        const { data: fechado, error: fecharError } = await supabase
          .from('nina_processing_queue')
          .update({ status: 'failed', processed_at: new Date().toISOString(), error_message: 'fila_sem_tenant' })
          .eq('id', item.id)
          .select('id');
        console.error(JSON.stringify({
          event: 'orchestrator_fila_sem_tenant', queue_id: item.id,
          linhas: fechado?.length ?? 0, erro: fecharError ? codigoNoLog(fecharError) : null,
        }));
        continue;
      }

      try {
        // Primeira leitura ja no tenant do item: conversa de outro tenant (ou
        // apagada) nao e lida, e o item falha antes de qualquer outra leitura.
        const { data: conversation, error: convReadError } = await supabase
          .from('conversations')
          .select('id, user_id, tenant_id, contact:contacts(tenant_id)')
          .eq('id', item.conversation_id)
          .eq('tenant_id', item.tenant_id)
          .maybeSingle();
        if (convReadError) throw convReadError;

        if (!conversation) {
          console.error(JSON.stringify({
            event: 'orchestrator_fila_inconsistente',
            motivo: 'conversa nao encontrada no tenant do item',
            queue_id: item.id,
            queue_tenant_id: item.tenant_id,
            kind: item.context_data?.kind ?? null,
            conversation_id: item.conversation_id,
          }));
          throw new NoRetryError('fila_inconsistente');
        }

        // Conversa sem tenant falha fechado: sem tenant nao ha de quem ler
        // configuracao, e o degrau por `user_id` que cobria este caso caiu.
        if (!conversation.tenant_id) {
          console.error(JSON.stringify({
            fn: 'nina-orchestrator',
            conversationId: item.conversation_id,
            step: 'resolve_settings',
          }));
          throw new NoRetryError('conversa_sem_tenant');
        }

        // Fila consistente com a conversa ANTES de ler settings: daqui para baixo
        // o tenant usado e o da conversa, entao ele precisa ser o do item.
        let queueMessage: { conversation_id: string } | null = null;
        if (item.message_id) {
          const { data: msgData, error: msgReadError } = await supabase
            .from('messages')
            .select('conversation_id')
            .eq('id', item.message_id)
            .eq('tenant_id', item.tenant_id)
            .maybeSingle();
          if (msgReadError) throw msgReadError;
          queueMessage = msgData;
        }
        const contactTenantId = (conversation as any).contact?.tenant_id ?? null;
        const motivo = motivoInconsistenciaFila(
          item,
          { id: conversation.id, tenant_id: conversation.tenant_id, contact_tenant_id: contactTenantId },
          queueMessage,
        );
        if (motivo) {
          console.error(JSON.stringify({
            event: 'orchestrator_fila_inconsistente',
            motivo,
            queue_id: item.id,
            queue_tenant_id: item.tenant_id,
            kind: item.context_data?.kind ?? null,
            conversation_id: conversation.id,
            conversation_tenant_id: conversation.tenant_id,
            contact_tenant_id: contactTenantId,
            message_id: item.message_id ?? null,
          }));
          throw new NoRetryError('fila_inconsistente');
        }

        // Item que JA RODOU: retomado pela lease do claim (20260926170000:76) ou
        // devolvido a `pending` pelo catch la embaixo (B2.6). Os dois somam 1 em
        // `retry_count` (NOT NULL DEFAULT 0); primeira tentativa e 0. Ele pode ter
        // enfileirado a resposta antes de morrer ou de receber erro do upsert que
        // gravou. QUALQUER chunk deste item na send_queue = fecha sem chamar a IA
        // e sem refazer os efeitos do turno. Nunca regenera: texto novo nao
        // casaria com o chunk que ja saiu. Por `queue_item_id`, que cobre tambem
        // o follow-up (sem message_id).
        if (item.retry_count > 0) {
          const { data: resposta, error: respostaError } = await supabase
            .from('send_queue')
            .select('id')
            .eq('tenant_id', item.tenant_id)
            .eq('queue_item_id', item.id)
            .limit(1);
          if (respostaError) throw respostaError;
          if (resposta.length > 0) {
            const { data: fechado, error: fecharError } = await supabase
              .from('nina_processing_queue')
              .update({ status: 'completed', processed_at: new Date().toISOString(), error_message: 'retomado_ja_respondido' })
              .eq('id', item.id)
              .eq('tenant_id', item.tenant_id)
              .select('id');
            if (fecharError || fechado?.length !== 1) falhasAoMarcar++;
            console.log(JSON.stringify({
              event: 'retomado_ja_respondido', queue_id: item.id, tenant_id: item.tenant_id,
              message_id: item.message_id, send_queue_id: resposta[0].id, erro_anterior: item.error_message ? tamanhoNoLog(String(item.error_message)) : null,
              linhas: fechado?.length ?? 0, erro: fecharError ? codigoNoLog(fecharError) : null,
            }));
            continue;
          }
        }

        // Resolve settings: so por tenant_id. Nao ha degrau legado: ver o
        // comentario longo abaixo.
        let settings = null;

        // O embed `tenant:tenants(name)` e a ULTIMA precedencia do nome da empresa
        // no prompt (`nina_settings.company_name` -> `tenants.name` -> literal
        // neutro; ver `processPromptTemplate`). Nao e query a mais: `tenant_id` tem
        // FK para `tenants(id)` (20260715032122:170), entao o PostgREST resolve no
        // MESMO round-trip.
        //
        // ATENCAO — ISTO RODA COM `service_role`, QUE BYPASSA RLS. O embed nao
        // abre caminho novo: ele segue a FK da linha que ja foi buscada por
        // `tenant_id`, entao so pode devolver o nome DESSE tenant. Nao existe
        // parametro aqui que faca aparecer o nome de outro.
        const { data: settingsData } = await supabase
          .from('nina_settings')
          // D30: `is_qa` no mesmo embed — o comportamento NOVO do catalogo vale so
          // para empresa de QA ate a D40 (regra 11 do PLANO).
          .select('*, tenant:tenants(name, is_qa)')
          .eq('tenant_id', conversation.tenant_id)
          .maybeSingle();
        settings = settingsData;
        if (settings) console.log('[Nina] Found settings for tenant:', conversation.tenant_id, 'queue_id:', item.id);

        // AQUI ACABAVA A ESCADA — e os dois degraus removidos eram os que
        // atendiam a conversa de um cliente com a configuracao de outro:
        //
        //   .is('user_id', null)  -> parecia "settings globais", da epoca de uma
        //     instalacao por cliente. No schema das migrations a linha de CADA
        //     tenant tem tenant_id preenchido e user_id NULL (o residuo legado),
        //     entao este filtro casa com a linha de TODOS os tenants. Com um
        //     tenant configurado devolvia a dele e ninguem via; com dois ou mais,
        //     `.maybeSingle()` recebia varias linhas, o PostgREST devolvia erro, o
        //     codigo so desestruturava `data` (erro descartado) e caia no degrau
        //     seguinte.
        //   .limit(1)             -> a primeira linha da tabela, sem ORDER BY.
        //     Qual cliente emprestava token do WhatsApp, prompt e configuracao
        //     dependia da ORDEM FISICA das linhas.
        //
        // Quando isso disparava de verdade: quando `conversation.tenant_id` e
        // nulo, que e o que o whatsapp-webhook produz ao nao achar o tenant pelo
        // `whatsapp_phone_number_id` e seguir com ownerTenantId = null. Isso roda
        // com service_role, que bypassa RLS: nenhuma policy protege este caminho.
        //
        // Nao ha degrau novo no lugar. Nao achar a configuracao DO tenant e falha.
        if (!settings) {
          // NoRetryError porque nao e transitorio: nenhuma retentativa cria a
          // linha — so um humano configurando o tenant. E no fluxo normal a
          // conversa so existe porque o numero esta cadastrado em alguma
          // nina_settings, entao "nao achei a do tenant" quase sempre significa
          // que o tenant DA CONVERSA esta errado, nao que a config esta a caminho.
          throw new NoRetryError(
            `Sem nina_settings para o tenant da conversa — nao respondido. ` +
            `conversation=${conversation.id}, tenant_id=${conversation.tenant_id ?? 'NULL'}, ` +
            `user_id=${conversation.user_id ?? 'NULL'}`
          );
        }

        // O bloco de defaults hardcoded que existia aqui tambem caiu. Ele fazia um
        // tenant SEM configuracao nenhuma atender lead com `is_active: true`,
        // `auto_response_enabled: true` e sem token de WhatsApp — o pior valor
        // possivel para um default: responder por um cliente que nunca configurou
        // nada. Tenant sem configuracao nao e tenant pronto para atender.
        //
        // ATENCAO, PARA NINGUEM LER ISTO COMO REGRESSAO: derrubar os defaults faz
        // o bug do `initialize-system` — que nunca rodou de verdade, ver o Passo 6
        // e a lista "fora do escopo" — aparecer como FALHA ALTA e visivel na fila,
        // em vez de virar resposta dada com palpite. O sintoma novo (itens
        // `failed` com "Sem nina_settings") nao e um bug novo: e um bug antigo
        // saindo do silencio.
        const effectiveSettings = settings;

        // Check if Nina is active for this user
        if (!effectiveSettings.is_active) {
          console.log('[Nina] Nina is disabled for user:', conversation.user_id);
          await supabase
            .from('nina_processing_queue')
            .update({ 
              status: 'completed', 
              processed_at: new Date().toISOString(),
              error_message: 'Nina disabled for this user'
            })
            .eq('id', item.id)
            .eq('tenant_id', item.tenant_id);
          continue;
        }

        // Use default prompt if not configured
        const systemPrompt = effectiveSettings.system_prompt_override || getDefaultSystemPrompt();
        
        console.log('[Nina] Processing with settings:', {
          is_active: effectiveSettings.is_active,
          auto_response_enabled: effectiveSettings.auto_response_enabled,
          ai_model_mode: effectiveSettings.ai_model_mode,
          has_system_prompt: !!effectiveSettings.system_prompt_override,
          has_whatsapp_config: !!effectiveSettings.whatsapp_phone_number_id,
        });
        
        await processQueueItem(supabase, anthropicApiKey, item, systemPrompt, effectiveSettings);
        
        // Mark as completed. Falha aqui NAO vai para o catch: a resposta ja esta
        // na send_queue, e remarcar `pending` a faria sair duas vezes. O item fica
        // em `processing`, a lease o retoma e o fecha como `retomado_ja_respondido`.
        const { data: concluido, error: concluirError } = await supabase
          .from('nina_processing_queue')
          .update({
            status: 'completed',
            processed_at: new Date().toISOString()
          })
          .eq('id', item.id)
          .eq('tenant_id', item.tenant_id)
          .select('id');
        if (concluirError || concluido?.length !== 1) {
          falhasAoMarcar++;
          console.error(JSON.stringify({
            event: 'orchestrator_falha_ao_marcar_item', etapa: 'completed', queue_id: item.id, tenant_id: item.tenant_id,
            linhas: concluido?.length ?? 0, erro: concluirError ? codigoNoLog(concluirError) : null,
          }));
          continue;
        }

        processed++;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        // D30: a mensagem e o codigo, nunca o objeto — erro do PostgREST traz em
        // `details` a linha recusada (o `content` da send_queue, com o nome do lead).
        console.error(`[Nina] Error processing item ${item.id}: codigo=${codigoNoLog(error)}`);

        // Mark as failed with retry — MENOS para as falhas nao transitorias.
        //
        // Resposta truncada por max_tokens, recusa da API e historico sem
        // mensagem 'user' dao o MESMO resultado na segunda tentativa: mesmo
        // input, mesmo teto de tokens, mesma janela de 40 mensagens. Retentar
        // gasta outra chamada Opus para repetir a falha.
        //
        // E o que realmente decide isso: neste projeto `pending` NAO significa
        // "volta em 30s". `claim_nina_processing_batch` (20251126124558:424-442)
        // so rele `pending` quando ALGUEM invoca esta function de novo, e o
        // varredor de fila do Passo 7 ainda NAO EXISTE. Hoje o unico gatilho e a
        // chegada de outra mensagem — de qualquer lead, nao deste. Ou seja: um
        // `pending` aqui fica esperando trafego alheio, por tempo imprevisivel,
        // justamente no item que existe para responder um lead que esta olhando o
        // celular. `failed` na hora e visivel e nao promete o que nao acontece.
        // 17/11: o varredor existe — o send-queue-sweeper (a cada 2 min) acorda este
        // orquestrador quando ha item vencido e passa para a equipe o que esta parado
        // ha mais de 30 min (send-queue-sweeper/plano.ts `planoDaFilaDaIA`).
        // Se/quando o varredor do Passo 7 existir, esta decisao merece revisao.
        const noRetry = error instanceof NoRetryError;
        const newRetryCount = (item.retry_count || 0) + 1;
        const shouldRetry = !noRetry && newRetryCount < 3;

        const { data: marcado, error: marcarError } = await supabase
          .from('nina_processing_queue')
          .update({ 
            status: shouldRetry ? 'pending' : 'failed',
            retry_count: newRetryCount,
            error_message: errorMessage,
            scheduled_for: shouldRetry 
              ? new Date(Date.now() + newRetryCount * 30000).toISOString() 
              : null
          })
          .eq('id', item.id)
          .eq('tenant_id', item.tenant_id)
          .select('id');
        if (marcarError || marcado?.length !== 1) {
          falhasAoMarcar++;
          console.error(JSON.stringify({
            event: 'orchestrator_falha_ao_marcar_item', queue_id: item.id, tenant_id: item.tenant_id,
            linhas: marcado?.length ?? 0, erro: marcarError ? codigoNoLog(marcarError) : null,
          }));
        }
      }
    }

    console.log(`[Nina] Processed ${processed}/${queueItems.length} messages`);

    return new Response(JSON.stringify({ processed, total: queueItems.length, falhas_ao_marcar: falhasAoMarcar }), {
      status: falhasAoMarcar > 0 ? 500 : 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });

  } catch (error) {
    console.error(`[Nina] Orchestrator error: erro=${codigoNoLog(error)}`);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});

// NOTA: aqui viviam `generateAudioElevenLabs()` (TTS via
// api.elevenlabs.io/v1/text-to-speech) e `uploadAudioToStorage()` (upload do mp3
// no bucket `audio-messages`). As duas saem juntas com a decisao de 09/09/2026
// de tirar o ElevenLabs do produto: o unico chamador delas era o bloco de
// resposta em audio, removido no mesmo passo (ver o comentario onde ele estava,
// perto de `queueTextResponse`). Estao no historico do Git.
//
// O BUCKET `audio-messages` FICA ORFAO com isto. Nao apago storage neste passo —
// e dado, nao codigo, e ha um pendente registrado que quer o bucket de volta,
// para audio de ENTRADA em vez de saida (docs/NEXO-2.0-PASSO-A-PASSO.md, secao
// "Divida registrada — audio de entrada e meta-ads").

async function processQueueItem(
  supabase: any,
  anthropicApiKey: string,
  item: any,
  systemPrompt: string,
  settings: any
) {
  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  
  console.log(`[Nina] Processing queue item: ${item.id}`);

  // TURNO DE FOLLOW-UP — o unico caso em que NAO ha mensagem nova do lead.
  //
  // O marcador vem do `context_data` que o `followup-sweeper` gravou, e nao da
  // ausencia de `message_id`: "sem mensagem" poderia ser tambem uma linha
  // corrompida, e tratar as duas como a mesma coisa transformaria defeito em
  // funcionalidade. So quem se declara follow-up e follow-up.
  const ehFollowup = item?.context_data?.kind === 'followup';

  // Tenant da conversa. `settings` so e lido por `.eq('tenant_id',
  // conversation.tenant_id)` no handler (nao ha mais degrau por user_id), entao
  // `settings.tenant_id` E o tenant da conversa. Isto roda com service_role,
  // que bypassa RLS: este filtro e a unica tranca das queries abaixo.
  const tenantId = settings.tenant_id;

  // Get the message
  const { data: message } = item.message_id
    ? await supabase
        .from('messages')
        .select('*')
        .eq('id', item.message_id)
        .eq('tenant_id', tenantId)
        .maybeSingle()
    : { data: null };

  // A EXIGENCIA DE MENSAGEM CONTINUA VALENDO PARA O TURNO NORMAL. Ela e o que
  // impede um item quebrado de virar uma resposta a nada — e continua lancando
  // exatamente como antes. O follow-up e a unica excecao, e e explicita.
  if (!message && !ehFollowup) {
    throw new Error('Message not found');
  }

  // Get conversation with contact info
  const { data: conversation } = await supabase
    .from('conversations')
    .select('*, contact:contacts(*)')
    .eq('id', item.conversation_id)
    .eq('tenant_id', tenantId)
    .maybeSingle();

  if (!conversation) {
    throw new Error('Conversation not found');
  }

  // Check if conversation is still in Nina mode
  if (conversation.status !== 'nina') {
    console.log('[Nina] Conversation no longer in Nina mode, skipping');
    return;
  }

  // Check if auto-response is enabled
  if (!settings?.auto_response_enabled) {
    console.log('[Nina] Auto-response disabled, marking as processed without responding');
    // Num follow-up nao ha mensagem do lead para marcar como processada. Nao se
    // inventa alvo: simplesmente nao ha o que carimbar.
    if (message) {
      await supabase
        .from('messages')
        .update({ processed_by_nina: true })
        .eq('id', message.id)
        .eq('tenant_id', tenantId);
    }
    return;
  }

  // e86 (24/11, Pessoa A): NAO HA MAIS AVISO DE FORA DO HORARIO no comeco da conversa, para todas
  // as empresas. A IA atende e qualifica a qualquer hora; o horario de retorno so aparece na
  // mensagem de passagem (bloco do handoff). `off_hours_message` fica no banco e deixa de ser lida.

  // Get recent messages for context (last 20)
  //
  // >>> ORDENA POR `created_at`, E NAO POR `sent_at`. NAO "OTIMIZE" DE VOLTA. <<<
  //
  // `sent_at` e RELOGIO MISTO, e foi a causa de uma classe inteira de falha:
  //   entrada  -> `sent_at` e o `momment` do provedor (`whatsapp-provider.ts:300`
  //               vira `zapi-webhook:466`), ou seja o horario que o WhatsApp diz
  //               que o lead mandou.
  //   saida    -> `sent_at` e `new Date()` NO INSTANTE DO ENVIO, gravado pelo
  //               whatsapp-sender (`whatsapp-sender:331`), nao por esta function.
  //
  // Com dois relogios na mesma coluna, a resposta da Nina (marcada com `now()`)
  // ordena DEPOIS de todo lead pendente cujo `momment` seja anterior — e passa a
  // ser "a ultima mensagem da conversa" para todos eles ao mesmo tempo. Resultado:
  // o historico terminava em `assistant`, e o Opus 5 recusa isso com
  // "This model does not support assistant message prefill" em TODO item pendente
  // depois do primeiro respondido. Nao e cenario de teste: duas mensagens do lead
  // em sequencia que escapem da janela de agrupamento produzem o mesmo estado.
  //
  // `created_at` e `NOT NULL DEFAULT now()` (20251126124558:139) e NENHUM dos dois
  // escritores o define explicitamente — logo e sempre o instante da insercao, um
  // relogio so. Ja existe `idx_messages_created_at ON messages(created_at DESC)`
  // (20251126124558:147), entao a ordem sai do indice.
  //
  // `sent_at` continua sendo a verdade PARA EXIBIR NA TELA — e o horario que o lead
  // reconhece. Ele so nao serve para reconstruir a ordem de um dialogo.
  //
  // JANELA DE 40 LINHAS (§8 109, era 20). Conta LINHAS, nao turnos, e o corte vem
  // antes do filtro de fragmentos agrupados (IA-1, abaixo): com 20, uma rajada de
  // pedacos ocupava as vagas e a IA recebia 13 entradas (Cliente E `id-10`, 09/11).
  // Custo medido em 10/11: +4 tokens por turno em media, +75 no pior caso.
  const { data: recentMessages } = await supabase
    .from('messages')
    .select('*')
    .eq('conversation_id', conversation.id)
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false })
    .limit(40);

  // IA-1: FRAGMENTO JA AGRUPADO NAO ENTRA DUAS VEZES. O message-grouper grava o
  // conteudo combinado na ULTIMA mensagem do grupo e, em `metadata.grouped_messages`,
  // os `messages.id` de todas (message-grouper:221-232), mas os fragmentos ficam.
  // Sai so o fragmento cujo id exato aparece no grupo de OUTRA linha desta mesma
  // janela; sem a linha combinada na janela, nada sai (fica como antes).
  const jaAgrupados = new Set<string>();
  for (const m of recentMessages || []) {
    const ids = m?.metadata?.grouped_messages;
    if (Array.isArray(ids)) for (const id of ids) if (id !== m.id) jaAgrupados.add(String(id));
  }

  // Build conversation history for AI
  // D34: o `[NX-xxxx]` do link rastreavel sai do que vai a IA (Anthropic e
  // analyze); o banco e a tela ficam com o texto do lead. Fala do lead que era SO
  // o codigo vira "Oi": a IA responde como a uma saudacao.
  const rawHistory = (recentMessages || [])
    .filter((msg: any) => !jaAgrupados.has(msg.id))
    .reverse()
    .map((msg: any) => ({
      role: msg.from_type === 'user' ? 'user' : 'assistant',
      content: textoParaIA(msg.content, msg.from_type === 'user') || '[media]'
    }));
  // §8 218 (23/11): quem escreveu cada linha, alinhado com o historico (true = a IA, from_type
  // 'nina'). A equipe tambem vira 'assistant' acima; o verificador de repeticao precisa separar.
  // O historico enviado ao modelo nao muda.
  const rawDaIA: boolean[] = (recentMessages || [])
    .filter((msg: any) => !jaAgrupados.has(msg.id))
    .reverse()
    .map((msg: any) => msg.from_type === 'nina');

  // A API da Anthropic exige que a primeira mensagem seja 'user'. A janela das
  // ultimas 40 mensagens pode comecar numa fala da Nina (ex: primeiro contato
  // feito por nos), e isso seria 400 em toda chamada. Aparamos o comeco.
  // Mensagens seguidas do mesmo papel no MEIO do historico sao aceitas pela API
  // e combinadas num turno so — a Nina divide a resposta em varias mensagens, e
  // isso continua valendo sem precisar juntar nada.
  // A guarda tem que cobrir os TRES casos, nao so o do meio:
  //   > 0  -> apara o comeco (era o unico tratado)
  //   = 0   -> ja comeca em 'user', nada a fazer; slice(0) e no-op
  //   = -1  -> NENHUMA mensagem 'user' na janela. Isso inclui historico VAZIO,
  //            porque findIndex em [] tambem devolve -1. Os dois casos eram
  //            justamente o que o comentario acima diz querer evitar, e os dois
  //            passavam direto: `messages` comecando em 'assistant', ou
  //            `messages: []`, e a API recusa com 400 nos dois.
  // Nao e transitorio: a janela relida na retentativa e a mesma. O que muda esse
  // estado e a chegada de uma nova mensagem 'user' — e ela vem com item de fila
  // proprio, nao reaproveita este. Por isso NoRetryError.
  //
  // ---------------------------------------------------------------------------
  // E A PONTA, QUE ESTE COMENTARIO NAO COBRIA
  // ---------------------------------------------------------------------------
  // O texto acima enumera tres casos do COMECO e afirma que papel repetido no MEIO
  // a API aceita. As duas coisas continuam certas. O que faltava era o FIM: um
  // historico que termina em 'assistant' e um prefill, e o Opus 5 recusa com
  // "This model does not support assistant message prefill. The conversation must
  // end with a user message." Foi assim que 7 de 10 itens de um lote morreram.
  //
  // Como o historico termina em 'assistant' sem ninguem errar nada: a resposta da
  // Nina e gravada pelo whatsapp-sender no instante do envio, enquanto os itens
  // pendentes carregam o horario em que o lead falou. Ordenado (agora por
  // `created_at`, ver a query acima), a resposta dela fica DEPOIS de todo item
  // pendente. Basta o lead mandar duas mensagens que escapem da janela de
  // agrupamento: a primeira e respondida, e a segunda ja encontra o dialogo
  // terminando na fala da Nina.
  //
  // Apara TODAS as 'assistant' do fim, nao uma. A Nina divide a resposta em varias
  // mensagens (`message_breaking_enabled`), entao a cauda tem N linhas dela, nao
  // uma.
  //
  // ELA PERDE A PROPRIA ULTIMA FALA NESTA CHAMADA, E ISSO E DE PROPOSITO. E o que
  // a API pede — a conversa tem que terminar no lead. O que ela NAO perde: todos
  // os turnos anteriores da janela, o contexto que `buildEnhancedPrompt` injeta
  // (nome, tags, memoria) e o `client_memory` do contato. O que sai do contexto e
  // um turno; o que entrava sem isto era um 400.
  const firstUserIndex = rawHistory.findIndex((m: any) => m.role === 'user');
  const fromFirstUser = firstUserIndex === -1 ? [] : rawHistory.slice(firstUserIndex);

  let end = fromFirstUser.length;
  while (end > 0 && fromFirstUser[end - 1].role === 'assistant') end--;
  const conversationHistory = fromFirstUser.slice(0, end);
  // §8 218: os mesmos cortes, para continuar alinhado com o historico
  const daIADoHistorico = firstUserIndex === -1 ? [] : rawDaIA.slice(firstUserIndex).slice(0, end);

  // A CHECAGEM DE VAZIO VEM DEPOIS DE APARAR, e nao antes — era `firstUserIndex
  // === -1` sozinho. Antes de aparar, "existe alguma 'user'" nao era a mesma
  // pergunta que "sobrou algo para mandar", e e a segunda que a API responde com
  // 400. Uma unica checagem aqui cobre os dois casos: sem nenhuma 'user' na janela,
  // `fromFirstUser` ja nasce vazio; e quando ha uma 'user', o `while` para nela
  // (indice 0 e 'user' por construcao) e nunca zera o array. Nao existe caminho em
  // que isto passe vazio para a API.
  if (conversationHistory.length === 0) {
    throw new NoRetryError(
      `Historico sem nenhuma mensagem 'user' (${rawHistory.length} mensagens na janela) — ` +
      `a API recusaria com 400. Conversa ${conversation.id}`
    );
  }

  if (firstUserIndex > 0) {
    console.log(`[Nina] Aparadas ${firstUserIndex} mensagens 'assistant' do inicio do historico`);
  }

  const aparadasNoFim = fromFirstUser.length - end;
  if (aparadasNoFim > 0) {
    console.log(
      `[Nina] Aparadas ${aparadasNoFim} mensagens 'assistant' do FIM do historico ` +
      `(prefill; a conversa tem que terminar no lead)`
    );
  }

  // D13a: a rodada do modelo (prompt, tools, Anthropic, busca no catalogo, guard
  // invented_product, pedido de handoff) vive em `_shared/rodada-ia.ts` e SO LE.
  // Todas as escritas do turno continuam abaixo, na mesma ordem de antes.
  const rodada = await rodadaIA({
    supabase, anthropicApiKey, anthropicApiUrl: ANTHROPIC_API_URL, systemPrompt, settings, conversation,
    message, item, ehFollowup, tenantId, conversationHistory, daIA: daIADoHistorico,
  });
  const {
    clientMemory, perguntasObrigatorias, qualificacaoAtivada, nomeDoAgente, nomeDaEmpresa, precisaApresentar, aiSettings, aiData, precosDaRodada, buscasFeitas, contentBlocks, respostaOriginalIA, guardProdutoDisparou, handoffPedido, handoffCall, handoffMotivo, pedidoHumano,
  } = rodada;
  // D34: o codigo do link nunca vai ao lead, nem se o modelo o repetir (ex.: de
  // uma memoria do contato gravada antes da D34). Vazio depois disso cai na
  // guarda de "sem texto" de sempre.
  // 13/11: e aqui (texto SO do modelo) que o travessao e as carinhas saem — pergunta do guard,
  // handoff_message e aviso de horario entram depois e ficam como a empresa escreveu.
  let aiContent = rodada.aiContent ? semCarinha(semTravessao(semCodigoDeRastreio(rodada.aiContent))) : rodada.aiContent;

  // Revisao do PR #2 (tech lead 24/11): follow-up cuja unica frase era promessa de agenda (o verificador
  // tirou e a refeita sem ela falhou) NAO e falha: nada vai ao lead e quem chama fecha o item como
  // `completed` (nao `failed`, que a `ia_nao_respondeu` e o Vigia leem). Sem mensagem 'nina' o relogio
  // do follow-up nao se rearma (gatilho de messages): a sequencia para ate a proxima fala, como antes.
  // Log so com o codigo do pulo, sem texto.
  if (ehFollowup && rodada.verificador === 'pulou_followup_sem_texto') {
    console.log(`[Nina] desfecho=pulou_followup_sem_texto conversa=${conversation.id} tenant=${tenantId}`);
    return;
  }

  // D30 (§8 item 12): o disparo do guard vai para `nina_stage_decision_log`
  // (`outcome = 'invented_product'`, vocabulario aberto na 20261106232500).
  // So registro: a resposta ao lead ja foi decidida acima e nada aqui a muda;
  // nenhum leitor desta tabela decide comportamento. TRY/CATCH PROPRIO, como as
  // outras linhas de auditoria: falha no log nao desfaz o texto fixo.
  if (guardProdutoDisparou) {
    try {
      const { error: erroLog } = await supabase
        .from('nina_stage_decision_log')
        .insert({
          tenant_id: conversation.tenant_id,
          contact_id: conversation.contact_id,
          conversation_id: conversation.id,
          deal_id: null,
          from_stage_id: null,
          suggested_stage_id: null,
          confidence: null,
          moved: false,
          outcome: 'invented_product',
          reasoning:
            `resposta trocada pelo texto fixo: ${centavosCitados(respostaOriginalIA).length} preco(s) citado(s), ` +
            `${precosDaRodada.size} vindo(s) da busca, ${buscasFeitas} busca(s)` +
            (handoffPedido ? '; handoff da rodada cancelado' : ''),
        });
      if (erroLog) {
        console.error('[Guard] invented_product: falha ao gravar nina_stage_decision_log — texto fixo preservado: erro=' + codigoNoLog(erroLog));
      }
    } catch (erroLog) {
      console.error('[Guard] invented_product: excecao ao gravar nina_stage_decision_log — texto fixo preservado: erro=' + codigoNoLog(erroLog));
    }
  }

  // ==========================================================================
  // GUARD DE QUALIFICACAO — CANCELA A TRANSFERENCIA, NAO A CONVERSA
  // ==========================================================================
  // Este e o unico ponto em que o pedido de handoff vira booleano, e o booleano
  // governa os DOIS blocos que executam a transferencia (o aviso ao lead e o
  // UPDATE de `status='human'` com o move do deal). Cancelar aqui cancela os dois
  // de uma vez, sem tocar em nenhum deles.
  //
  // E ha um efeito que vale nomear: o bloco do aviso DESCARTA o texto do modelo e
  // escreve o dele (`aiContent = textoNovo`). Cancelando antes, aquele bloco nao
  // roda; desde a IA-1 (D) o texto do bloqueio e so a pergunta pendente
  // (`respostaDoBloqueio`, mais abaixo).
  //
  // FALHA ABERTA. Qualquer erro ao ler, marcar ou contar deixa
  // `bloqueadoPorQualificacao` em false e a transferencia acontece como hoje.
  // Prender o lead com a IA porque um UPDATE falhou seria transformar defeito de
  // infraestrutura em lead que nunca chega ao vendedor — e em silencio.
  const chamadaQualificacao = contentBlocks.find(
    (b: any) => b.type === 'tool_use' && b.name === 'registrar_resposta_qualificacao'
  );

  let bloqueadoPorQualificacao = false;
  let perguntaPendente: PerguntaObrigatoria | null = null;
  // e76 4o ajuste: a pendente ja feita uma vez vai com a ponte; feita 2 vezes, passa com a tag
  let ponteDaRefeita = false;
  let perguntaSemResposta: PerguntaObrigatoria | null = null;
  // 5o ajuste: o modelo tentou a pendente pela 3a vez SEM pedir passagem -> o codigo passa
  let passaSemPedido = false;
  let respondidasNoTotal = 0;
  // 13/11: a ULTIMA pergunta obrigatoria foi respondida NESTE turno (marca nova e
  // agora todas marcadas). So vale se a qualificacao estiver ativada.
  let qualificacaoCompletaNesteTurno = false;

  if (qualificacaoAtivada) {
    try {
      // ---- 1. MARCA O QUE O MODELO DISSE QUE O LEAD RESPONDEU ---------------
      const contextoAtual: Record<string, unknown> =
        (conversation.nina_context as Record<string, unknown> | null) ?? {};
      // D13a: marcar, contar e decidir e conta pura (`decidirQualificacao`,
      // _shared/rodada-ia.ts), a mesma que o `agent-preview` usa. A ESCRITA fica
      // aqui, antes de valer a decisao: falhou o UPDATE, o catch abaixo zera o
      // bloqueio como sempre.
      // e76 4o ajuste (risco achado pela D, 23/11): a janela da pendente conta SO as falas da IA
      // (from_type 'nina'), nunca as da equipe, que no historico do modelo tambem viram 'assistant'.
      // Mesma leitura das 40 linhas; o historico do modelo nao muda.
      const falasDaIA = (recentMessages || [])
        .filter((m: any) => m.from_type === 'nina')
        .reverse()
        .map((m: any) => String(m.content ?? ''));
      const q = decidirQualificacao({
        perguntasObrigatorias, contextoAtual, chamadaQualificacao, handoffCall, falasDaIA,
        doCodigo: rodada.qualificacaoDoCodigo,
      });
      const { chavesRecebidas, chavesValidas, chavesNovas } = q;

      if (chavesRecebidas.length > chavesValidas.length) {
        console.warn(
          `[Nina] Qualificacao: o modelo devolveu chave que nao existe na configuracao do ` +
          `tenant ${conversation.tenant_id} — ignoradas. recebidas=${chavesRecebidas.length}, ` +
          `validas=${chavesValidas.length}, conversa=${conversation.id}.`,
        );
      }

      // IA-1 / e76 4o ajuste: grava tambem quando so o contador da pendente mudou (o bloqueio a
      // fez, ou o modelo disse que a fez: `qualification_pending`), no MESMO UPDATE das marcas.
      if (q.contextoNovo) {
        // MERGE, NUNCA SUBSTITUICAO DO OBJETO INTEIRO. `nina_context` e de uso
        // geral e este passo e dono so da chave `qualification`; escrever
        // `{ qualification: ... }` puro apagaria o que outro passo gravar la.
        //
        // Leitura-modificacao-escrita: dois turnos da MESMA conversa em paralelo
        // poderiam perder uma marca. O laco da fila processa os itens em
        // sequencia, entao isso nao acontece hoje; o dia em que houver
        // processamento paralelo por conversa, isto vira um jsonb_set no banco.
        const contextoNovo = q.contextoNovo;

        const { error: erroContexto } = await supabase
          .from('conversations')
          .update({ nina_context: contextoNovo })
          .eq('id', conversation.id)
          .eq('tenant_id', conversation.tenant_id);

        if (erroContexto) throw erroContexto;

        // O objeto em memoria acompanha: sem isto a contagem logo abaixo usaria o
        // estado anterior e bloquearia um handoff que acabou de ficar valido no
        // turno em que o lead respondeu a ultima pergunta.
        conversation.nina_context = contextoNovo;

        console.log(
          `[Nina] Qualificacao: marcadas ${chavesNovas.length} resposta(s) ` +
          `(${chavesNovas.join(', ')})${q.bloqueia ? `, pergunta "${q.perguntaPendente?.key}" feita pelo bloqueio (vez ${q.vezesFeita + 1})` : ''}` +
          `${q.perguntadasNovas.length ? `, perguntada(s) pelo modelo (${q.perguntadasNovas.join(', ')})` : ''} ` +
          `na conversa ${conversation.id}.`,
        );
      }
      // 17/11 (Cliente A): as duas liberacoes novas, so com o que aconteceu (sem texto do lead).
      if (q.liberadaPorPedidoHumano) {
        console.log(`[Nina] Qualificacao: lead pediu pessoa — handoff LIBERADO com pergunta pendente, conversa ${conversation.id}.`);
      }
      if (q.liberadaSemMensagem) {
        console.warn(
          `[Nina] Qualificacao: mensagem_se_faltar_pergunta ${q.liberadaPorPromessa ? 'prometia retorno da equipe' : 'vazia'} ` +
          `— handoff LIBERADO (nunca o texto cadastrado nem promessa sem passagem), conversa ${conversation.id}.`,
        );
      }
      // e76 4o ajuste (tech lead 23/11): pendente feita 2 vezes sem resposta -> passa com a tag
      // `qualificacao_incompleta`. Log so com a chave (nunca texto do cliente).
      if (q.liberadaPorIncompleta) {
        console.log(
          `[Nina] Qualificacao: pendente "${q.perguntaSemResposta?.key}" feita ${q.vezesFeita} vezes sem resposta — ` +
          `handoff LIBERADO (qualificacao incompleta), conversa ${conversation.id}.`,
        );
      }

      // ---- 2. CONTA E DECIDE (ja contado por `decidirQualificacao`) ---------
      respondidasNoTotal = q.respondidasNoTotal;
      qualificacaoCompletaNesteTurno =
        perguntasObrigatorias.length > 0 && q.chavesNovas.length > 0 && q.respondidasNoTotal === perguntasObrigatorias.length;
      if (q.bloqueia) {
        bloqueadoPorQualificacao = true;
        perguntaPendente = q.perguntaPendente;
        ponteDaRefeita = q.ponte;
      }
      perguntaSemResposta = q.perguntaSemResposta;
      passaSemPedido = q.passaSemPedido;
    } catch (erro) {
      console.error(
        `[Nina] Qualificacao: falha ao marcar/contar no tenant ${conversation.tenant_id} ` +
        `(conversa ${conversation.id}) — SEGUINDO O FLUXO ATUAL, a transferencia acontece. ` +
        `erro=${codigoNoLog(erro)}`,
      );
      bloqueadoPorQualificacao = false;
      perguntaPendente = null;
      ponteDaRefeita = false;
      perguntaSemResposta = null;
      passaSemPedido = false;
      qualificacaoCompletaNesteTurno = false;
    }
  }

  // HANDOFF AUTOMATICO AO FIM DA QUALIFICACAO (13/11, pedido do cliente). Antes o
  // servidor so LIBERAVA o handoff quando a qualificacao acabava e esperava o
  // modelo chamar `encerrar_para_vendedor` — se ele nao chamasse, o lead que ja
  // respondeu tudo continuava com a IA. Agora, no turno em que a ultima pergunta
  // obrigatoria e respondida, o servidor transfere: o caminho e o MESMO do handoff
  // pedido pelo modelo (mensagem determinada pelo codigo = `handoff_message` da
  // empresa, status human, dono pela `atribuir_vendedor`, card movido), so a
  // origem muda: `handoff_origin = 'qualificacao_completa'`. Empresa sem pergunta
  // obrigatoria: nada muda (handoff so pelo modelo, como hoje). O que vai para a
  // Anthropic nao muda: a decisao e depois da resposta.
  // Auditoria B 14/11 (1.2): NUNCA no turno de follow-up. Ali o lead nao disse nada;
  // uma marca do modelo nesse turno nao e resposta dele, e o follow-up viraria a
  // mensagem de passagem com a conversa indo para humano sem o lead ter falado.
  const handoffAutomatico = !ehFollowup && !handoffCall && qualificacaoCompletaNesteTurno;
  // 6o ajuste (tech lead 24/11, m13): a IA disse que a equipe confirma, sem pedir passagem e sem pergunta
  // obrigatoria pendente -> o codigo passa (motivo "a equipe confirma"; so a palavra no log).
  const passaEquipeConfirma = !ehFollowup && !handoffCall && rodada.qualificacaoDoCodigo.passaEquipeConfirma === true;
  if (passaEquipeConfirma) {
    console.log(`[Nina] a equipe confirma — handoff LIBERADO pelo codigo, conversa ${conversation.id} (tenant ${conversation.tenant_id}).`);
  }
  const encerrarParaVendedor = (!!handoffCall && !bloqueadoPorQualificacao) || handoffAutomatico || (passaSemPedido && !ehFollowup) ||
    passaEquipeConfirma;
  if (handoffAutomatico) {
    console.log(
      `[Nina] Qualificacao completa neste turno (${respondidasNoTotal}/${perguntasObrigatorias.length}) — ` +
      `handoff AUTOMATICO, conversa ${conversation.id} (tenant ${conversation.tenant_id}).`,
    );
  }

  if (bloqueadoPorQualificacao && perguntaPendente) {
    // IA-1 (D): A RESPOSTA E SO A MENSAGEM DO BLOQUEIO. O texto do modelo, que ao
    // chamar o handoff avisa que o vendedor vai assumir, sai — mantido, o lead lia
    // "vou te encaminhar agora" seguido da pergunta (QA 10/11). O tamanho
    // descartado vai para o log abaixo. A apresentacao, se faltar, entra depois.
    // 17/11 (Cliente A): a mensagem e a que o modelo escreveu na tool, na voz dele,
    // com os mesmos filtros do texto do modelo (antes: a pergunta cadastrada crua).
    const descartado = aiContent.length;
    // e76 3o ajuste (23/11): a mensagem do bloqueio passa pelo verificador. Ele SO acrescenta,
    // antes dela, a resposta a pergunta do cliente (ou "isso a equipe confirma"); a pergunta
    // pendente fica intacta, no fim. Log so com o desfecho e o tempo.
    const inicioDoBloqueio = Date.now();
    const doBloqueio = await verificarMensagemDoBloqueio({
      anthropicApiUrl: ANTHROPIC_API_URL, anthropicApiKey, modeloPrincipal: aiSettings.model,
      historico: conversationHistory, texto: respostaDoBloqueio(handoffCall), configuracao: rodada.configuracaoDoVerificador,
      ponte: ponteDaRefeita,
    });
    console.log(`[Nina] verificador_bloqueio=${doBloqueio.desfecho}${doBloqueio.recusa ? ` recusa=${doBloqueio.recusa}` : ''} promessa=${doBloqueio.tirouPromessa ? 1 : 0} ` +
      `ponte=${ponteDaRefeita ? 1 : 0} ms=${Date.now() - inicioDoBloqueio} conversa=${conversation.id} tenant=${tenantId}`);
    aiContent = semCarinha(semTravessao(semCodigoDeRastreio(doBloqueio.texto)));

    console.log(
      `[Nina] Handoff BLOQUEADO por qualificacao na conversa ${conversation.id} ` +
      `(tenant ${conversation.tenant_id}): ${respondidasNoTotal}/${perguntasObrigatorias.length} ` +
      `respondidas, urgencia=${handoffCall?.input?.urgencia ?? '(ausente)'}, ` +
      `proxima pergunta="${perguntaPendente.key}". motivo do modelo=${tamanhoNoLog(handoffMotivo)}, ` +
      `texto do modelo descartado (${descartado} caracteres).`,
    );

    // LOG DE AUDITORIA COM TRY/CATCH PROPRIO: falha aqui nao pode desfazer a
    // decisao que ja foi tomada. Colunas de etapa nulas — nao houve decisao de
    // etapa nenhuma, do mesmo jeito que nas linhas de fora do horario.
    try {
      const { error: erroLog } = await supabase
        .from('nina_stage_decision_log')
        .insert({
          tenant_id: conversation.tenant_id,
          contact_id: conversation.contact_id,
          conversation_id: conversation.id,
          deal_id: null,
          from_stage_id: null,
          suggested_stage_id: null,
          confidence: null,
          moved: false,
          outcome: 'handoff_bloqueado_qualificacao',
          reasoning:
            `transferencia cancelada: ${respondidasNoTotal} de ${perguntasObrigatorias.length} ` +
            `perguntas obrigatorias respondidas, pendente "${perguntaPendente.key}"`,
        });

      if (erroLog) {
        console.error(
          '[Nina] Qualificacao: falha ao gravar nina_stage_decision_log — bloqueio preservado:',
          codigoNoLog(erroLog),
        );
      }
    } catch (erroLog) {
      console.error(
        '[Nina] Qualificacao: excecao ao gravar nina_stage_decision_log — bloqueio preservado:',
        codigoNoLog(erroLog),
      );
    }
  }

  // Diagnostico unico, usado em toda falha desta function. Ele vai na mensagem do
  // erro, que o catch do loop grava em `error_message` da fila — sem stop_reason
  // e usage, "a Nina nao respondeu" nao tem como ser investigado depois: nao da
  // para saber se faltou cota, se a API recusou, ou se veio texto nenhum.
  const diag =
    `stop_reason=${aiData.stop_reason}` +
    `, stop_details=${JSON.stringify(aiData.stop_details ?? null)}` +
    `, usage=${JSON.stringify(aiData.usage ?? null)}` +
    `, blocos=${JSON.stringify(contentBlocks.map((b: any) => b.type))}`;

  // A recusa era LOGADA e o fluxo seguia: `aiContent` vinha vazio, a saudacao
  // fixa entrava no lugar e a fila era marcada `completed`. Ou seja, o sistema
  // afirmava sucesso de uma resposta que a API se negou a dar.
  if (aiData.stop_reason === 'refusal') {
    throw new NoRetryError(`Anthropic recusou a requisicao — ${diag}`);
  }

  // Truncamento nao era verificado em lugar nenhum. Duas razoes para barrar aqui,
  // ANTES do laco de tool calls logo abaixo:
  //   1. o texto truncado iria pela metade para o lead (ou vazio, virando a
  //      saudacao fixa) com a fila dizendo `completed`;
  //   2. o ultimo bloco pode ser um tool_use com input INCOMPLETO — executa-lo
  //      agendaria uma reuniao com dado pela metade. Um agendamento errado no
  //      calendario do cliente e pior que resposta nenhuma.
  if (aiData.stop_reason === 'max_tokens') {
    throw new NoRetryError(`Resposta truncada por max_tokens — ${diag}`);
  }

  console.log('[Nina] AI response received, content length:', aiContent?.length || 0);

  // Aqui ficava o laco que executava as tool calls de agendamento e, logo depois,
  // o ramo "sem texto mas com tool call que deu certo", que montava a confirmacao
  // do agendamento. Os dois sairam no B7b junto com as tools: sem ferramenta
  // oferecida nao chega bloco `tool_use`, e um laco que nunca roda e so um lugar
  // para alguem reintroduzir agendamento sem decisao.

  // A IA nao devolveu texto. Com as tools fora, este e o UNICO jeito de a
  // resposta sair vazia — antes havia o caso "texto vazio mas tool call que deu
  // certo", que era tratado acima e agora nao existe.
  // A saudacao fixa que ficava neste lugar era o pior caso do arquivo:
  // 'Olá! Como posso ajudar você hoje? 😊' ia para uma conversa JA EM ANDAMENTO
  // como se fosse resposta ao que o lead acabou de escrever — apresentacao no
  // meio do assunto, depois de o lead ter dito o que queria — e a fila era
  // marcada `completed`. Resposta vazia e falha, e falha se reporta.
  // AQUI FICAVA A SEGUNDA CHAMADA AO MODELO (B17 antigo).
  //
  // Ela existia por um motivo que deixou de existir: `tools` e oferecido sem
  // `tool_choice` (:938), entao o modelo podia responder SO com `tool_use`
  // (`blocos=["thinking","tool_use"]`, visto em producao) e o lead ficava sem
  // mensagem nenhuma. A segunda chamada devolvia o `tool_result` e pedia o texto.
  //
  // Agora o texto do handoff NAO vem mais do modelo: o B18, logo abaixo do guard,
  // descarta o que ele escreveu e monta a mensagem inteira no codigo. Manter a
  // segunda chamada seria gastar uma requisicao a Anthropic — e a latencia dela,
  // no meio de uma mensagem que o lead esta esperando — para produzir um texto que
  // a proxima linha joga fora.
  //
  // O buraco que ela tapava continua tapado, por outro caminho: o guard abaixo
  // deixou de abortar o handoff por falta de texto, porque falta de texto do
  // modelo deixou de ser falta de texto para o lead.
  // O GUARD PARA NO CAMINHO DO HANDOFF, E SO NELE.
  //
  // Ele existia para impedir o pior desfecho do B16: handoff gravado, conversa
  // calada (:797 barra o proximo turno) e lead olhando a tela sem ter sido
  // avisado de nada. Por isso lancava — deixando a conversa COM A NINA, com nada
  // enfileirado, para a proxima mensagem do lead voltar a ser respondida.
  //
  // O que mudou: com `encerrarParaVendedor`, o texto do lead nao vem mais do
  // modelo. O B18 abaixo descarta o que ele escreveu e monta a mensagem inteira
  // no codigo, entao `aiContent` vazio aqui NAO significa mais lead sem aviso —
  // significa so que o modelo chamou a tool sem escrever nada, que e justamente o
  // caso do lead que chega qualificado na primeira mensagem (o de anuncio, o mais
  // caro do funil). Abortar o handoff dele agora seria perde-lo por um motivo que
  // nao existe mais.
  //
  // Fora do handoff nada mudou: resposta vazia continua sendo falha, e falha se
  // reporta em vez de virar `completed` silencioso.
  if (!aiContent && !encerrarParaVendedor) {
    throw new NoRetryError(`IA devolveu resposta sem texto — ${diag}`);
  }

  if (!aiContent) {
    console.warn(
      `[Handoff] tool sem texto — o modelo chamou encerrar_para_vendedor e nao ` +
      `escreveu nada. O handoff SEGUE: a mensagem do lead e montada pelo codigo. ` +
      `conversation=${conversation.id}, motivo=${tamanhoNoLog(handoffMotivo)}, ${diag}`
    );
  }

  console.log('[Nina] Final response length:', aiContent.length);

  // TEMPO DE RESPOSTA E MARCACAO — as duas coisas so existem quando houve
  // mensagem do lead. Num follow-up nao ha "tempo de resposta": nao houve
  // pergunta. Gravar o intervalo desde outra coisa qualquer poluiria a metrica
  // com um numero que nao mede o que o nome diz.
  if (message) {
    const responseTime = Date.now() - new Date(message.sent_at).getTime();

    // Update original message as processed
    await supabase
      .from('messages')
      .update({
        processed_by_nina: true,
        nina_response_time: responseTime
      })
      .eq('id', message.id)
      .eq('tenant_id', tenantId);
  }

  // Add response delay if configured
  const delayMin = settings?.response_delay_min || 1000;
  const delayMax = settings?.response_delay_max || 3000;
  const delay = Math.random() * (delayMax - delayMin) + delayMin;

  // A NINA RESPONDE SEMPRE EM TEXTO. O ElevenLabs saiu do produto (decisao de
  // 09/09/2026) e com ele saiu o TTS inteiro: aqui havia um espelhamento —
  // audio do lead virava audio da Nina — com gate em `elevenlabs_api_key` e
  // fallback para texto em cada falha. Os tres caminhos (audio gerado, falha de
  // upload, falha de geracao) desembocavam em `queueTextResponse` ou nele
  // equivalente, entao o que sobra e o unico caminho que restou de pe.
  //
  // AUDIO DE ENTRADA NAO E AFETADO: ele continua chegando, sendo transcrito por
  // Grok STT (`message-grouper` -> `_shared/transcricao.ts`) e entrando no
  // contexto como texto. O que morreu e a resposta em audio.
  //
  // `audio_response_enabled` NUNCA foi lido por esta function — o gate era a
  // presenca da chave, nao o toggle. A coluna sai no passo do drop, junto com as
  // outras; o toggle da tela sai com o front.
  // B3 — QUANDO O VENDEDOR VOLTA.
  //
  // AQUI, E NAO NO BLOCO DE HANDOFF LA EMBAIXO. Aquele bloco roda DEPOIS desta
  // linha, e a ordem e deliberada (ver :1201-1205): a mensagem precisa estar em
  // `send_queue` antes de a conversa virar 'human'. Concatenar la mexeria num
  // texto que ja saiu. O gatilho e o mesmo `encerrarParaVendedor` da primeira
  // resposta do modelo — nenhuma decisao nova, nenhuma pergunta a mais.
  //
  // POS-PROCESSAMENTO PURO: o system prompt nao sabe que isto existe, o contrato
  // da tool nao muda, os guards nao mudam e o fluxo do tool_result nao muda. Se
  // esta linha sumir amanha, o handoff continua funcionando exatamente como hoje
  // — so volta a nao avisar o horario.
  //
  // Dentro do expediente a funcao devolve null e nada e acrescentado: prometer
  // "segunda as 9h" para quem escreveu terca as 10h seria pior que nao dizer
  // nada. Fuso, horarios e dias saem de `nina_settings` (NOT NULL, com default),
  // nunca do relogio do servidor — a function roda em UTC.
  // B18 — QUEM VAI ASSUMIR, E POR QUE O TEXTO DEIXOU DE SER DO MODELO.
  //
  // O texto do handoff era livre. O unico par nome/telefone que a Nina tem no
  // contexto e o DO PROPRIO LEAD (`cliente_nome`/`cliente_telefone`, :1826-1827),
  // entao quando ela resolvia nomear alguem, nomeava ele — aconteceu em producao.
  // Emendar a frase dela exigiria achar onde a frase comeca e termina dentro de
  // prosa sem delimitador: heuristica que volta a falhar na primeira frase fora do
  // padrao. Entao a MENSAGEM INTEIRA deste turno passa a ser nossa.
  //
  // Substituir tudo e exato, nao chute: o MANDATORY_APPEND manda escrever, neste
  // turno, so o aviso de transferencia e "nao escreva mais nada" depois
  // (:1786-1789), e a segunda chamada pede "APENAS a mensagem que o lead vai ler"
  // (:1099-1102). O que se perde e o caso em que ela respondeu algo antes de
  // transferir — decisao tomada: nenhum lead lendo nome inventado vale mais.
  //
  // SEM TELEFONE, NUNCA. Nem o do lead, nem o de ninguem: nao existe numero neste
  // texto, entao nao existe numero errado.
  //
  // ESCOLHA DO DONO SUBIU PARA CA. A RPC rodava la embaixo, depois do enqueue —
  // o nome nao existia ainda na hora de escrever. Subiu so a ESCOLHA; o
  // `status='human'` e o move do card continuam DEPOIS do `queueTextResponse`,
  // que e o invariante de :1199-1208. Duas consequencias, ambas deliberadas:
  //   1. o deal ganha dono mesmo que o move falhe logo abaixo. Antes a atribuicao
  //      dependia do move ter casado linha. Deal com dono no estagio anterior e
  //      pior que lead prometido a um vendedor que o card nao aponta.
  //   2. contato SEM deal agora tambem e citado (degrau do admin). Era o caso
  //      pior: handoff que saia sem ninguem.
  //
  // O `deal` e lido UMA vez, aqui, e o B16 reusa. Ler de novo la seria a mesma
  // pergunta com duas respostas possiveis no meio.
  let handoffDeal: { id: string; stage_id: string | null; tags?: string[] | null } | null = null;
  let handoffDealErro: any = null;

  // QUEM FICA COM A CONVERSA (B2.3). Decidido no bloco de handoff logo abaixo e
  // gravado no MESMO UPDATE que muda o status (:2165) — por isso vive aqui fora,
  // e nao dentro do `if`.
  //
  // O VALOR E SEMPRE UM `team_members.id`, nunca um `auth.users.id`. E o mesmo
  // namespace que a tela ja escreve e le nesta coluna (api.ts:2317-2334 grava o
  // mesmo id em `conversations.assigned_user_id` e em `deals.owner_id`, e o
  // Kanban le assim, Kanban.tsx:291-305). Misturar os dois faria a conversa
  // aparecer atribuida a um dono que nao existe na lista de membros.
  let responsavelId: string | null = null;
  let responsavelOrigemId: 'vendedor' | 'owner' | 'admin' | 'nenhum' = 'nenhum';

  if (encerrarParaVendedor) {
    // Mesma pergunta e mesmo criterio do B16: o deal MAIS RECENTE do contato, sem
    // filtro de estagio. `tenant_id` no WHERE porque isto roda com service_role e
    // RLS nao participa.
    const { data: dealLido, error: dealLidoErro } = await supabase
      .from('deals')
      .select('id, stage_id, tags')
      .eq('contact_id', conversation.contact_id)
      .eq('tenant_id', conversation.tenant_id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    handoffDeal = dealLido ?? null;
    handoffDealErro = dealLidoErro ?? null;

    // SDR ROUTER (13/11, pedido do cliente): a RPC `atribuir_vendedor` escolhe e
    // GRAVA o dono do negocio e da conversa numa transacao so, com trava por
    // empresa — dois handoffs ao mesmo tempo nao caem no mesmo vendedor por
    // corrida. Substitui a `assign_deal_least_loaded` e a cascata owner->admin
    // que viviam aqui (a do admin escolhia ate admin 'disabled' da Wolf); a regra
    // inteira esta na migration 20261113150000: ja tem dono -> nao reatribui;
    // agent ativo com menos negocios abertos; sem agent -> owner, depois admin;
    // nunca equipe Wolf nem viewer. O aviso ao escolhido e o gatilho que ja existe
    // (`notificar_atribuicao`); ninguem elegivel -> owner/admin recebem
    // `lead_sem_vendedor`.
    //
    // FALHA ABERTA, como o resto do caminho: erro aqui nao segura a transferencia;
    // o lead recebe a mensagem e a conversa fica sem dono (log abaixo).
    try {
      const { data: atribuicao, error: erroAtribuicao } = await supabase.rpc('atribuir_vendedor', {
        p_tenant_id: conversation.tenant_id,
        p_conversation_id: conversation.id,
        p_deal_id: handoffDeal?.id ?? null,
      });
      if (erroAtribuicao) throw erroAtribuicao;
      const a = (atribuicao ?? {}) as { conversa?: string | null; negocio?: string | null; origem?: string };
      // Revisao C (R4): origem 'nenhum' (ou ausente) = ninguem elegivel, mesmo que venha
      // um id (dono inelegivel que ficou na conversa): texto NEUTRO, ninguem citado.
      responsavelId = a.origem && a.origem !== 'nenhum' ? (a.conversa ?? a.negocio ?? null) : null;
      responsavelOrigemId = a.origem === 'owner' || a.origem === 'admin' ? a.origem : responsavelId ? 'vendedor' : 'nenhum';
      console.log(
        `[Nina] Handoff: atribuir_vendedor origem=${a.origem ?? '?'} conversa=${a.conversa ?? '(nenhum)'} ` +
        `negocio=${a.negocio ?? '(nenhum)'} deal=${handoffDeal?.id ?? '(sem deal)'} tenant ${conversation.tenant_id}.`
      );
    } catch (erro) {
      console.error(
        `[Handoff] atribuir_vendedor falhou no tenant ${conversation.tenant_id} — a transferencia SEGUE, ` +
        `a conversa fica sem dono. erro=${codigoNoLog(erro)}`
      );
    }

    // Quem a mensagem diz que vai atender e quem ficou com a conversa.
    const responsavel = await nomeDoResponsavel(supabase, conversation.tenant_id, responsavelId);

    console.log(
      `[Handoff] responsavel da conversa ${conversation.id}: ` +
      `${responsavelId ?? '(nenhum)'} (origem=${responsavelOrigemId}).`
    );

    // ------------------------------------------------------------------------
    // O PROXIMO HORARIO, CALCULADO ANTES DO TEXTO
    // ------------------------------------------------------------------------
    // O calculo era feito DEPOIS de montar a mensagem, porque so servia ao aviso
    // colado no fim dela. Agora o `{proximo_horario}` da `handoff_message` do
    // tenant tambem depende dele, e o texto nao pode ser montado antes de existir
    // o valor que ele interpola. O calculo em si nao mudou: mesma consulta, mesma
    // funcao, mesmo tratamento de erro.
    //
    // O HORARIO VEM DE `nina_business_hours`, UMA LINHA POR DIA.
    //
    // Ler `business_hours_start/end` aqui passaria a ser ler o CACHE derivado
    // (20260917120000), que achata o sabado no horario da semana — e era
    // justamente isso que fazia a frase abaixo mentir. Uma consulta a mais por
    // handoff, evento raro, para o aviso sair com o horario do dia certo.
    //
    // `.eq('is_closed', false)`: o calculo recebe SO os dias abertos, porque
    // dia ausente da lista e dia fechado. Filtrar aqui e nao la mantem a regra
    // de "o que e um dia fechado" no SQL, junto do CHECK que a garante.
    type DiaAberto = { weekday: number; opens_at: string; closes_at: string };
    let slot: ReturnType<typeof nextBusinessSlot> = null;
    let diasAbertosDoTenant: number[] = [];

    try {
      const { data: diasAbertos, error: erroHorario } = await supabase
        .from('nina_business_hours')
        .select('weekday, opens_at, closes_at')
        .eq('tenant_id', conversation.tenant_id)
        .eq('is_closed', false)
        .order('weekday', { ascending: true });

      if (erroHorario) throw erroHorario;

      const dias: DiaAberto[] = (diasAbertos ?? []) as DiaAberto[];
      diasAbertosDoTenant = dias.map((d) => d.weekday);

      slot = nextBusinessSlot(new Date(), {
        timezone: settings?.timezone || 'America/Sao_Paulo',
        days: dias.map((d) => ({
          weekday: d.weekday,
          opens: d.opens_at,
          closes: d.closes_at,
        })),
      });
    } catch (slotErr) {
      // Fuso invalido em `nina_settings`, horario fora de formato. O lead nao
      // pode ficar sem a mensagem de transferencia por causa do aviso que so a
      // complementa — segue sem ele, e o `{proximo_horario}` cai na forma neutra.
      console.error(`[Handoff] falha ao calcular o proximo horario comercial: erro=${codigoNoLog(slotErr)}`);
    }

    // ------------------------------------------------------------------------
    // A PASSAGEM (e86, 24/11, Pessoa A): a BASE e o texto gravado de hoje (`baseDaPassagem`,
    // _shared/rodada-ia.ts: `handoff_message` do tenant com `{nome_atendente}`/`{proximo_horario}`,
    // ou a frase padrao, mais o aviso de retorno fora do expediente). A IA molda a base ao que foi
    // conversado, numa bolha so, e o codigo confere (nome, horario, promessa, preco, prazo,
    // agendamento, pergunta); falha, erro ou mais de 5 s: vai a BASE, como hoje. Log so com o
    // desfecho e o tempo.
    // ------------------------------------------------------------------------
    const base = baseDaPassagem({
      handoffMessage: settings?.handoff_message, nome: responsavel.nome, slot, settings, diasAbertos: diasAbertosDoTenant,
    });
    const inicioDaPassagem = Date.now();
    const passagem = await mensagemDePassagem({
      anthropicApiUrl: ANTHROPIC_API_URL, anthropicApiKey, modeloPrincipal: aiSettings.model,
      base: base.texto, padrao: base.padrao,
      historico: conversationHistory,
      nomesPermitidos: [nomeDoAgente ?? '', nomeDaEmpresa ?? ''],
    });
    console.log(
      `[Handoff] texto do modelo descartado (${aiContent.length} caracteres) — passagem=${passagem.desfecho} ` +
      `ms=${Date.now() - inicioDaPassagem} responsavel=${responsavel.origem}${responsavel.nome ? '' : ' (generico)'}, ` +
      `base=${base.doTenant ? 'handoff_message do tenant' : 'padrao'}, fora_do_expediente=${slot ? 1 : 0}, conversation=${conversation.id}.`
    );
    aiContent = passagem.texto;
  }

  // Mesma condicao do carimbo abaixo: o prefixo entra exatamente no turno que
  // vai carimbar `ai_intro_sent_at`, e o carimbo continua depois do enqueue.
  // IA-1: ANTES do aviso, para o prefixo ir no texto do modelo e nao no aviso.
  if (precisaApresentar && !encerrarParaVendedor) {
    aiContent = garantirApresentacao(aiContent, nomeDoAgente, nomeDaEmpresa);
  }


  await queueTextResponse(supabase, conversation, message, aiContent, settings, aiSettings, delay, item.id);

  // e86 (24/11, Pessoa A): o aviso de fora do horario no comeco da conversa acabou para todas as
  // empresas (sem carimbo de `off_hours_notified_at` nem log `off_hours_*`); o horario so aparece
  // na mensagem de passagem.

  // CARIMBO DA APRESENTACAO — DEPOIS DO ENFILEIRAMENTO, E SO SE O LEAD VAI LER.
  //
  // A ORDEM: a resposta ja esta na `send_queue` quando esta linha roda. Carimbar
  // antes faria um erro no enqueue marcar a conversa como apresentada sem o lead
  // ter recebido nada — e, como a condicao e `IS NULL`, a apresentacao nunca mais
  // aconteceria. Depois, o pior caso e o oposto e e recuperavel: a mensagem sai e
  // o carimbo falha, entao o turno seguinte apresenta de novo. Barulho, nao perda.
  //
  // `!encerrarParaVendedor`: quando o handoff acontece, o bloco acima DESCARTOU o
  // texto do modelo e o lead recebe o aviso de transferencia escrito em codigo —
  // a apresentacao nao chegou nele. Carimbar ali contaria uma apresentacao que
  // nao existiu. Quando o guard de qualificacao CANCELA o handoff (B2.1),
  // `encerrarParaVendedor` ja e false aqui e o carimbo acontece normalmente,
  // porque nesse caminho o texto do modelo e o que sai.
  //
  // O AVISO DE FORA DO HORARIO NAO INTERFERE AQUI: ele nao substitui mais a
  // resposta, so anda junto dela. A apresentacao chegou ao lead na mesma
  // mensagem, entao o carimbo continua valendo pelo mesmo motivo de antes.
  if (precisaApresentar && !encerrarParaVendedor) {
    try {
      const { error: erroCarimbo } = await supabase
        .from('conversations')
        .update({ ai_intro_sent_at: new Date().toISOString() })
        .eq('id', conversation.id)
        .eq('tenant_id', conversation.tenant_id);

      if (erroCarimbo) throw erroCarimbo;

      console.log(
        `[Nina] Apresentacao enviada na conversa ${conversation.id} ` +
        `(tenant ${conversation.tenant_id}) — ai_intro_sent_at carimbado.`,
      );
    } catch (erro) {
      // Nao derruba o turno: a resposta ja foi enfileirada e o lead vai le-la.
      console.error(
        `[Nina] Apresentacao: resposta ENFILEIRADA mas ai_intro_sent_at NAO gravado na ` +
        `conversa ${conversation.id} — o proximo turno vai se apresentar de novo. ` +
        `erro=${codigoNoLog(erro)}`,
      );
    }
  }

  // --------------------------------------------------------------------------
  // B16 — O HANDOFF, E POR QUE ELE E A ULTIMA COISA A ACONTECER
  // --------------------------------------------------------------------------
  // A ORDEM E O DESENHO INTEIRO: a mensagem de aviso ja esta em `send_queue`
  // quando esta linha roda. Se fosse antes, um erro no enqueue deixaria a
  // conversa marcada 'human' com o lead nunca avisado — a Nina calaria no meio da
  // frase. Aqui o pior caso e o oposto e e recuperavel: a mensagem sai, o UPDATE
  // falha, e a conversa continua com a Nina ate alguem assumir pelo botao.
  //
  // NAO LANCA se o UPDATE falhar. A mensagem ja esta enfileirada; lancar faria o
  // loop da fila reprocessar a mesma mensagem do lead e a Nina responderia duas
  // vezes. Erro alto no log e seguir e melhor que resposta duplicada no WhatsApp
  // do lead.
  //
  // O `.eq('tenant_id')` NAO E DECORACAO: esta function roda com service_role, a
  // RLS nao participa, e sem ele um `conversation.id` errado escreveria na
  // conversa de outro cliente. O escopo de tenant aqui e este `.eq`, nao policy.
  //
  // `handoff_origin: 'ai'` sai junto com `status` no MESMO UPDATE, nao em dois:
  // o trigger `mark_conversation_handoff` (20260824210000:89) e BEFORE UPDATE e
  // carimba `handoff_at` na transicao de status — as duas colunas e o carimbo
  // ficam consistentes num unico ponto no tempo.
  if (encerrarParaVendedor) {
    // `assigned_user_id` NO MESMO UPDATE, pela mesma razao do `handoff_origin`:
    // a conversa passa a ser de um humano e a ter um dono no mesmo instante. Em
    // dois updates existiria uma janela — curta, mas real — em que a conversa
    // aparece na tela como 'human' e sem responsavel, que e exatamente o estado
    // que este passo veio corrigir.
    //
    // A COLUNA SO ENTRA NO PAYLOAD QUANDO HA QUEM GRAVAR. Mandar `null` quando a
    // cascata nao achou ninguem apagaria uma atribuicao feita a mao antes do
    // handoff — a Nina nao sabe mais que o humano que atribuiu.
    const atualizacaoDoHandoff: {
      status: string;
      handoff_origin: string;
      assigned_user_id?: string;
      tags?: string[];
    } = { status: 'human', handoff_origin: handoffAutomatico ? 'qualificacao_completa' : 'ai' };

    if (responsavelId) {
      atualizacaoDoHandoff.assigned_user_id = responsavelId;
    }

    // 17/11 (Cliente A): o lead PEDIU uma pessoa -> tag `pediu_humano` na conversa (neste
    // UPDATE) e no negocio (logo abaixo), que e o que a tela mostra. So acrescenta:
    // as tags que ja existem ficam. Le as tags carregadas neste turno (leitura-
    // modificacao-escrita: uma tag posta a mao nos segundos do turno pode se perder).
    // e76 4o ajuste (tech lead 23/11): a pendente feita 2 vezes sem resposta passa com a tag
    // `qualificacao_incompleta`, pelo mesmo caminho (a pergunta visivel fica para a §8).
    const tagsNovas = [
      ...(pedidoHumano ? ['pediu_humano'] : []),
      ...(perguntaSemResposta && !handoffAutomatico ? ['qualificacao_incompleta'] : []),
    ];
    const comTag = (tags: unknown): string[] | null => {
      const atuais = Array.isArray(tags) ? tags.filter((t): t is string => typeof t === 'string') : [];
      const faltam = tagsNovas.filter((t) => !atuais.includes(t));
      return faltam.length ? [...atuais, ...faltam] : null;
    };
    const tagsDaConversa = comTag(conversation.tags);
    if (tagsDaConversa) atualizacaoDoHandoff.tags = tagsDaConversa;

    const { data: handoffRow, error: handoffError } = await supabase
      .from('conversations')
      .update(atualizacaoDoHandoff)
      .eq('id', conversation.id)
      .eq('tenant_id', conversation.tenant_id)
      .select('id')
      .maybeSingle();

    const tagsDoNegocio = handoffDeal ? comTag(handoffDeal.tags) : null;
    if (tagsDoNegocio) {
      // TRY/CATCH PROPRIO: a tag nao desfaz nem segura a transferencia.
      try {
        const { error: erroTag } = await supabase
          .from('deals')
          .update({ tags: tagsDoNegocio })
          .eq('id', handoffDeal!.id)
          .eq('tenant_id', conversation.tenant_id);
        if (erroTag) console.error(`[Nina] Handoff: tag(s) ${tagsNovas.join(',')} NAO gravada(s) no negocio — erro=${codigoNoLog(erroTag)}`);
      } catch (erroTag) {
        console.error(`[Nina] Handoff: excecao na(s) tag(s) ${tagsNovas.join(',')} do negocio — erro=${codigoNoLog(erroTag)}`);
      }
    }

    // O CADASTRO DO TENANT VIRA LINHA DE LOG, e nao so console: 'handoff_fallback_owner'
    // quando a conversa foi parar no owner ou no admin porque nao havia vendedor
    // sorteavel, e 'handoff_sem_responsavel' quando nao havia ninguem — que e o
    // unico caso em que a conversa fica sem dono e o unico que a CS precisa
    // enxergar para arrumar o cadastro. Handoff normal (origem 'vendedor') nao
    // escreve nada: nao ha o que corrigir.
    if (responsavelOrigemId !== 'vendedor') {
      try {
        const { error: erroLogResponsavel } = await supabase
          .from('nina_stage_decision_log')
          .insert({
            tenant_id: conversation.tenant_id,
            contact_id: conversation.contact_id,
            conversation_id: conversation.id,
            deal_id: handoffDeal?.id ?? null,
            from_stage_id: null,
            suggested_stage_id: null,
            confidence: null,
            moved: false,
            outcome: responsavelId ? 'handoff_fallback_owner' : 'handoff_sem_responsavel',
            reasoning: responsavelId
              ? `sem vendedor sorteavel — conversa atribuida ao ${responsavelOrigemId} do tenant`
              : 'sem vendedor, sem owner e sem admin em team_members — conversa sem responsavel',
          });

        if (erroLogResponsavel) {
          console.error(
            '[Nina] Handoff: falha ao gravar nina_stage_decision_log do responsavel — handoff preservado:',
            codigoNoLog(erroLogResponsavel),
          );
        }
      } catch (erroLogResponsavel) {
        console.error(
          '[Nina] Handoff: excecao ao gravar nina_stage_decision_log do responsavel — handoff preservado:',
          codigoNoLog(erroLogResponsavel),
        );
      }
    }

    if (handoffError || !handoffRow) {
      console.error(
        `[Nina] HANDOFF NAO GRAVADO na conversa ${conversation.id} — a mensagem de aviso JA FOI ` +
        `enfileirada, entao o lead vai ler que o vendedor assume, mas a conversa segue com a Nina. ` +
        `Assumir pelo botao resolve. motivo=${tamanhoNoLog(handoffMotivo)}, ` +
        `erro=${handoffError ? codigoNoLog(handoffError) : 'nenhuma_linha'}`
      );
    } else {
      console.log(
        `[Nina] Handoff automatico: conversa ${conversation.id} -> status=human, handoff_origin=${atualizacaoDoHandoff.handoff_origin}, ` +
        `assigned_user_id=${responsavelId ?? 'NULL (sem responsavel no cadastro)'} ` +
        `(origem=${responsavelOrigemId}). motivo=${tamanhoNoLog(handoffMotivo)}`
      );

      // ------------------------------------------------------------------------
      // O HANDOFF MOVE O CARD. Regra do produto: handoff e "chegar no ultimo
      // estagio gerido pela IA" sao o MESMO evento — dali em diante e o vendedor.
      // Antes disso eram duas decisoes independentes, de dois modelos com contexto
      // diferente: esta function decidia passar pro vendedor (tool acima), e o
      // analyze-conversation decidia estagio com UMA troca e confianca
      // auto-declarada (:426 de la). Discordaram: lead entregue ao vendedor com o
      // card parado em Qualificacao. E depois do handoff o analyze nem roda mais
      // para esta conversa (processQueueItem:797 sai por status !== 'nina'), entao
      // este e o ultimo turno em que algo automatico toca o card.
      //
      // DESTINO DERIVADO DO DADO: estagio ATIVO com is_ai_managed=true E
      // is_system=false de MAIOR position do tenant. Nao e indice fixo nem
      // titulo — o cliente renomeia e reordena o funil. Nao move para o estagio
      // SEGUINTE ao gerido (Fechamento) porque isso saltaria a Proposta, que e
      // onde o vendedor pega o lead.
      //
      // >>> POR QUE `is_system=false` TAMBEM NO ALVO. O PipelineSettingsModal
      // >>> deixa marcar is_ai_managed em QUALQUER estagio, terminais inclusive,
      // e Ganho/Perdido sao os de maior position no seed
      // (20260821110000:104-107). Um clique errado na tela e "maior position com
      // is_ai_managed" passa a ser Ganho — e todo handoff daquele tenant marca o
      // lead como ganho. Terminal nunca e destino automatico. Se a intersecao
      // ficar vazia, cai no console.warn nominal logo abaixo e nada se move.
      //
      // QUAL DEAL. `conversations` nao tem deal_id, so contact_id (conferido:
      // a tabela nao tem essa coluna) — e um contato pode ter mais de um deal,
      // que e caso previsto desde que existe atribuicao por campanha
      // (deals.ad_campaign_id / external_lead_id, 20260826160000). O criterio do
      // sistema para "o deal deste contato" e UM: o mais recente por
      // `created_at`, sem filtro — identico ao do analyze-conversation
      // (:133-139 de la). A elegibilidade e conferida DEPOIS, sobre esse deal.
      //
      // >>> A ORDEM IMPORTA E FOI ERRADA ANTES. Filtrar por estagio elegivel no
      // >>> SELECT e depois pegar o mais recente responde outra pergunta: "o mais
      // recente DENTRE os movivies". Se o deal mais recente do contato ja esta no
      // alvo, adiante, ou em Ganho, o de tras aparece como resposta e e movido —
      // o handoff acaba mexendo num card que nao e o da conversa. Mover o
      // segundo-mais-recente e inventar um deal. Se o mais recente nao for
      // elegivel, NADA se move e o log diz em que estagio ele esta.
      //
      // QUAIS ESTAGIOS SAO ELEGIVEIS — dois predicados, nenhum titulo, nenhum
      // indice:
      //   - `is_system = false`. O seed marca `true` so em Ganho/Perdido
      //     (20260821110000:104-107), a tela cria sempre `false` (api.ts:825) e
      //     e por is_system que `getSystemStageIds` acha won/lost (api.ts:44-45).
      //     `won_at`/`lost_at` NAO servem no lugar: arrastar o card no Kanban
      //     para Ganho (`moveDealStage`, api.ts:1040-1058) nao os preenche.
      //   - `position < alvo.position`. So avanca: nao puxa de volta um deal que
      //     o vendedor ja empurrou para Fechamento.
      //
      // >>> POR QUE NAO E "SO ESTAGIOS GERIDOS PELA IA" — o furo que essa versao
      // >>> teria. O trigger `auto_create_deal_on_contact` cria TODO card no
      // primeiro estagio por position (20260715032159:47-49, `ORDER BY position
      // ASC LIMIT 1`), ou seja pos0, que e `is_ai_managed=false` no seed e nos
      // dois tenants. Se a Nina fizer handoff no PRIMEIRO turno, o card ainda
      // esta em pos0 quando esta linha roda — o analyze-conversation, que
      // poderia te-lo movido para pos1, so dispara depois, no waitUntil la
      // embaixo. Filtrar por `is_ai_managed` deixaria justamente esse lead
      // parado em Novos Leads com o vendedor ja avisado: pior que o bug
      // original, porque parece consertado. `position < alvo` cobre pos0.
      // (Nao ha linha no banco que prove ESTE estado: os handoffs existentes
      // estao todos em pos1 ou adiante. O que prova e o codigo do trigger mais
      // a ordem das chamadas aqui.)
      //
      // Zero candidatos = sucesso (ja esta no alvo/adiante, ou so ha terminais),
      // nao erro. So `stage_id`, nunca `deals.stage` — aquela coluna tem quatro
      // vocabularios vivos no banco e nenhum leitor no src/.
      //
      // service_role, RLS nao participa: o escopo de tenant e o `.eq('tenant_id')`
      // em TODAS as queries — sem ele o alvo poderia ser estagio de outro
      // cliente, ou o UPDATE alcancar deal de outro.
      //
      // Falha aqui NAO derruba o handoff: status='human' ja esta gravado e a
      // mensagem ja saiu. Erro alto no log; o vendedor arrasta o card na mao.
      try {
        // UMA ida ao banco pelos estagios: todos os ATIVOS do tenant. O alvo e o
        // conjunto elegivel saem da MESMA lista, em memoria — buscar o alvo com
        // `limit(1)` e depois os elegiveis de novo seria a mesma pergunta duas
        // vezes, com a chance de as duas respostas divergirem no meio.
        const { data: stages, error: stagesError } = await supabase
          .from('pipeline_stages')
          .select('id, title, position, is_ai_managed, is_system')
          .eq('tenant_id', conversation.tenant_id)
          .eq('is_active', true)
          .order('position', { ascending: false });

        // O alvo e o PRIMEIRO gerido pela IA E NAO-TERMINAL nesta lista — que ja
        // vem ordenada por position DESC, entao "primeiro" e "de maior position".
        // `is_system !== true` aqui e o que impede Ganho de virar destino quando
        // alguem marca is_ai_managed nele pela tela.
        const targetStage = (stages || []).find(
          (s: any) => s.is_ai_managed === true && s.is_system !== true
        ) || null;

        if (stagesError) {
          console.error(
            `[Nina] Handoff: falha ao ler pipeline_stages do tenant ${conversation.tenant_id} — ` +
            `card NAO movido. erro=${codigoNoLog(stagesError)}`
          );
        } else if (!targetStage) {
          console.warn(
            `[Nina] Handoff: tenant ${conversation.tenant_id} nao tem estagio ativo com ` +
            `is_ai_managed=true e is_system=false — card NAO movido (conversa ${conversation.id}).`
          );
        } else {
          const elegiveis = (stages || [])
            .filter((s: any) => s.is_system !== true && Number(s.position) < Number(targetStage.position))
            .map((s: any) => s.id);

          if (elegiveis.length === 0) {
            console.log(
              `[Nina] Handoff: tenant ${conversation.tenant_id} nao tem estagio anterior a ` +
              `"${targetStage.title}" (pos ${targetStage.position}) fora dos terminais — nada a mover.`
            );
          } else {
            // O DEAL JA FOI LIDO NO B18, antes do enqueue — mesma pergunta e
            // mesmo criterio: o MAIS RECENTE do contato, SEM filtro de estagio
            // ("qual e o deal desta conversa", nao "qual da pra mover"; filtrar
            // antes trocaria a resposta pelo deal de tras quando o mais recente ja
            // passou do alvo). Reusar em vez de reler: duas leituras da mesma
            // pergunta podem divergir no meio, e o dono ja foi gravado sobre a
            // primeira.
            const deal = handoffDeal;
            const dealError = handoffDealErro;

            const dealElegivel = !!deal && elegiveis.includes(deal.stage_id);

            if (dealError) {
              console.error(
                `[Nina] Handoff: falha ao achar o deal do contato ${conversation.contact_id} — ` +
                `card NAO movido. erro=${codigoNoLog(dealError)}`
              );
            } else if (!deal) {
              // NAO e erro: o contato nao tem deal nenhum (tenant sem estagio
              // ativo na hora em que o contato nasceu, ou deal apagado na mao).
              console.log(
                `[Nina] Handoff: contato ${conversation.contact_id} nao tem deal — nada a mover.`
              );
            } else if (!dealElegivel) {
              // O deal da conversa ja esta no alvo, adiante, ou num terminal.
              // Sucesso, nao erro — e ninguem toca no deal anterior do contato.
              // Log NOMINAL: sem o titulo, "nao elegivel" nao diz se o vendedor
              // ja levou o card ou se o tenant esta com o funil torto.
              const atual = (stages || []).find((s: any) => s.id === deal.stage_id) || null;
              const ondeEsta = atual
                ? `"${atual.title}" (pos ${atual.position}${atual.is_system === true ? ', terminal' : ''})`
                : `estagio ${deal.stage_id ?? 'nulo'} (inativo ou fora da lista do tenant)`;
              console.log(
                `[Nina] Handoff: deal mais recente ${deal.id} do contato ${conversation.contact_id} ` +
                `em ${ondeEsta}, nao elegivel para "${targetStage.title}" (pos ${targetStage.position}) — ` +
                `nada movido.`
              );
            } else {
              // A ELEGIBILIDADE SE REPETE NO WHERE. Entre o SELECT acima e este
              // UPDATE cabe outro escritor — o vendedor arrastando o card para
              // Ganho no Kanban, o analyze-conversation do turno anterior. So
              // `.neq(stage_id, alvo)` deixava a corrida passar: o deal ja estava
              // em Ganho e o UPDATE o REABRIA em Proposta. `.in(stage_id,
              // elegiveis)` faz o banco reavaliar a mesma condicao no momento da
              // escrita (e ja contem o `.neq`: o alvo tem position igual a si
              // mesmo, entao nunca esta em `elegiveis`). Quem perde a corrida
              // casa zero linhas — sucesso logado, nao erro. Num `if` sobre a
              // linha lida em memoria, os dois escritores passariam.
              const { data: moved, error: moveError } = await supabase
                .from('deals')
                .update({ stage_id: targetStage.id })
                .eq('id', deal.id)
                .eq('tenant_id', conversation.tenant_id)
                .in('stage_id', elegiveis)
                .select('id');

              if (moveError) {
                // D30: so o codigo — a linha recusada de `deals` traz title/company/notes do lead.
                console.error(
                  `[Nina] Handoff: falha ao mover o deal ${deal.id} do contato ${conversation.contact_id} ` +
                  `para "${targetStage.title}" (pos ${targetStage.position}) — erro=${codigoNoLog(moveError)}`
                );
              } else if (!moved || moved.length === 0) {
                console.log(
                  `[Nina] Handoff: deal ${deal.id} saiu dos estagios elegiveis entre o SELECT e o ` +
                  `UPDATE (outro escritor chegou antes) — nao movido para "${targetStage.title}" ` +
                  `(pos ${targetStage.position}). Nao e erro.`
                );
              } else {
                console.log(
                  `[Nina] Handoff: deal ${deal.id} do contato ${conversation.contact_id} -> ` +
                  `"${targetStage.title}" (pos ${targetStage.position}, ${targetStage.id}).`
                );

                // A DISTRIBUICAO NAO MORA MAIS AQUI. Ela subiu para o B18, antes
                // do `queueTextResponse`, porque o nome do vendedor precisa
                // existir na hora de escrever a mensagem — e nao adianta escolher
                // o dono depois de o lead ja ter lido quem vai atende-lo.
                //
                // O que se perdeu ao subir: a garantia de que so um deal JA MOVIDO
                // ganha dono. Agora o deal pode ficar com dono e nao se mover (os
                // dois ramos acima). Trocado de proposito — lead prometido a um
                // vendedor que o card nao aponta e pior que card no estagio
                // anterior com dono certo, e o log acima nomeia os dois casos.
              }
            }
          }
        }
      } catch (moveErr) {
        console.error(`[Nina] Handoff: excecao ao mover o card — handoff mantido: erro=${codigoNoLog(moveErr)}`);
      }
    }
  }

  // --------------------------------------------------------------------------
  // Chamadas de background: as duas vao dentro de EdgeRuntime.waitUntil.
  //
  // Sem isso sao `fetch` disparados e abandonados: a function devolve a
  // resposta, o isolate e encerrado e o fetch pendente pode ser abortado junto —
  // com o proprio `.catch` morrendo sem registrar nada. Perda intermitente e
  // silenciosa: a de baixo custa a memoria do lead e a movimentacao do deal; a
  // de cima custa A RESPOSTA AO LEAD, que simplesmente nao sai.
  //
  // Nao e padrao novo: e o que as outras tres functions do repo ja fazem —
  // whatsapp-webhook:290, zapi-webhook:269 e message-grouper:351. O
  // nina-orchestrator era o unico de fora, e o unico que faz DUAS chamadas de
  // background.
  //
  // ATENCAO: waitUntil NAO e retry. Ele impede o aborto imediato; se a chamada
  // falhar, continua ninguem redisparando. O varredor com claim atomico sobre as
  // filas (Passo 7) segue sendo necessario e nao e substituido por isto.
  // --------------------------------------------------------------------------
  const waitUntil = (p: Promise<any>) => {
    const rt = (globalThis as any).EdgeRuntime;
    if (rt?.waitUntil) { rt.waitUntil(p); } else { void p; }
  };

  // Trigger whatsapp-sender — e esta que entrega a resposta ao lead.
  try {
    const senderUrl = `${supabaseUrl}/functions/v1/whatsapp-sender`;
    console.log('[Nina] Triggering whatsapp-sender at:', senderUrl);

    waitUntil(
      fetch(senderUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${supabaseServiceKey}`
        },
        // `tenant_id` do item: o sender so reivindica a fila deste tenant
        // (whatsapp-sender/filtro.ts). Sem ele, a resposta da Nina de um cliente
        // drenava a fila de todos e gastava retentativas alheias (27/10).
        body: JSON.stringify({ triggered_by: 'nina-orchestrator', tenant_id: item.tenant_id }),
        signal: AbortSignal.timeout(TEMPO_LIMITE.edgeMs), // 17/11, _shared/tempo-limite.ts
      }).catch(err => console.error(`[Nina] Error triggering whatsapp-sender: erro=${codigoNoLog(err)}`))
    );
  } catch (err) {
    console.error(`[Nina] Failed to trigger whatsapp-sender: erro=${codigoNoLog(err)}`);
  }

  // Trigger analyze-conversation
  waitUntil(
    fetch(`${supabaseUrl}/functions/v1/analyze-conversation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${supabaseServiceKey}`
      },
      signal: AbortSignal.timeout(TEMPO_LIMITE.edgeMs), // 17/11, _shared/tempo-limite.ts
      body: JSON.stringify({
        contact_id: conversation.contact_id,
        conversation_id: conversation.id,
        // Num follow-up nao existe fala do lead neste turno. Vai `null`, e nao
        // string vazia nem texto inventado: o analyze precisa poder distinguir
        // "o lead nao disse nada" de "o lead disse ''".
        user_message: message?.content == null ? null : textoParaIA(message.content, true),
        ai_response: aiContent,
        current_memory: clientMemory,
        // HISTORICO DA CONVERSA. Antes o analyze-conversation via UMA troca
        // (user_message + ai_response) e nunca a conversa — e extraia interesses,
        // dores e score de um "oi". `rawHistory` (query em :838-843, montagem em
        // :846-851) ja esta nesta funcao: as ultimas 40 mensagens por
        // `created_at` ASC, {role, content}, com a fala atual do lead incluida.
        // Zero query nova. A resposta da Nina deste turno ainda NAO esta em
        // `messages` (quem grava e o whatsapp-sender, no envio), por isso
        // `ai_response` continua indo separado.
        //
        // `rawHistory` e nao `conversationHistory` (:902): aquele perde a cauda
        // 'assistant' por exigencia de prefill da API, que aqui nao se aplica —
        // o analyze renderiza o historico como TEXTO dentro de uma unica
        // mensagem 'user'. O campo e opcional do lado de la: ausente/vazio, ele
        // cai no formato antigo com log.
        history: rawHistory,
        // ULTIMA CHANCE DE ESCREVER A MEMORIA DESTA CONVERSA. Quando a IA chamou
        // encerrar_para_vendedor, a conversa passa a status='human' e nenhuma
        // mensagem seguinte volta a acionar a Nina (processQueueItem:797 sai
        // antes), entao esta e a ultima vez que a memoria do lead e atualizada.
        // Sem isto, o vendedor recebe o card com o que se sabia duas mensagens
        // atras — foi o que aconteceu no teste de 28/08 (score 15).
        //
        // Vai o SINAL DA TOOL, nao o resultado do UPDATE de status: se a escrita
        // do handoff falhar, a conversa segue com a Nina e a cadencia normal
        // continua valendo nos proximos turnos — e a analise extra deste turno
        // nao atrapalha, so custa uma chamada.
        force_full: encerrarParaVendedor
      })
    }).catch(err => console.error(`[Nina] Error triggering analyze-conversation: erro=${codigoNoLog(err)}`))
  );
}

// Helper function to queue text response with chunking
async function queueTextResponse(
  supabase: any,
  conversation: any,
  message: any,
  aiContent: string,
  settings: any,
  aiSettings: any,
  delay: number,
  queueItemId: string
) {
  // Break message into chunks if enabled
  const messageChunks = settings?.message_breaking_enabled
    ? breakMessageIntoChunks(aiContent)
    : [aiContent];

  console.log(`[Nina] Sending ${messageChunks.length} text message chunk(s)`);

  // TODOS OS CHUNKS NUMA INSTRUCAO SO (B1.8): ou a resposta inteira entra, ou
  // nada entra — nao existe mais resposta pela metade na send_queue. A chave
  // (queue_item_id, chunk_index) e UNICA (20260926180000) e `ignoreDuplicates`
  // faz o chunk que ja existe ficar como esta: rodar o item de novo nao duplica.
  const rows = messageChunks.map((chunk, i) => ({
    conversation_id: conversation.id,
    contact_id: conversation.contact_id,
    user_id: conversation.user_id,
    tenant_id: conversation.tenant_id,
    content: chunk,
    from_type: 'nina',
    message_type: 'text',
    priority: 1,
    scheduled_at: new Date(Date.now() + delay + (i * 1500)).toISOString(),
    queue_item_id: queueItemId,
    chunk_index: i,
    metadata: {
      // NULL num follow-up: nao ha mensagem a que esta responda. Apontar para
      // a ultima mensagem do lead seria mentira util por cinco minutos e
      // veneno depois — quem for medir "tempo ate responder" contaria 26h.
      response_to_message_id: message?.id ?? null,
      ai_model: aiSettings.model,
      ai_effort: aiSettings.effort,
      chunk_index: i,
      total_chunks: messageChunks.length
    }
  }));

  const { error: sendQueueError } = await supabase
    .from('send_queue')
    .upsert(rows, { onConflict: 'queue_item_id,chunk_index', ignoreDuplicates: true });

  if (sendQueueError) {
    // D30: so o codigo — `details` do erro traria a linha recusada (o texto ao lead).
    console.error(`[Nina] Error queuing response chunks: erro=${codigoNoLog(sendQueueError)}`);
    throw sendQueueError;
  }

  console.log('[Nina] Text response(s) queued for sending');
}

// QUEM O TEXTO DO HANDOFF VAI CITAR (B18; auditoria B 14/11, 1.3). SO quem ficou
// com a conversa — o `team_member` que a `atribuir_vendedor` gravou — e so se ele
// nao saiu do time e tem nome. Qualquer outro caso (ninguem elegivel, RPC falhou,
// dono sem nome) devolve null e quem chama escreve o texto NEUTRO.
//
// Antes havia mais dois degraus (admin de `team_members`; owner/admin de
// `tenant_members` via `profiles`). Eles nao tinham os filtros da RPC (Wolf/QA,
// viewer, convidado) e, pior, citavam alguem que NAO ficou com a conversa: o lead
// lia "Vou te passar para Fulano" e a conversa estava sem dono. Uma fonte so para
// "quem atende": a RPC. Sem dono, a RPC ja avisa owner/admin (`lead_sem_vendedor`).
//
// SERVICE_ROLE, RLS NAO PARTICIPA: `tenant_id` no WHERE.
// FALHA NAO CALA A MENSAGEM: loga e devolve null (texto neutro, frase correta).
export async function nomeDoResponsavel(
  supabase: any,
  tenantId: string,
  ownerId: string | null
): Promise<{ nome: string | null; origem: string }> {
  // Nome que veio de campo digitado pelo cliente vai para dentro de uma frase que
  // o lead le: colapsa espaco, corta o que passar de 60 e trata vazio como
  // ausente. `name` e NOT NULL, mas NOT NULL nao impede string vazia.
  const limpar = (v: unknown): string | null => {
    const s = String(v ?? '').replace(/\s+/g, ' ').trim();
    if (!s) return null;
    return s.length > 60 ? s.slice(0, 60).trim() : s;
  };

  const ehUuid = (v: string | null): boolean =>
    !!v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  if (!ehUuid(ownerId)) return { nome: null, origem: 'nenhum' };

  try {
    // `disabled` e quem saiu do time (b2_3a): o lead nao ouve esse nome.
    const { data: membro, error: membroErro } = await supabase
      .from('team_members')
      .select('id, name')
      .eq('tenant_id', tenantId)
      .eq('id', ownerId)
      .neq('status', 'disabled')
      .maybeSingle();
    if (membroErro) {
      console.error(`[Handoff] falha ao ler o responsavel no tenant ${tenantId} — texto neutro. erro=${codigoNoLog(membroErro)}`);
      return { nome: null, origem: 'nenhum' };
    }
    const nome = limpar(membro?.name);
    if (nome) return { nome, origem: 'vendedor' };
    console.warn(`[Handoff] team_member ${ownerId} sem nome utilizavel no tenant ${tenantId} — texto neutro.`);
  } catch (erro) {
    console.error(`[Handoff] excecao ao resolver o nome do responsavel: erro=${codigoNoLog(erro)}`);
  }
  return { nome: null, origem: 'nenhum' };
}

// D34: o texto de uma mensagem como vai a IA — sem o `[NX-xxxx]` do link. Fala
// do lead que era SO o codigo vira "Oi" (a IA responde como a uma saudacao);
// sem texto, '' (quem chama decide o que poe no lugar).
function textoParaIA(conteudo: unknown, doLead: boolean): string {
  if (typeof conteudo !== 'string' || conteudo === '') return '';
  const limpo = semCodigoDeRastreio(conteudo);
  return limpo === '' && doLead ? 'Oi' : limpo;
}

function breakMessageIntoChunks(content: string): string[] {
  const chunks = content
    .split(/\n\n+/)
    .map(chunk => chunk.trim())
    .filter(chunk => chunk.length > 0);
  
  return chunks.length > 0 ? chunks : [content];
}
