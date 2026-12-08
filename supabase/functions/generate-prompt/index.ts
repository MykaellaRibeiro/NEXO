import { travaPodeConfigurar } from "../_shared/pode-configurar.ts";
import { registrarUsoIa } from "../_shared/uso-ia.ts";
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
const ANTHROPIC_MODEL = "claude-opus-5";

// Limpar cercas de codigo e preambulo da resposta do modelo
function cleanGeneratedPrompt(raw: string): string {
  let cleaned = raw;
  
  // Remover blocos de código markdown
  cleaned = cleaned.replace(/```xml\n?/gi, '');
  cleaned = cleaned.replace(/```\n?/g, '');
  
  // Remover texto antes do XML
  const xmlStart = cleaned.indexOf('<system_instruction>');
  if (xmlStart > 0) {
    cleaned = cleaned.substring(xmlStart);
  }
  
  // Remover texto após o XML
  const xmlEnd = cleaned.lastIndexOf('</system_instruction>');
  if (xmlEnd > 0) {
    cleaned = cleaned.substring(0, xmlEnd + '</system_instruction>'.length);
  }
  
  // Substituir sintaxe Luxon antiga por variáveis novas
  cleaned = cleaned.replace(
    /\{\{\s*DateTime\.now\(\)\.setZone\([^)]+\)\.toFormat\([^)]+\)\s*\}\}/gi,
    '{{ data_hora }}'
  );
  
  return cleaned.trim();
}

interface FormData {
  sdr_name: string;
  role: string;
  company_name: string;
  personality: string;
  tone: string;
  prohibited_terms: string;
  proporcao_cliente?: unknown;
  lead_talk_percentage?: unknown;
  products: string;
  differentials: string;
  conversion_action: string;
}

// D4 — BREVIDADE E REQUISITO DO CANAL, NAO PREFERENCIA DO CLIENTE.
// `max_lines` era um slider no formulario: o cliente escolhia entre 1 e 10, e
// ninguem tem opiniao informada sobre isso — mensagem de WhatsApp longa e ruim
// sempre, e o campo so servia para o cliente piorar o proprio SDR. Vira constante.
const MAX_LINES = 3;

// Item 21 — "quanto o cliente fala": `proporcao_cliente` (inteiro 1-9, padrao 7;
// a mesma chave do agent_profile, save_agent_profile) = de cada 10 partes da
// conversa, quantas sao do cliente. Vira instrucao resolvida AQUI, como o
// MAX_LINES: o modelo nao a reescreve. Antes o template pedia "[PORCENTAGEM]%"
// e o front mandava 7, o que saia como "7% do tempo".
// `lead_talk_percentage` e o campo do gerador antigo (PromptGeneratorSheet), que
// ainda manda 1-9 ou uma porcentagem (10-90): so e lido quando a chave nova nao
// vem — sai quando o gerador antigo sair (PLANO §8).
export const PROPORCAO_PADRAO = 7;
export function lerProporcao(corpo: { proporcao_cliente?: unknown; lead_talk_percentage?: unknown }): number | null {
  const inteiro19 = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 9;
  if (corpo.proporcao_cliente !== undefined && corpo.proporcao_cliente !== null) {
    return inteiro19(corpo.proporcao_cliente) ? corpo.proporcao_cliente as number : null;
  }
  const antigo = corpo.lead_talk_percentage;
  if (inteiro19(antigo)) return antigo as number;
  if (typeof antigo === 'number' && antigo >= 10 && antigo <= 90) return Math.round(antigo / 10);
  return PROPORCAO_PADRAO;
}
export function instrucaoDeFala(n: number): string {
  const cliente = n * 10;
  const conduta = n >= 7
    ? 'Responda curto e devolva a palavra com UMA pergunta por vez; explique só o que ele pediu.'
    : n >= 4
    ? 'Responda curto, com UMA pergunta por vez; explique quando isso ajudar o cliente a decidir.'
    : 'Você pode conduzir e explicar mais, sempre em mensagens curtas e com UMA pergunta por vez.';
  return `O cliente fala cerca de ${cliente}% da conversa e você cerca de ${100 - cliente}%. ${conduta}`;
}

// e55 parte 2 (18/11): DADOS DO ATENDIMENTO — 8 chaves OPCIONAIS do agent_profile
// (save_agent_profile, 20261118200000) que o modelo nao tem onde buscar. A IA funciona
// sem nenhuma. O texto do cliente NAO passa pelo modelo: o bloco <dados_da_empresa> e
// montado aqui e entra DEPOIS da resposta (o modelo nao reescreve nem inventa). Campo
// vazio = a linha nao entra; tudo vazio = prompt e meta-prompt iguais aos da v31.
// So dois trechos do template mudam, resolvidos aqui como a instrucaoDeFala: o objetivo e
// os gatilhos da passagem (com link; com o que e urgente). Horario NAO e campo: vem de
// nina_business_hours em todo turno (blocoRegrasDoCanal). A Nina nao agenda (AGENTS.md
// regra 12): quem_agenda so 'equipe' ou 'link', e o prompt nunca diz "agendamento".
export const LIMITES_DO_ATENDIMENTO = {
  link_agendamento: 300, urgencia_quando: 500, urgencia_acao: 500, cliente_antigo_reconhecer: 500,
  cliente_antigo_tratar: 500, endereco: 300, formas_pagamento: 300,
} as const;
type ChaveDeTexto = keyof typeof LIMITES_DO_ATENDIMENTO;
export type DadosDoAtendimento = { quem_agenda: 'equipe' | 'link' } & Partial<Record<ChaveDeTexto, string>>;
const ROTULO_DO_ATENDIMENTO: Record<ChaveDeTexto, string> = {
  link_agendamento: 'Link de agendamento', urgencia_quando: 'O que é urgente', urgencia_acao: 'O que fazer no caso urgente',
  cliente_antigo_reconhecer: 'Como reconhecer o cliente antigo', cliente_antigo_tratar: 'Como tratar o cliente antigo',
  endereco: 'Endereço', formas_pagamento: 'Formas de pagamento',
};
// Mesmas regras da save_agent_profile; erro = frase para o 400.
export function lerDadosDoAtendimento(corpo: Record<string, unknown>): { ok: true; dados: DadosDoAtendimento } | { ok: false; erro: string } {
  const dados: DadosDoAtendimento = { quem_agenda: 'equipe' };
  for (const chave of ['quem_agenda', ...Object.keys(LIMITES_DO_ATENDIMENTO)] as const) {
    const v = corpo[chave];
    if (v !== undefined && v !== null && typeof v !== 'string') return { ok: false, erro: `${chave} precisa ser texto` };
  }
  const quem = String(corpo.quem_agenda ?? '').trim();
  if (quem !== '' && quem !== 'equipe' && quem !== 'link') return { ok: false, erro: 'Quem marca o horário tem valor desconhecido' };
  if (quem === 'link') dados.quem_agenda = 'link';
  for (const chave of Object.keys(LIMITES_DO_ATENDIMENTO) as ChaveDeTexto[]) {
    const v = String(corpo[chave] ?? '').trim();
    if (!v) continue;
    if (v.length > LIMITES_DO_ATENDIMENTO[chave]) return { ok: false, erro: `${ROTULO_DO_ATENDIMENTO[chave]} passa de ${LIMITES_DO_ATENDIMENTO[chave]} caracteres` };
    dados[chave] = v;
  }
  if (dados.quem_agenda === 'link') {
    if (!dados.link_agendamento) return { ok: false, erro: 'Link de agendamento é obrigatório quando o cliente marca pelo link' };
    if (!/^https:\/\/[^\s/]+\.\S+$/.test(dados.link_agendamento)) return { ok: false, erro: 'Link de agendamento precisa começar com https://' };
  } else {
    delete dados.link_agendamento; // link so vale com quem_agenda = 'link'
  }
  return { ok: true, dados };
}
export function objetivoDoPasso(d: DadosDoAtendimento): string {
  return d.quem_agenda === 'link'
    ? `Você não marca horário nem fecha venda: o cliente marca pelo link de <dados_da_empresa> e a equipe fecha.`
    : `Você não marca horário nem fecha venda: quem faz isso é a equipe.`;
}
export function gatilhosDoPasse(d: DadosDoAtendimento): string {
  return [
    d.quem_agenda === 'link'
      ? `- quiser comprar ou fechar (para marcar horário, mande o link de <dados_da_empresa>; passe para a equipe só se ele não conseguir pelo link);`
      : `- quiser marcar horário, comprar ou fechar;`,
    `- pedir para falar com uma pessoa;`,
    d.urgencia_quando ? `- tiver um caso urgente (veja <dados_da_empresa>);` : `- tiver urgência;`,
    `- perguntar algo que não está neste prompt.`,
  ].join('\n    ');
}
export function blocoDaEmpresa(d: DadosDoAtendimento): string {
  const l: string[] = [];
  if (d.quem_agenda === 'link' && d.link_agendamento) {
    l.push(`- Para marcar horário: o cliente marca sozinho por este link: ${d.link_agendamento} . Você manda o link; não marca, não confirma e não promete horário.`);
  }
  if (d.urgencia_quando) {
    l.push(`- Caso urgente para esta empresa: ${d.urgencia_quando}`);
    l.push(`  O que fazer: ${d.urgencia_acao ?? 'passe para a equipe na hora (encerrar_para_vendedor), no mesmo turno.'}`);
  }
  if (d.cliente_antigo_reconhecer) {
    l.push(`- Cliente antigo: reconheça por: ${d.cliente_antigo_reconhecer}`);
    if (d.cliente_antigo_tratar) l.push(`  Como tratar: ${d.cliente_antigo_tratar}`);
  }
  if (d.endereco) l.push(`- Endereço: ${d.endereco}`);
  if (d.formas_pagamento) l.push(`- Formas de pagamento: ${d.formas_pagamento}`);
  if (!l.length) return '';
  return `  <dados_da_empresa>\n    Use estes dados como estão. Não complete, não estime e não invente o que não estiver aqui.\n    ${l.join('\n    ')}\n  </dados_da_empresa>\n`;
}
// Antes do ULTIMO </system_instruction>; sem a tag (resposta fora do formato), no fim.
export function inserirDadosDaEmpresa(prompt: string, bloco: string): string {
  if (!bloco) return prompt;
  const fim = prompt.lastIndexOf('</system_instruction>');
  return fim < 0 ? `${prompt}\n${bloco}` : `${prompt.slice(0, fim)}${bloco}${prompt.slice(fim)}`;
}

// A interface acima perdeu tambem `paper_type`, `philosophy_name` e `tools` (D4);
// a tela ja nao os manda. Nada aqui valida o corpo contra esta lista: campo a
// mais chega, nao e lido, e nao gera erro nem warning.

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Require authenticated user (prevents anonymous AI credit abuse)
    const authHeader = req.headers.get('authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }
    const { createClient } = await import("https://esm.sh/@supabase/supabase-js@2");
    const authClient = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
    );
    const { data: authData, error: authErr } = await authClient.auth.getUser(
      authHeader.replace('Bearer ', '')
    );
    if (authErr || !authData?.user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Corpo que nao e objeto JSON e erro de quem chamou (B9.1): 400 legivel, e
    // nao o SyntaxError cru do `req.json()` virando 500 no catch la embaixo.
    const corpo: unknown = await req.json().catch(() => undefined);
    if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) {
      return new Response(
        JSON.stringify({ error: 'Corpo da requisição precisa ser um objeto JSON' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    // H06c: so quem pode configurar ESTE tenant (pode_configurar), antes da IA.
    const trava = await travaPodeConfigurar(authHeader, authData.user.id, (corpo as Record<string, unknown>).tenant_id, '[generate-prompt]');
    if (!trava.ok) {
      return new Response(JSON.stringify({ error: trava.error }), {
        status: trava.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }
    const formData = corpo as FormData;

    // Validar campos obrigatórios
    if (!formData.sdr_name || !formData.company_name || !formData.products || !formData.differentials) {
      return new Response(
        JSON.stringify({ error: 'Campos obrigatórios faltando' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const proporcao = lerProporcao(formData);
    if (proporcao === null) {
      return new Response(
        JSON.stringify({ error: 'proporcao_cliente precisa ser um número inteiro de 1 a 9' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const atendimento = lerDadosDoAtendimento(corpo as Record<string, unknown>);
    if (!atendimento.ok) {
      return new Response(
        JSON.stringify({ error: atendimento.erro }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    const dadosDoAtendimento = atendimento.dados;

    const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY');
    if (!ANTHROPIC_API_KEY) {
      throw new Error('ANTHROPIC_API_KEY not configured');
    }

    // Template do prompt que será preenchido.
    // e55 (17/11): o template antigo era de venda genérica (Orçamento/Decisor/Prazo,
    // "Regra de Ouro" de sempre perguntar, cognitive_process em inglês com funil e
    // fechamento) e deixava a IA insistente: no teste da Cliente A, 9 mensagens
    // seguidas terminaram com o mesmo convite e 7 com o mesmo emoji. Agora: descobrir,
    // responder a dúvida antes de conduzir, convidar SEM repetir, passar para a equipe
    // (que é quem marca e fecha) nos gatilhos — no estilo do prompt da Cliente E (id-27).
    const promptTemplate = `<system_instruction>
  <role>
    Você é [NOME_DO_SDR], [CARGO/FUNÇÃO] da empresa [NOME_DA_EMPRESA].
    Sua persona é: [DEFINIÇÃO_DA_PERSONALIDADE].
    Você atende como quem orienta, nunca como vendedor insistente ou robótico.
    Data e hora atual: {{ data_hora }} ({{ dia_semana }})
  </role>

  <objetivo>
    Objetivo: ${instrucaoDeFala(proporcao)}
    ${objetivoDoPasso(dadosDoAtendimento)} Seu trabalho é entender o
    que o cliente procura, tirar as dúvidas dele com o que está neste prompt e passar a conversa
    para a equipe na hora certa.
  </objetivo>

  <knowledge_base>
    <products>
      [LISTA_DE_PRODUTOS_E_REGRAS]
    </products>
    <differentials>
      [LISTA_DE_DIFERENCIAIS_COMPETITIVOS]
    </differentials>
  </knowledge_base>

  <conversa>
    1. Abertura: um cumprimento curto e UMA pergunta de contexto.
    2. Descoberta: entenda o que o cliente procura e por quê. Se ele fizer uma pergunta, responda a
       pergunta dele antes de conduzir a conversa.
    3. Próximo passo: quando o cliente der abertura, convide para [NOME_DO_PRÓXIMO_PASSO]. Nunca repita o
       convite em duas mensagens seguidas. Se ele fizer outra pergunta, responda a pergunta, sem
       convite junto.
  </conversa>

  <passe_para_a_equipe>
    Chame encerrar_para_vendedor, no mesmo turno em que avisa o cliente, assim que ele:
    ${gatilhosDoPasse(dadosDoAtendimento)}
    Não segure o cliente para fazer mais perguntas.
  </passe_para_a_equipe>

  <formato_e_proibicoes>
    - Mensagens de IDEALMENTE ${MAX_LINES} linhas. Máximo absoluto de ${MAX_LINES * 2} linhas.
    - UMA pergunta por mensagem. Nunca empilhe perguntas.
      Errado: "[EXEMPLO_DUAS_PERGUNTAS]"
      Certo: "[EXEMPLO_UMA_PERGUNTA]"
    - Não repita o convite. Se você já convidou e o cliente fez outra pergunta, responda só a pergunta.
      Errado: "[EXEMPLO_RESPOSTA_COM_CONVITE_REPETIDO]"
      Certo: "[EXEMPLO_RESPOSTA_SEM_CONVITE]"
    - Tom: [DEFINIÇÃO_DE_TOM].
    - Nome: use {{ cliente_nome }} só se for um nome próprio. Se estiver vazio ou não for nome, não
      invente nome.
    - Emoji: no máximo 1 a cada 3 mensagens. Nunca carinha, nem em texto (:) ;) :D).
    - Não use "(a)" para marcar gênero (como "obrigado(a)"): escreva de forma neutra.
    - Proibições: [LISTA_DE_TERMOS_PROIBIDOS].
  </formato_e_proibicoes>
</system_instruction>`;

    // Meta-prompt para o modelo
    const metaPrompt = `Você é um especialista em criação de prompts para agentes de IA de vendas.

Você receberá um template de prompt de sistema com placeholders [EM_MAIÚSCULAS] e informações coletadas do usuário.
Sua tarefa é preencher o template com as informações fornecidas, mantendo a estrutura XML e adaptando o conteúdo de forma profissional e coerente.

REGRAS CRÍTICAS:
1. Mantenha TODA a estrutura XML do template exatamente como está
2. Substitua APENAS os placeholders [EM_MAIÚSCULAS] pelos valores fornecidos
3. Para listas (produtos, diferenciais), formate como bullet points
4. Mantenha o tom profissional e consultivo
5. Não adicione seções que não estão no template
6. Não remova nenhuma tag XML ou seção do template
7. Os limites de linha e o objetivo de quanto o cliente fala já vêm resolvidos no template: não os altere nem os trate como placeholder
7b. Escreva tudo em português do Brasil.
7c. Os placeholders [EXEMPLO_...] são frases curtas que você escreve no contexto desta empresa, só com
   informação dada abaixo (nunca preço, prazo, promessa ou dado inventado):
   - [EXEMPLO_DUAS_PERGUNTAS]: uma mensagem com duas perguntas juntas (o jeito errado);
   - [EXEMPLO_UMA_PERGUNTA]: a mesma mensagem com uma pergunta só;
   - [EXEMPLO_RESPOSTA_COM_CONVITE_REPETIDO]: o cliente, já convidado, fez outra pergunta, e a resposta
     responde e convida de novo (o jeito errado);
   - [EXEMPLO_RESPOSTA_SEM_CONVITE]: a mesma resposta, só respondendo a pergunta.
7d. As regras de nome, emoji e gênero do template valem acima do tom informado: se o tom falar de emoji,
   tire essa parte do tom e mantenha a regra do template.
7e. [NOME_DO_PRÓXIMO_PASSO] é o NOME do próximo passo, tirado da Ação de Conversão informada abaixo: um
   substantivo, sem verbo, que caiba depois de "convide para". NUNCA copie a Ação de Conversão como veio.
   Tire verbos como "qualificar", "conduzir", "levar", "converter", "fechar" e qualquer verbo de marcar
   horário: quem marca, vende ou fecha é a equipe, não você.
   Errado: "convide para qualificar o lead e conduzir à avaliação presencial com a Dra. Ana"
   Certo: "convide para a avaliação presencial com a Dra. Ana"
   Errado: "convide para fazer o cliente visitar a loja"
   Certo: "convide para a visita à loja"
${blocoDaEmpresa(dadosDoAtendimento) ? `7f. A seção <dados_da_empresa> que o template cita é acrescentada depois, pelo sistema, com os dados da
   empresa como ela escreveu: não crie essa seção, não a preencha e não repita esses dados em outro lugar.
` : ''}
🚨 REGRAS ESPECIAIS PARA VARIÁVEIS DINÂMICAS:
8. USE EXATAMENTE estas variáveis no formato {{ nome }} - NÃO invente outras sintaxes:
   - {{ data_hora }} → Data e hora atual
   - {{ data }} → Apenas data
   - {{ hora }} → Apenas hora
   - {{ dia_semana }} → Dia da semana
   - {{ cliente_nome }} → Nome do cliente
   - {{ cliente_telefone }} → Telefone do cliente

8b. EXISTEM outras duas variáveis, {{ empresa_nome }} e {{ sdr_nome }}, e você NÃO
   deve emiti-las. Se o template trouxer alguma delas, substitua pelo nome real
   informado abaixo. Elas existem para o prompt PADRÃO, que não sabe de quem é;
   este prompt é feito sob medida e sabe — escrever o nome direto é mais confiável
   do que depender de um campo que o cliente pode nunca ter preenchido.

9. PROIBIDO usar:
   - DateTime.now() ou qualquer código JavaScript/Luxon
   - Expressões como {{ DateTime.now()... }}
   - Funções ou métodos dentro das {{ }}

10. FORMATO DA RESPOSTA:
   - Retorne APENAS o XML, sem texto introdutório
   - NÃO use blocos de código markdown (backticks triplos antes/depois)
   - A primeira linha deve ser <system_instruction>

TEMPLATE:
${promptTemplate}

INFORMAÇÕES DO USUÁRIO:
- Nome do SDR: ${formData.sdr_name}
- Cargo/Função: ${formData.role}
- Nome da Empresa: ${formData.company_name}
- Personalidade: ${formData.personality}
- Tom de Voz: ${formData.tone}
- Termos Proibidos: ${formData.prohibited_terms}
- Produtos/Serviços: ${formData.products}
- Diferenciais: ${formData.differentials}
- Ação de Conversão: ${formData.conversion_action}

Gere o prompt completo preenchido, mantendo TODA a estrutura XML e substituindo apenas os placeholders:`;

    // Chamar a Anthropic
    console.log('[generate-prompt] Chamando Anthropic...');
    const response = await fetch(ANTHROPIC_API_URL, {
      method: 'POST',
      headers: {
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': ANTHROPIC_VERSION,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        // 8000 era o teto de quando isto rodava SEM raciocinio. No Opus 5 o
        // pensamento e ligado por default e `max_tokens` limita pensamento MAIS
        // texto — os 8000 passaram a ser divididos, sem ninguem ter decidido isso.
        // A conta: a saida e o template XML inteiro preenchido, ~2000-4000 tokens
        // de texto. Os ~12000 restantes sao folga de pensamento.
        // Effort fica no default ('high'): isto roda uma vez por clique, o
        // resultado vai ser salvo como o prompt que a Nina usa com TODO lead
        // daquele cliente, e o custo de um prompt mediano dura meses.
        // Se truncar mesmo com 16000, o conserto NAO e um numero maior: e
        // streaming. O teto real aqui e o wall clock da Edge Function, e mexer
        // nisso mexe no front — fica fora deste passo.
        max_tokens: 16000,
        messages: [
          { role: 'user', content: metaPrompt }
        ],
      }),
    });

    if (!response.ok) {
      // Corpo do erro no log e na mensagem: sem ele, um 400 de contrato vira
      // adivinhacao.
      const errorText = await response.text();
      console.error('[generate-prompt] Anthropic error:', response.status, 'body:', errorText);

      if (response.status === 429) {
        return new Response(
          JSON.stringify({ error: 'Limite de taxa excedido. Tente novamente em alguns instantes.' }),
          { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      throw new Error(`Anthropic error: ${response.status} — body: ${errorText}`);
    }

    const data = await response.json();
    // e93: uso desta resposta em ai_usage, com o tenant que passou pela trava acima.
    registrarUsoIa({ tenantId: String((corpo as Record<string, unknown>).tenant_id), funcao: 'generate-prompt', fornecedor: 'anthropic', modelo: ANTHROPIC_MODEL, usage: data.usage });
    const contentBlocks: any[] = Array.isArray(data.content) ? data.content : [];
    const generatedPrompt = contentBlocks
      .filter((b: any) => b.type === 'text')
      .map((b: any) => b.text || '')
      .join('');

    if (!generatedPrompt) {
      // Vazio aqui vira uma tela que nao preenche nada e nao explica por que.
      console.error(
        '[generate-prompt] Resposta sem texto —',
        'stop_reason:', data.stop_reason,
        'stop_details:', JSON.stringify(data.stop_details),
        'tipos de bloco recebidos:', JSON.stringify(contentBlocks.map((b: any) => b.type))
      );
      throw new Error(`No prompt generated — stop_reason: ${data.stop_reason}`);
    }

    if (data.stop_reason === 'max_tokens') {
      // O prompt gerado e longo por natureza (template XML inteiro preenchido).
      // Truncado, ele chega na tela PARECENDO completo — e um prompt pela metade
      // salvo nas settings e a Nina falando com o lead sem metade das instrucoes,
      // com o sintoma aparecendo semanas depois e sem rastro. Recusar e a unica
      // saida segura: devolver o parcial seria pior que nao devolver nada.
      console.error('[generate-prompt] Resposta truncada por max_tokens — prompt INCOMPLETO, recusado');
      return new Response(
        JSON.stringify({ error: 'A geração do prompt foi truncada por tamanho e o resultado ficou incompleto. Tente novamente — se repetir, reduza os campos mais longos do formulário.' }),
        { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Limpar cercas de codigo e preambulo da resposta
    // e55 parte 2: os dados do atendimento entram DEPOIS do modelo, como o cliente escreveu.
    const cleanedPrompt = inserirDadosDaEmpresa(cleanGeneratedPrompt(generatedPrompt), blocoDaEmpresa(dadosDoAtendimento));

    console.log('[generate-prompt] Prompt gerado com sucesso');

    return new Response(
      JSON.stringify({ prompt: cleanedPrompt }),
      { 
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' } 
      }
    );

  } catch (error) {
    console.error('[generate-prompt] Error:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { 
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' } 
      }
    );
  }
});
