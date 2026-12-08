import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { lerToolCalls } from "./decisao.ts";
import { registrarUsoIa } from "../_shared/uso-ia.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Por env (B1.8): so a bancada local (scripts/qa) seta, para apontar um mock.
const ANTHROPIC_API_URL = Deno.env.get('ANTHROPIC_API_URL') ?? "https://api.anthropic.com/v1/messages";
// Contencao da bancada local, a mesma do nina-orchestrator: contra mock, so o
// tenant de QA. Sem ela, analisar conversa de cliente real gravaria memoria e
// etapa com resposta de mock. Recusa antes de servir.
const QA_ONLY_TENANT_ID = Deno.env.get('QA_ONLY_TENANT_ID') || null;
if (Deno.env.get('ANTHROPIC_API_URL') && !QA_ONLY_TENANT_ID) {
  throw new Error('ANTHROPIC_API_URL setada sem QA_ONLY_TENANT_ID — recusado: a analise nao estaria contida');
}
const ANTHROPIC_VERSION = "2023-06-01";
const ANTHROPIC_MODEL = "claude-opus-5";

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  // ANTES: `requireAuth`, que aceitava a service key OU o JWT de QUALQUER usuario
  // autenticado. Como daqui para baixo tudo roda com service_role (linha 25), que
  // bypassa RLS, isso era uma porta aberta com forma de porta fechada: um usuario
  // logado somente no tenant A mandava o `contact_id` de um contato do tenant B no
  // corpo, a RPC `update_client_memory` gravava por contact_id sem olhar tenant, e
  // a resposta voltava {updated:true}. Sem admin, sem webhook, sem RLS no caminho.
  //
  // AGORA: `requireServiceRole`, igual a nina-orchestrator, message-grouper e
  // whatsapp-sender. Nao e checagem de filiacao — e a porta fechada. Esta function
  // tem UM chamador em todo o projeto, nina-orchestrator:1124, que chama por fetch
  // com a service key. Nada no front a invoca (varrido .ts/.tsx/.toml), nenhuma
  // migration a chama por net.http_post e nao existe cron.schedule no repo. Se
  // ninguem legitimo entra por ali, nao precisa de porteiro.
  //
  // SE ALGUM DIA ISTO FOR ABERTO PARA O FRONT, o que precisa ser checado — porque
  // a armadilha aqui nao e obvia: NAO basta conferir o tenant da conversa. Os dois
  // IDs vem do corpo SEPARADAMENTE, entao da para mandar `conversation_id` do
  // proprio tenant (que passaria em qualquer checagem sobre a conversa) junto com
  // `contact_id` do tenant B — e e o contact_id que recebe a escrita. A verificacao
  // teria que ser sobre o tenant do CONTATO, exigir que
  // `conversation.tenant_id === contact.tenant_id`, e so entao perguntar
  // `is_tenant_member(tenant_do_contato, usuario)` — com `_user_id` explicito,
  // porque sob service_role o `auth.uid()` que a funcao usa por default e nulo.
  const { requireServiceRole } = await import("../_shared/auth.ts");
  const authFail = requireServiceRole(req, corsHeaders);
  if (authFail) return authFail;

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const anthropicApiKey = Deno.env.get('ANTHROPIC_API_KEY')!;
  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  try {
    const { contact_id, conversation_id, user_message, ai_response, current_memory, user_id, history, force_full } = await req.json();

    console.log(`[Analyze Conversation] Starting analysis for contact ${contact_id}`);

    // Calculate interaction count
    const interactionCount = (current_memory.interaction_summary?.total_conversations || 0) + 1;
    
    // CADENCIA DA ANALISE PLENA: 1, 3, 5, 10, 15...
    //
    // Era 1, 5, 10. O 3 entrou por medida, nao por gosto: no teste de 28/08 a
    // mensagem que decide a venda ("tenho interesse no onix preto") caiu na
    // interacao 3, ficou sem analise, e o card foi para o vendedor com score 15.
    // O handoff costuma acontecer entre a 3a e a 5a mensagem, e depois dele
    // NENHUMA analise roda mais (a conversa vira status='human' e
    // processQueueItem sai antes) — um checkpoint em 3 e o que sobra.
    //
    // A interacao 1 CONTINUA analisando: e ela que tira o lead de "Novos Leads"
    // na primeira resposta, e nela nao ha score anterior para piorar.
    //
    // `force_full`: o orquestrador manda true no turno em que a IA chamou
    // encerrar_para_vendedor. Aquela e a ULTIMA escrita de memoria daquela
    // conversa — entregar ao vendedor um card com a memoria de duas mensagens
    // atras custa mais do que a analise extra. Vale independentemente da
    // contagem. Qualquer coisa diferente de `true` e ignorada (chamador antigo
    // nao manda o campo).
    const forceFull = force_full === true;
    const shouldAnalyze =
      forceFull ||
      interactionCount === 1 ||
      interactionCount === 3 ||
      interactionCount % 5 === 0;

    console.log(
      `[Analyze] Interaction #${interactionCount}, full analysis: ${shouldAnalyze}` +
      (forceFull ? ' (forcada pelo handoff — ultima escrita de memoria desta conversa)' : '')
    );

    // O tenant vem da CONVERSA, nao do corpo da requisicao. Duas razoes: o
    // chamador (nina-orchestrator:1124-1137) nao manda tenant_id nenhum — manda
    // contact_id, conversation_id, as duas falas e a memoria — e derivar da linha
    // deixa uma fonte unica em vez de um parametro que pode vir errado.
    //
    // `status` vem junto porque decide se o deal pode ser movido (ver a guarda
    // antes do UPDATE de deals, mais abaixo). E lido AQUI, no comeco, e nao
    // relido depois: o handoff do nina-orchestrator grava status='human' e move
    // o card ANTES de disparar esta function (orchestrator: UPDATE da conversa e
    // do deal, depois o waitUntil), entao neste ponto o valor ja reflete o turno.
    //
    // Lido ANTES do caminho basico porque a gravacao da memoria, nos dois
    // caminhos, filtra por este tenant (service_role bypassa RLS).
    const { data: convo } = await supabase
      .from('conversations')
      .select('tenant_id, status')
      .eq('id', conversation_id)
      .maybeSingle();
    const tenantId = convo?.tenant_id ?? null;
    const conversationStatus: string | null = convo?.status ?? null;

    // Sem tenant nao ha analise possivel: qualquer estagio que a IA escolhesse
    // seria de outro cliente. Mesma regra do orquestrador — nao achar e falha.
    if (!tenantId) {
      throw new Error(
        `Conversa sem tenant_id — analise abortada para nao usar estagio de outro cliente. ` +
        `conversation_id=${conversation_id}, contact_id=${contact_id}`
      );
    }

    // Com a contencao ligada (bancada local), conversa de outro tenant nao e analisada.
    if (QA_ONLY_TENANT_ID && tenantId !== QA_ONLY_TENANT_ID) {
      throw new Error(`fora_da_contencao: conversa do tenant ${tenantId}, bancada contida em ${QA_ONLY_TENANT_ID}`);
    }

    if (!shouldAnalyze) {
      // BASIC UPDATE: Just increment counter and add to history
      const basicMemory = {
        ...current_memory,
        last_updated: new Date().toISOString(),
        interaction_summary: {
          ...current_memory.interaction_summary,
          total_conversations: interactionCount,
          last_contact_reason: user_message?.substring(0, 100) || ''
        },
        conversation_history: [
          ...(current_memory.conversation_history || []).slice(-9),
          {
            timestamp: new Date().toISOString(),
            user_summary: user_message?.substring(0, 200),
            ai_action: ai_response?.substring(0, 200)
          }
        ]
      };
      
      // UPDATE direto, e nao a RPC `update_client_memory`: ela grava por
      // contact_id sem tenant. O filtro por tenant e a unica tranca aqui.
      const { data: gravouBasic, error: erroBasic } = await supabase
        .from('contacts')
        .update({ client_memory: basicMemory, updated_at: new Date().toISOString() })
        .eq('id', contact_id)
        .eq('tenant_id', tenantId)
        .select('id');
      // Sem linha gravada o turno nao e sucesso: o catch responde 500.
      if (erroBasic || gravouBasic?.length !== 1) {
        console.error(JSON.stringify({
          fn: 'analyze-conversation', step: 'memoria_basica', contact_id, tenant_id: tenantId,
          linhas: gravouBasic?.length ?? 0, erro: erroBasic?.message ?? null,
        }));
        throw new Error('memoria_nao_gravada');
      }

      console.log('[Analyze] Basic update completed');
      return new Response(JSON.stringify({ updated: true, type: 'basic' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // FULL ANALYSIS: Fetch pipeline stages and current deal
    //
    // O comentario que estava aqui era "single-tenant - no user_id filter", e a
    // query nao tinha filtro NENHUM de dono. Isso nao vazava so leitura: os
    // estagios lidos aqui viram o `enum` de `suggested_stage_id` na tool
    // determine_deal_stage (:206), ou seja, a IA recebia como opcao valida o
    // ID de estagio de OUTRO cliente — e o que ela devolvesse ia ser gravado no
    // deal deste. O resultado seria um deal apontando para uma coluna de pipeline
    // que nao pertence ao tenant dele: invisivel no Kanban do dono e visivel
    // como movimentacao estranha no do vizinho.
    const { data: stages } = await supabase
      .from('pipeline_stages')
      .select('id, title, ai_trigger_criteria, position')
      .eq('tenant_id', tenantId)
      .eq('is_ai_managed', true)
      .not('ai_trigger_criteria', 'is', null)
      .eq('is_active', true)
      .order('position', { ascending: true });

    const { data: currentDeal } = await supabase
      .from('deals')
      .select('id, stage_id, stage')
      .eq('contact_id', contact_id)
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const hasAiManagedStages = stages && stages.length > 0;
    
    if (!hasAiManagedStages) {
      console.log('[Analyze] ⏭️ No AI-managed stages with criteria - skipping stage determination');
    }

    console.log(`[Analyze] Running full AI analysis${hasAiManagedStages ? ' with stage determination' : ' (insights only)'}...`);

    // Prepare stage criteria for AI (only if there are AI-managed stages)
    const stagesCriteria = hasAiManagedStages
      ? stages.map(s => `- ${s.title} (ID: ${s.id}): ${s.ai_trigger_criteria}`).join('\n')
      : '';

    // ------------------------------------------------------------------------
    // CONTEXTO DO MODELO: A CONVERSA, NAO UMA TROCA.
    // ------------------------------------------------------------------------
    // Antes o snippet era so `user_message` + `ai_response`. O modelo extraia
    // interesses, dores e score de UMA troca — na interacao 1, de um "oi" — e o
    // score gravado sobrescrevia o anterior. Medido em 28/08: lead que disse
    // "tenho interesse no onix preto" ficou com score 15.
    //
    // `history` vem do nina-orchestrator: as ultimas 20 mensagens por
    // `created_at` ASC, {role:'user'|'assistant', content}, incluindo a fala
    // atual do lead. A resposta da Nina deste turno NAO esta nele (ainda nao foi
    // gravada em `messages`), por isso `ai_response` entra como bloco proprio.
    //
    // OPCIONAL, com fallback: chamador antigo (sem `history`), array vazio ou
    // formato inesperado -> snippet antigo, e uma linha de log dizendo isso.
    // Esta function nao pode quebrar por causa do chamador.
    //
    // Continua UMA mensagem 'user' para a API: o historico vai como texto, nao
    // como turnos. Assim nao entram as regras de alternancia/prefill que o
    // orquestrador precisa tratar, e nenhum parametro da chamada muda.
    const historyRows: Array<{ role: string; content: string }> = Array.isArray(history)
      ? history.filter((m: any) => m && typeof m.content === 'string' && (m.role === 'user' || m.role === 'assistant'))
      : [];
    const hasHistory = historyRows.length > 0;

    if (!hasHistory) {
      console.log(
        `[Analyze] sem history no corpo — contexto de uma troca ` +
        `(history=${Array.isArray(history) ? `array vazio/invalido (${history.length})` : typeof history})`
      );
    } else {
      console.log(`[Analyze] history: ${historyRows.length} mensagens renderizadas no contexto`);
    }

    const historyText = historyRows
      .map((m) => `${m.role === 'user' ? 'Cliente' : 'Assistente'}: ${m.content}`)
      .join('\n');

    // Prepare conversation snippet for AI analysis
    const conversationSnippet = `
${hasHistory ? `HISTÓRICO DA CONVERSA (da mais antiga à mais recente; a última linha "Cliente" é a mensagem atual):
${historyText}

RESPOSTA DO ASSISTENTE (agora, a esta última mensagem):
${ai_response}` : `MENSAGEM DO CLIENTE:
${user_message}

RESPOSTA DO ASSISTENTE:
${ai_response}`}

CONTEXTO ATUAL:
- Interesses conhecidos: ${current_memory.lead_profile?.interests?.join(', ') || 'Nenhum'}
- Dores identificadas: ${current_memory.sales_intelligence?.pain_points?.join(', ') || 'Nenhuma'}
- Score atual: ${current_memory.lead_profile?.qualification_score || 0}/100
${hasAiManagedStages ? `
CRITÉRIOS DOS ESTÁGIOS DO PIPELINE:
${stagesCriteria}

ESTÁGIO ATUAL DO DEAL: ${currentDeal?.stage || 'Sem estágio'}` : ''}
    `.trim();

    // Build tools array - always include memory insights, conditionally include stage determination
    const tools: any[] = [
      {
        name: "update_memory_insights",
        description: "Extrair insights estruturados da conversa para atualizar memória do cliente",
        input_schema: {
          type: "object",
          properties: {
            interests: {
              type: "array",
              items: { type: "string" },
              description: "Lista de interesses ou necessidades mencionados pelo cliente (max 5)"
            },
            pain_points: {
              type: "array",
              items: { type: "string" },
              description: "Dores, problemas ou desafios mencionados (max 5)"
            },
            qualification_score: {
              type: "number",
              description: "Score de qualificação de 0 a 100 baseado em: interesse demonstrado, budget implícito, urgência, fit com produto",
              minimum: 0,
              maximum: 100
            },
            next_best_action: {
              type: "string",
              enum: ["qualify", "demo", "followup", "close", "nurture"],
              description: "Próxima melhor ação"
            },
            budget_indication: {
              type: "string",
              enum: ["unknown", "low", "medium", "high"],
              description: "Indicação de orçamento baseado em sinais implícitos"
            },
            decision_timeline: {
              type: "string",
              enum: ["unknown", "immediate", "1month", "3months", "6months+"],
              description: "Timeline de decisão baseado em urgência"
            }
          },
          required: ["interests", "pain_points", "qualification_score", "next_best_action", "budget_indication", "decision_timeline"],
          additionalProperties: false
        }
      }
    ];

    // Only add stage determination tool if there are AI-managed stages
    if (hasAiManagedStages) {
      tools.push({
        name: "determine_deal_stage",
        description: "Determinar para qual estágio do pipeline o deal deve ir com base nos critérios",
        input_schema: {
          type: "object",
          properties: {
            suggested_stage_id: {
              type: "string",
              enum: stages.map(s => s.id),
              description: "ID do estágio sugerido"
            },
            confidence: {
              type: "number",
              minimum: 0,
              maximum: 100,
              description: "Confiança na sugestão (0-100)"
            },
            reasoning: {
              type: "string",
              description: "Justificativa breve para a mudança (max 200 chars)"
            }
          },
          required: ["suggested_stage_id", "confidence", "reasoning"],
          additionalProperties: false
        }
      });
    }

    // "a conversa" quando ha historico, "a interacao" quando so ha a troca atual
    // — o texto tem que descrever o que de fato foi entregue ao modelo.
    const objetoAnalise = hasHistory ? 'a conversa inteira (histórico + resposta atual)' : 'a interação';
    const systemPrompt = hasAiManagedStages
      ? `Você é um analista de conversas de vendas. Analise ${objetoAnalise} e:
1. Extraia insights estruturados para atualizar a memória do cliente, considerando tudo o que o cliente já disse, não só a última mensagem
2. Determine para qual estágio do pipeline o deal deve ir com base nos critérios fornecidos`
      : `Você é um analista de conversas de vendas. Analise ${objetoAnalise} e extraia insights estruturados para atualizar a memória do cliente, considerando tudo o que o cliente já disse, não só a última mensagem.`;

    // Call AI to extract insights AND determine deal stage (if applicable)
    const analysisResponse = await fetch(ANTHROPIC_API_URL, {
      method: 'POST',
      headers: {
        'x-api-key': anthropicApiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        // 2000 era o teto de quando isto rodava SEM raciocinio. No Opus 5 o
        // pensamento e ligado por default e `max_tokens` limita o TOTAL de saida
        // — pensamento mais texto/tool_use. Como esta function so serve se vier
        // tool call (ver o throw logo abaixo), pensamento estourando a cota nao
        // degrada a resposta: mata a function inteira.
        // A conta: o payload das duas tools e pequeno — listas curtas, um score,
        // dois enums, e `reasoning` que a propria descricao capa em 200 chars.
        // Da ~400-700 tokens. O resto e folga de pensamento.
        max_tokens: 8000,
        // Effort explicito em vez de herdar o default 'high'. Atualizar memoria e
        // sugerir estagio e extracao para schema fixo, nao raciocinio difícil.
        //
        // Por que 'medium' e nao 'low': a doc diz que effort mais baixo tende a
        // "combine multiple operations into fewer tool calls" e "make fewer tool
        // calls". Esta chamada precisa de DUAS tools na mesma resposta
        // (update_memory_insights e determine_deal_stage) e seu unico modo de
        // morte e nao vir tool call — 'low' otimiza exatamente o que aqui nao
        // pode faltar.
        //
        // Por que o pensamento fica LIGADO: desligar e permitido em low/medium/
        // high, e a economia seria real. Mas o valor desta function esta toda no
        // tool call, e o que a doc afirma sobre effort baixo (menos tool calls,
        // operacoes fundidas) e um risco na mesma direcao. Entre poupar tokens e
        // garantir as duas tool calls, aqui ganha a segunda.
        output_config: { effort: 'medium' },
        system: systemPrompt,
        messages: [
          { role: 'user', content: conversationSnippet }
        ],
        tools: tools
      })
    });

    if (!analysisResponse.ok) {
      // Corpo do erro no log, nao so o status: e ele que diz qual campo a API
      // recusou.
      const errorText = await analysisResponse.text();
      console.error('[Analyze] Anthropic error:', analysisResponse.status, 'body:', errorText);
      throw new Error(`AI analysis failed: ${analysisResponse.status} — body: ${errorText}`);
    }

    const analysisData = await analysisResponse.json();
    // e93: uso desta resposta em ai_usage, com o tenant DA CONVERSA (lido acima, nunca do
    // corpo). Antes de qualquer throw: resposta que nao serve tambem foi cobrada.
    registrarUsoIa({ tenantId, funcao: 'analyze-conversation', fornecedor: 'anthropic', modelo: ANTHROPIC_MODEL, usage: analysisData.usage });
    const contentBlocks: any[] = Array.isArray(analysisData.content) ? analysisData.content : [];
    const toolCalls = contentBlocks.filter((b: any) => b.type === 'tool_use');

    // USAGE NO LOG, SEMPRE. E o numero que decide, depois e com medida, se esta
    // function deve trocar de modelo: entrada (agora com historico) x saida
    // (pensamento + tools). Sem isto a discussao de custo e chute.
    console.log(
      `[Analyze] usage: input=${analysisData.usage?.input_tokens ?? '?'} ` +
      `output=${analysisData.usage?.output_tokens ?? '?'} ` +
      `cache_read=${analysisData.usage?.cache_read_input_tokens ?? 0} ` +
      `history_msgs=${historyRows.length} model=${analysisData.model ?? ANTHROPIC_MODEL} ` +
      `stop_reason=${analysisData.stop_reason ?? '?'}`
    );

    // Truncamento e verificado aqui, ANTES de olhar as tool calls, e sem contar
    // quantas vieram. Contar seria errado: UMA tool so e caso legitimo — se a IA
    // concluir que o deal nao muda de estagio, ela simplesmente nao chama
    // determine_deal_stage, e exigir duas transformaria comportamento normal em
    // falha.
    // `stop_reason: 'max_tokens'` nao tem essa ambiguidade: a saida foi cortada e
    // o que chegou esta incompleto — pode ser o input de uma tool pela metade, ou
    // a segunda tool que nunca comecou. Seguir daqui gravaria memoria parcial do
    // cliente como se fosse a analise completa, e o deal ficaria no estagio antigo
    // sem ninguem saber por que.
    if (analysisData.stop_reason === 'max_tokens') {
      throw new Error(
        `Analise truncada por max_tokens — resultado incompleto, descartado. ` +
        `usage=${JSON.stringify(analysisData.usage ?? null)}, ` +
        `tools recebidas=${JSON.stringify(toolCalls.map((t: any) => t.name))}, ` +
        `blocos=${JSON.stringify(contentBlocks.map((b: any) => b.type))}`
      );
    }

    // Esta function so serve pra tool call: se a IA responder TEXTO em vez de
    // chamar as tools, a memoria do cliente nao e atualizada e o deal nao e
    // movido. Isso nao pode passar calado — logamos o motivo e o que veio de
    // volta, incluindo o texto que ela escreveu no lugar da tool.
    const leitura = lerToolCalls(toolCalls);
    if (!leitura.ok && leitura.motivo === 'sem_tool') {
      const textReturned = contentBlocks
        .filter((b: any) => b.type === 'text')
        .map((b: any) => b.text || '')
        .join('');
      console.error(
        '[Analyze] NENHUMA tool call na resposta — memoria NAO atualizada e deal NAO movido.',
        'stop_reason:', analysisData.stop_reason,
        'stop_details:', JSON.stringify(analysisData.stop_details),
        'tipos de bloco recebidos:', JSON.stringify(contentBlocks.map((b: any) => b.type)),
        'texto devolvido no lugar da tool:', textReturned.slice(0, 500)
      );
      throw new Error(`No insights extracted — stop_reason: ${analysisData.stop_reason}, texto: ${textReturned.slice(0, 200)}`);
    }

    // Sem update_memory_insights a analise plena para AQUI: nem deal nem
    // decision log, e o catch responde 500.
    if (!leitura.ok) {
      console.error('[Analyze] update_memory_insights nao foi chamada — analise abortada: memoria, deal e decision log NAO tocados. Tools chamadas:', JSON.stringify(toolCalls.map((t: any) => t.name)));
      throw new Error('insights_ausentes');
    }
    const { insights, stageResult } = leitura;

    if (hasAiManagedStages && !stageResult) {
      console.error('[Analyze] determine_deal_stage nao foi chamada, mesmo havendo estagios geridos por IA — o deal NAO foi tocado e segue no estagio atual. Tools chamadas:', JSON.stringify(toolCalls.map((t: any) => t.name)));
    }

    console.log('[Analyze] Insights extracted:', insights);
    console.log('[Analyze] Stage suggestion:', stageResult);

    // Update client memory with insights
    if (insights) {
      const updatedMemory = {
        ...current_memory,
        last_updated: new Date().toISOString(),
        lead_profile: {
          ...current_memory.lead_profile,
          interests: Array.from(new Set([
            ...(current_memory.lead_profile?.interests || []),
            ...insights.interests
          ])).slice(0, 10),
          qualification_score: insights.qualification_score,
          lead_stage: insights.qualification_score > 70 ? 'qualified' : 
                      insights.qualification_score > 40 ? 'engaged' : 'new',
          budget_indication: insights.budget_indication,
          decision_timeline: insights.decision_timeline
        },
        sales_intelligence: {
          ...current_memory.sales_intelligence,
          pain_points: Array.from(new Set([
            ...(current_memory.sales_intelligence?.pain_points || []),
            ...insights.pain_points
          ])).slice(0, 10),
          next_best_action: insights.next_best_action
        },
        interaction_summary: {
          ...current_memory.interaction_summary,
          total_conversations: interactionCount,
          last_contact_reason: user_message?.substring(0, 100) || ''
        },
        conversation_history: [
          ...(current_memory.conversation_history || []).slice(-9),
          {
            timestamp: new Date().toISOString(),
            user_summary: user_message?.substring(0, 200),
            ai_action: ai_response?.substring(0, 200),
            insights_extracted: {
              qualification_score: insights.qualification_score,
              next_action: insights.next_best_action
            }
          }
        ]
      };

      // Mesmo UPDATE filtrado por tenant do caminho basico, no lugar da RPC.
      const { data: gravouFull, error: erroFull } = await supabase
        .from('contacts')
        .update({ client_memory: updatedMemory, updated_at: new Date().toISOString() })
        .eq('id', contact_id)
        .eq('tenant_id', tenantId)
        .select('id');
      // Sem linha gravada o turno para aqui (nem deal nem decision log) e o
      // catch responde 500.
      if (erroFull || gravouFull?.length !== 1) {
        console.error(JSON.stringify({
          fn: 'analyze-conversation', step: 'memoria_plena', contact_id, tenant_id: tenantId,
          linhas: gravouFull?.length ?? 0, erro: erroFull?.message ?? null,
        }));
        throw new Error('memoria_nao_gravada');
      }

      console.log('[Analyze] Memory updated successfully');
    }

    // Move deal if confidence > 70% and stage is different
    //
    // GUARDA: conversa com status='human' e do vendedor — a IA nao mexe mais no
    // card. Nao e so etiqueta: o handoff automatico (nina-orchestrator, tool
    // encerrar_para_vendedor) grava status='human' E move o deal para o ultimo
    // estagio gerido pela IA no MESMO turno em que esta function e disparada.
    // Sem a guarda, esta analise — feita com UMA troca de contexto e confianca
    // auto-declarada — podia sugerir o estagio anterior com confianca > 70 e
    // puxar o card de volta pelo UPDATE abaixo, desfazendo o handoff em silencio.
    // A memoria e os insights (acima) continuam sendo gravados normalmente: o
    // que se barra e so o movimento.
    let dealMoved = false;
    const conversaDoVendedor = conversationStatus === 'human';

    // ------------------------------------------------------------------------
    // GUARDA: O LEAD JA FALOU ALGUMA VEZ NESTA CONVERSA?
    // ------------------------------------------------------------------------
    // Com a abordagem (a Nina falando primeiro, ~30s depois do formulario), esta
    // analise passou a rodar sobre conversas em que SO A NINA falou: o
    // nina-orchestrator dispara a function no mesmo fluxo que envia a abordagem
    // (:1489-1531 de la), e o filtro de historico (:207-210) aceita um historico
    // so de 'assistant'. O modelo entao classificava o lead a partir da fala da
    // PROPRIA Nina mais o que veio do formulario, devolvia confianca > 70, e o
    // card saia de Novos Leads para Qualificacao com score 35 sem o lead ter
    // dito uma palavra.
    //
    // O SINAL E `metadata.abordagem`, E NAO `whatsapp_message_id IS NULL`.
    // Medido no banco em 31/08: existem 10 mensagens `from_type='user'` com
    // `whatsapp_message_id` NULL que sao fala REAL de lead — os arneses de
    // replay (test-whatsapp-message, simulate-audio-webhook) gravam conteudo de
    // lead sem id de provedor. Usar o NULL como criterio travaria o card
    // exatamente nos replays que existem para testar isto. Ja
    // `metadata.abordagem: true` e escrito por UM lugar so
    // (`_shared/gravar-lead.ts:578`, varrido: nenhum outro escritor poe a
    // chave), e marca exatamente a fala que nao e do lead.
    //
    // >>> `.or(...)` E NAO `.not('metadata->>abordagem','eq','true')`. <<<
    // O segundo vira `NOT (col = 'true')` no Postgres, que para `metadata = {}`
    // avalia `NOT (NULL = 'true')` = NULL — e linha com NULL nao passa no WHERE.
    // Medido: a forma com `not.eq` conta 0 das 81 mensagens de lead do banco, e
    // esta conta 73 (81 menos as 8 abordagens). Com o `not.eq` a guarda travaria
    // TODO card, que e um defeito pior que o que ela vem consertar.
    const { count: falasDoLead, error: falaError } = await supabase
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .eq('conversation_id', conversation_id)
      .eq('tenant_id', tenantId)
      .eq('from_type', 'user')
      .or('metadata->>abordagem.is.null,metadata->>abordagem.neq.true');

    // FALHA ABERTA, e isso e escolha declarada. Erro de leitura NAO e prova de
    // que o lead ficou calado, e gravar `sem_fala_do_lead` a partir de um erro
    // poria no log de decisao um fato que nao foi apurado — que e precisamente o
    // silencio que aquela tabela existe para eliminar. Parar o card por ruido de
    // infra tambem seria pior: o UPDATE logo abaixo usa a mesma conexao e, se o
    // banco estiver ruim, ele falha sozinho e vira `falha_update`. A proxima
    // mensagem do lead reavalia tudo.
    if (falaError) {
      console.error('[Analyze] erro contando falas do lead — guarda ignorada nesta rodada:', JSON.stringify(falaError));
    }
    const leadJaFalou = falaError ? true : (falasDoLead ?? 0) > 0;

    // MOTIVO DA DECISAO, NOMEADO NO PROPRIO BRANCH QUE A TOMA.
    //
    // Uma atribuicao por branch, e nao uma re-derivacao depois da cadeia. Re-
    // derivar seria avaliar as MESMAS condicoes uma segunda vez, num segundo
    // lugar — e no dia em que alguem mexer numa das duas, o log passa a contar
    // uma historia diferente da que o codigo executou. Este projeto ja pagou
    // por dois escritores da mesma decisao; nao se paga de novo por um log.
    //
    // `null` = nao ha linha a gravar. Ver o bloco de gravacao, mais abaixo.
    let outcome: string | null = null;

    if (!hasAiManagedStages) {
      // O modelo nunca recebeu a tool (:294) — nao ha decisao de estagio a
      // registrar, mas HA o fato de que este tenant nao tem estagio elegivel,
      // que e resposta legitima para "por que esse card nunca se move".
      outcome = 'sem_estagio_elegivel';
    } else if (!currentDeal) {
      outcome = 'sem_deal';
    } else if (!stageResult) {
      // METADE DO ACHADO DE 29/08. A chamada nao manda `tool_choice` (:371),
      // entao `determine_deal_stage` e opcional e o modelo pode simplesmente
      // nao chama-la. Antes desta linha isso era indistinguivel de "chamou com
      // confianca baixa": os dois davam card parado e nenhum registro.
      outcome = 'tool_nao_chamada';
      console.log('[Analyze] Deal NOT moved: modelo não chamou determine_deal_stage.');
    } else if (conversaDoVendedor) {
      outcome = 'guarda_status_human';
      console.log(
        `[Analyze] Deal NOT moved: conversa já do vendedor (status=human). ` +
        `sugestão=${stageResult.suggested_stage_id} confiança=${stageResult.confidence}% — ignorada.`
      );
    } else if (!leadJaFalou) {
      // ANTES DO MOVE, DEPOIS DA GUARDA DO VENDEDOR: mesma forma da
      // `guarda_status_human` acima — a sugestao do modelo fica registrada com
      // confianca e tudo, e so o MOVIMENTO e barrado.
      //
      // A MEMORIA JA FOI GRAVADA (:472-498) e continua sendo: o que a analise
      // extraiu do formulario — `business_type` virando contexto, por exemplo —
      // e util e nao se perde. Barrar o card nao e barrar o aprendizado.
      //
      // ISTO NAO TRAVA O CARD EM NOVOS LEADS. A guarda le `messages` a cada
      // analise, entao no turno em que o lead responder `leadJaFalou` vira true
      // e a cadeia segue para o move normalmente. Nao ha flag persistida, nao ha
      // estado a limpar e nenhum caminho precisa destravar nada depois.
      outcome = 'sem_fala_do_lead';
      console.log(
        `[Analyze] Deal NOT moved: lead ainda não falou nesta conversa (só a abordagem). ` +
        `sugestão=${stageResult.suggested_stage_id} confiança=${stageResult.confidence}% — ignorada.`
      );
    } else if (stageResult.suggested_stage_id !== currentDeal.stage_id && stageResult.confidence > 70) {
      const newStage = stages?.find(s => s.id === stageResult.suggested_stage_id);

      if (newStage) {
        const { error: updateError } = await supabase
          .from('deals')
          .update({
            stage_id: stageResult.suggested_stage_id,
            stage: newStage.title
          })
          .eq('id', currentDeal.id)
          .eq('tenant_id', tenantId);

        if (!updateError) {
          dealMoved = true;
          outcome = 'movido';
          console.log(`[Analyze] Deal moved to stage: ${newStage.title} (confidence: ${stageResult.confidence}%)`);
          console.log(`[Analyze] Reasoning: ${stageResult.reasoning}`);
        } else {
          // A decisao FOI mover; quem falhou foi a escrita. `moved` fica false e
          // `confidence`/`suggested_stage_id` ficam preenchidos — e por isso que
          // este caso nao pode ser 'movido' (mentiria) nem 'confianca_baixa'
          // (nao foi o que aconteceu). Sem este valor a linha nao era gravada e
          // o unico registro era o console.error abaixo, no log que expira:
          // justamente o silencio que esta tabela existe para eliminar.
          // (20260829130000)
          outcome = 'falha_update';
          console.error('[Analyze] Error moving deal:', updateError);
        }
      }
    } else if (stageResult.suggested_stage_id === currentDeal.stage_id) {
      outcome = 'mesmo_estagio';
      console.log(`[Analyze] Deal NOT moved: same stage (${stageResult.confidence}%)`);
    } else {
      // A OUTRA METADE. Aqui `confidence` existe e e <= 70 — o "68" que antes
      // sumia junto com o log da function.
      outcome = 'confianca_baixa';
      console.log(`[Analyze] Deal NOT moved: low confidence (${stageResult.confidence}%)`);
    }

    // ------------------------------------------------------------------------
    // GRAVACAO DA DECISAO — uma linha por analise plena.
    //
    // Roda com `service_role`, que bypassa RLS: a tabela nao tem policy nenhuma
    // (20260829120000) e e por isso que este INSERT funciona. O escopo de tenant
    // aqui e o `tenantId` derivado da CONVERSA (:136), o mesmo que o resto da
    // function usa — nao um parametro do corpo da requisicao.
    //
    // TRY/CATCH PROPRIO, E DEPOIS DE TUDO. Este bloco e observador: a analise ja
    // aconteceu, a memoria ja foi gravada e o deal ja foi (ou nao) movido antes
    // desta linha. Falha aqui nao pode derrubar nada disso — um log de auditoria
    // que quebra a funcao que ele audita e pior que nao ter log.
    // ------------------------------------------------------------------------
    if (outcome) {
      try {
        const { error: logError } = await supabase
          .from('nina_stage_decision_log')
          .insert({
            tenant_id: tenantId,
            contact_id,
            conversation_id,
            deal_id: currentDeal?.id ?? null,
            interaction_count: interactionCount,
            from_stage_id: currentDeal?.stage_id ?? null,
            // NULL quando a tool nao foi chamada. E a coluna que separa os dois
            // casos que motivaram a tabela.
            suggested_stage_id: stageResult?.suggested_stage_id ?? null,
            confidence: stageResult?.confidence ?? null,
            reasoning: stageResult?.reasoning ?? null,
            moved: dealMoved,
            outcome
          });

        if (logError) {
          console.error('[Analyze] Falha ao gravar nina_stage_decision_log — análise mantida:', logError);
        }
      } catch (logErr) {
        console.error('[Analyze] Exceção ao gravar nina_stage_decision_log — análise mantida:', logErr);
      }
    }

    return new Response(JSON.stringify({ 
      updated: true, 
      type: 'full',
      insights,
      stage_result: stageResult,
      deal_moved: dealMoved
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });

  } catch (error) {
    console.error('[Analyze] Error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
