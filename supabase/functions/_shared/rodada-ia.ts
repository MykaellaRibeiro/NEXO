// ============================================================================
// RODADA DA IA — uma rodada do modelo SEM gravar nada (D13a).
// ============================================================================
// Recortado do `processQueueItem` do nina-orchestrator (ff3bd39, :791-1394) sem
// mudar a logica: montagem do prompt, tools, chamada a Anthropic, rodada de busca
// no catalogo, guard `invented_product` e leitura do pedido de handoff. Quem
// chama e o orquestrador (e, na D13b, o `agent-preview`). As ESCRITAS do turno
// continuam todas no orquestrador, na mesma ordem.
//
// So LE: `products` e `search_products`, sempre filtrados por `tenantId` da
// entrada (service_role bypassa RLS: esse filtro e o recorte entre clientes).
// ============================================================================

import { codigoNoLog } from './log-entrada.ts';
import { formatBusinessDays, nextBusinessSlot } from './next-business-slot.ts';
import { TEMPO_LIMITE } from './tempo-limite.ts';
// Reexportado: o orquestrador o importa daqui junto com o resto da rodada.
export { codigoNoLog };

export const ANTHROPIC_VERSION = "2023-06-01";
// Constante unica do modelo desta function. O mapa de `ai_model_mode`
// (getModelSettings, getAdaptiveSettings) escolhe SO o `effort` — todos os
// galhos devolvem esta mesma constante. Trocar aqui troca em todos.
// B15: opus-5 -> sonnet-5. O corpo enviado nao muda: Sonnet 5 aceita
// `output_config.effort` nos cinco niveis e roda pensamento adaptativo com o
// campo `thinking` ausente, igual ao Opus 5.
export const ANTHROPIC_MODEL = "claude-sonnet-5";

// ============================================================================
// RELOGIO DE PAREDE DO TENANT — FONTE UNICA DE "QUE HORAS SAO AGORA"
// ============================================================================
// Havia DUAS contas de hora neste arquivo, e as duas ignoravam
// `nina_settings.timezone` — coluna que existe e e NOT NULL DEFAULT
// 'America/Sao_Paulo' desde 20251126124558:278:
//
//   1. `processPromptTemplate` formatava data e hora com fuso FIXO no codigo. O
//      cliente que configurasse outro fuso continuava recebendo Sao Paulo, e a IA
//      raciocinava sobre "hoje" e "agora" errados.
//
//   2. As validacoes de agendamento (saíram no B6.1 junto com as funcoes
//      `*FromAI`, que nao tinham chamador desde o B7b) comparavam hora sem fuso.
//
// POR QUE COMPARAR CAMPO A CAMPO E NAO CONSTRUIR UM `Date`
// Construir o instante correto a partir de "14:00 no fuso X" exige o offset
// naquela data, e o offset muda com horario de verao. Aritmetica de offset escrita
// a mao erra na semana da virada — e erra em silencio. Aqui nao ha offset na
// conta: o `Intl` diz que DIA e que HORA sao agora naquele fuso (ele ja resolve
// DST), e a comparacao e entre dois relogios de parede do mesmo fuso.
// A data compara como string porque `YYYY-MM-DD` e zero-padded e de largura fixa,
// entao ordem lexicografica == ordem cronologica.
export function tenantNow(settings: any, now: Date = new Date()) {
  const timeZone = settings?.timezone || 'America/Sao_Paulo';

  // `formatToParts` em vez de `format()`: o `YYYY-MM-DD` sai montado por nos, e
  // nao herdado do jeito que um locale decide escrever data.
  // `hourCycle: 'h23'` em vez de `hour12: false` (o que estava aqui antes): com
  // `hour12: false` parte das engines devolve '24' para a meia-noite, e '24:00'
  // nao exibe certo no prompt nem ordena certo em conta nenhuma.
  const parts: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat('pt-BR', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }

  return {
    timeZone,
    // Para comparar dia com dia no fuso do tenant (aviso fora do horario).
    isoDate: `${parts.year}-${parts.month}-${parts.day}`,
    // Para o texto do prompt — formato brasileiro, igual ao que ja era.
    dateBR: `${parts.day}/${parts.month}/${parts.year}`,
    timeBR: `${parts.hour}:${parts.minute}:${parts.second}`,
    weekday: new Intl.DateTimeFormat('pt-BR', { timeZone, weekday: 'long' }).format(now),
  };
}

// ============================================================================
// CATALOGO (D30-min) — texto fixo, formato do tool_result e o guard.
// ============================================================================
export const MAX_BUSCAS_POR_TURNO = 2;
// D30b: teto de uma busca. A busca normal leva bem menos; passado isso, o lead
// espera menos se a IA responder sem catalogo do que se o turno ficar preso.
export const TEMPO_LIMITE_BUSCA_MS = 3000;
// IA-1: voltas com `tool_result` quando o modelo responde so com tool e o lead
// precisa de texto (ver o laco "SO TOOL, SEM TEXTO" em `rodadaIA`).
export const MAX_VOLTAS_SEM_TEXTO = 2;

// Vai no FIM do system, e so para tenant com produto ativo. O jeito de falar
// continua do prompt do cliente; aqui so o contrato da ferramenta e o "nao
// invente". "Nao calcule" reduz o falso positivo do guard (total, parcela).
export const BLOCO_CATALOGO =
  `\n\n<catalogo>\n` +
  `Esta empresa tem catalogo de produtos. Sempre que o lead perguntar de produto, preco, ` +
  `disponibilidade ou estoque, chame a ferramenta buscar_produtos ANTES de responder, com 2 a 4 ` +
  `palavras que nomeiem o produto (ex.: "tenis preto") — nunca a frase inteira do lead.\n\n` +
  `REGRAS:\n` +
  `- So cite produto, preco e estoque que vieram da ferramenta NESTE turno. Nao use preco do ` +
  `historico, da memoria nem de suposicao.\n` +
  `- Escreva preco como R$ 0,00, exatamente o valor que a ferramenta devolveu.\n` +
  `- Se a ferramenta nao achar o item, diga que vai verificar com a equipe. Nao invente nome, ` +
  `preco nem estoque.\n` +
  `- Nao calcule total, parcela, desconto nem frete.\n` +
  `- Qualificacao: se o lead falou de um produto ou categoria, chame buscar_produtos ANTES de ` +
  `fazer a proxima pergunta de qualificacao e ofereca opcoes reais que a ferramenta devolveu. ` +
  `Se o lead nao falou de produto, nao consulte o catalogo.\n` +
  `</catalogo>`;

// Codex R7 item 7 (13/11): neutro e SEM PROMESSA. O texto anterior ("Vou verificar
// com a equipe e te retorno") prometia um retorno que ninguem recebe: o guard
// cancela o handoff da rodada e nao avisa a equipe. Agora diz o que e verdade nos
// dois casos em que dispara (item fora do catalogo OU preco que nao bate) e devolve
// a vez ao lead.
export const TEXTO_GUARD_PRODUTO =
  'Não consegui confirmar esse item no catálogo agora. Pode me dizer o nome ou o código do produto?';

const LIMITE_TOOL_RESULT = 2000;
const formatoReais = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const reais = (v: unknown) => `R$ ${formatoReais.format(Number(v))}`;
const temValor = (v: unknown) => v !== null && v !== undefined && Number.isFinite(Number(v));

// Uma linha por produto, ate 8, teto de ~2000 caracteres no total (~600 tokens).
// `r11` (D30, so empresa de QA ate a D40 — regra 11): busca vazia vira o caso 2
// do PRD R-11, "nao tenho esse item" + oferecer a equipe. Sem a marca, o texto
// da D30-min, igual ao de antes.
export function formatarResultadoBusca(consulta: string, linhas: any[], r11 = false): string {
  if (!linhas.length) {
    if (r11) {
      return `Nenhum produto encontrado no catalogo para "${consulta}". Diga ao lead, com ` +
        `clareza, que nao tem esse item no catalogo e ofereca falar com alguem da equipe. ` +
        `Nao cite nome, preco nem estoque.`;
    }
    return `Nenhum produto encontrado no catalogo para "${consulta}". Diga ao lead que vai ` +
      `verificar com a equipe; nao cite nome, preco nem estoque.`;
  }
  let texto = `Produtos do catalogo para "${consulta}":`;
  for (const l of linhas.slice(0, 8)) {
    const preco = temValor(l.price) ? reais(l.price) : 'preco nao informado';
    const promo = temValor(l.price_promotional) ? ` (promocao ${reais(l.price_promotional)})` : '';
    const estoque = temValor(l.stock) ? String(l.stock) : 'nao informado';
    const categoria = l.category ? ` | ${l.category}` : '';
    const descricao = l.description ? ` | ${String(l.description).replace(/\s+/g, ' ').trim().slice(0, 160)}` : '';
    const linha = `\n- ${l.name} | ${preco}${promo} | estoque: ${estoque}${categoria}${descricao}`;
    if (texto.length + linha.length > LIMITE_TOOL_RESULT) break;
    texto += linha;
  }
  return texto;
}

// Todo "R$ <valor>" do texto, em centavos. Aceita "R$ 1.299,90", "R$1299,9",
// "R$ 299.90" e "R$ 49".
export function centavosCitados(texto: string): number[] {
  const achados: number[] = [];
  for (const m of texto.matchAll(/R\$\s*(\d{1,3}(?:\.\d{3})+|\d+)(?:[.,](\d{1,2}))?/g)) {
    const inteiro = Number(m[1].replace(/\./g, ''));
    const centavos = m[2] ? Number(m[2].padEnd(2, '0')) : 0;
    achados.push(inteiro * 100 + centavos);
  }
  return achados;
}

export function precoInventado(texto: string, permitidos: Set<number>): boolean {
  return centavosCitados(texto).some((c) => !permitidos.has(c));
}

export function processPromptTemplate(prompt: string, contact: any, settings: any): string {
  const clock = tenantNow(settings);

  // NOME DA EMPRESA — a precedencia importa e o criterio nao e elegancia:
  // NENHUM lead de NENHUM cliente pode ouvir o nome de outra empresa.
  //   1. `settings.company_name` — o que o cliente digitou. Nasce NULL
  //      (20251129014357:3), e o front grava NULL de volta quando o campo e
  //      esvaziado (`AgentSettings.tsx:281`), entao NAO da para parar aqui.
  //   2. `settings.tenant.name` — `tenants.name` e NOT NULL (20260715032122:14),
  //      entao tenant novo nasce com o nome real da empresa dele sem ninguem
  //      digitar nada. Vem do embed da propria linha, no mesmo round-trip.
  //   3. literal neutro — o degrau que fecha o criterio. Um prompt generico e um
  //      bug visivel e inofensivo; o nome de outro cliente e vazamento.
  // As tres pontas so podem produzir dado DESTE tenant ou uma constante. Nao ha
  // caminho em que uma delas leia a linha de outro.
  const companyName = settings?.company_name || settings?.tenant?.name || 'nossa empresa';

  // NOME DA SDR — sem degrau de banco no meio. Codex R7 item 7 (13/11): sem
  // sdr_name, NEUTRO, e nao mais 'Nina' (marca da Wolf: a IA do cliente se
  // apresentava com um nome que a empresa nao escolheu; um nome so, o do
  // sdr_name, como em `garantirApresentacao`). Sem nome, a apresentacao garantida
  // nao entra (`precisaApresentar` exige sdr_name).
  const sdrName = (typeof settings?.sdr_name === 'string' && settings.sdr_name.trim()) || 'a equipe de atendimento';

  const variables: Record<string, string> = {
    'data_hora': `${clock.dateBR} ${clock.timeBR}`,
    'data': clock.dateBR,
    'hora': clock.timeBR,
    'dia_semana': clock.weekday,
    // 13/11 (tech lead): sem nome, VAZIO. 'Cliente' virava nome: o modelo
    // chamava o lead de "Cliente" ou inventava um ("Maria", "Fernanda").
    'cliente_nome': contact?.name || contact?.call_name || '',
    'cliente_telefone': contact?.phone_number || '',
    'empresa_nome': companyName,
    'sdr_nome': sdrName,
  };

  // `??` e nao `||` (B6.5): variavel que existe e vale '' (contato sem telefone)
  // entra vazia; so placeholder de variavel que NAO existe fica como esta.
  return prompt.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, varName) => {
    return variables[varName] ?? match;
  });
}

function buildEnhancedPrompt(basePrompt: string, contact: any, memory: any): string {
  let contextInfo = '';

  if (contact) {
    contextInfo += `\n\nCONTEXTO DO CLIENTE:`;
    if (contact.name) contextInfo += `\n- Nome: ${contact.name}`;
    if (contact.call_name) contextInfo += ` (trate por: ${contact.call_name})`;
    if (contact.tags?.length) contextInfo += `\n- Tags: ${contact.tags.join(', ')}`;
  }

  if (memory && Object.keys(memory).length > 0) {
    contextInfo += `\n\nMEMÓRIA DO CLIENTE:`;
    
    if (memory.lead_profile) {
      const lp = memory.lead_profile;
      if (lp.interests?.length) contextInfo += `\n- Interesses: ${lp.interests.join(', ')}`;
      if (lp.products_discussed?.length) contextInfo += `\n- Produtos discutidos: ${lp.products_discussed.join(', ')}`;
      if (lp.lead_stage) contextInfo += `\n- Estágio: ${lp.lead_stage}`;
    }
    
    if (memory.sales_intelligence) {
      const si = memory.sales_intelligence;
      if (si.pain_points?.length) contextInfo += `\n- Dores: ${si.pain_points.join(', ')}`;
      if (si.next_best_action) contextInfo += `\n- Próxima ação sugerida: ${si.next_best_action}`;
    }
  }

  return basePrompt + contextInfo;
}

export function getModelSettings(
  settings: any,
  message: any,
  contact: any,
  clientMemory: any
): { model: string; effort: string } {
  // B6.2: sem modo gravado vale o padrao decidido, 'pro' (effort medium) — o
  // mesmo DEFAULT da coluna. Era 'flash', e NULL virava o esforco mais baixo.
  const modelMode = settings?.ai_model_mode || 'pro';

  // `ai_model_mode` continua com os mesmos valores gravados no banco
  // ('flash' | 'pro' | 'pro3' | 'adaptive') — renomear e migration + UI, nao e
  // deste passo. O que o modo escolhe agora e o nivel de esforco, nao o modelo.
  switch (modelMode) {
    case 'flash':
      return { model: ANTHROPIC_MODEL, effort: 'low' };
    case 'pro':
      return { model: ANTHROPIC_MODEL, effort: 'medium' };
    case 'pro3':
      return { model: ANTHROPIC_MODEL, effort: 'high' };
    case 'adaptive':
      return getAdaptiveSettings(message, contact, clientMemory);
    default:
      // Valor fora do CHECK: o mesmo padrao do NULL, e nao um segundo fallback.
      return { model: ANTHROPIC_MODEL, effort: 'medium' };
  }
}

function getAdaptiveSettings(
  message: any,
  contact: any,
  clientMemory: any
): { model: string; effort: string } {
  // Os niveis abaixo sao ESTIMATIVA — nao houve medicao de latencia por nivel de
  // effort. Esforco maior responde mais devagar, e num SDR de WhatsApp lead
  // esperando e lead perdido: por isso 'urgente' pede o nivel MAIS BAIXO dos
  // galhos, nao o mais alto. Registrado na lista "fora do escopo" para medicao
  // com trafego real.
  const defaultSettings = {
    model: ANTHROPIC_MODEL,
    effort: 'medium'
  };

  // `message?` porque num follow-up nao ha mensagem: nenhuma palavra-chave casa,
  // e o turno cai no default — que e o comportamento certo, ja que a heuristica
  // le a fala do lead e aqui nao houve fala.
  const userContent = message?.content?.toLowerCase() || '';

  const isComplaintKeywords = ['problema', 'erro', 'não funciona', 'reclamação', 'péssimo', 'horrível'];
  const isSalesKeywords = ['preço', 'valor', 'desconto', 'comprar', 'contratar', 'plano'];
  const isTechnicalKeywords = ['como funciona', 'integração', 'api', 'configurar', 'instalar'];
  const isUrgentKeywords = ['urgente', 'agora', 'rápido', 'emergência'];

  const isComplaint = isComplaintKeywords.some(k => userContent.includes(k));
  const isSales = isSalesKeywords.some(k => userContent.includes(k));
  const isTechnical = isTechnicalKeywords.some(k => userContent.includes(k));
  const isUrgent = isUrgentKeywords.some(k => userContent.includes(k));

  const qualificationScore = clientMemory?.lead_profile?.qualification_score || 0;

  // Urgente vem antes de reclamacao: quem escreve 'urgente' quer resposta rapida,
  // mesmo que a mensagem tambem pareca reclamacao.
  if (isUrgent) {
    return { model: ANTHROPIC_MODEL, effort: 'medium' };
  }

  if (isComplaint) {
    return { model: ANTHROPIC_MODEL, effort: 'high' };
  }

  if (isTechnical) {
    return { model: ANTHROPIC_MODEL, effort: 'high' };
  }

  if (isSales && qualificationScore > 50) {
    return { model: ANTHROPIC_MODEL, effort: 'medium' };
  }

  return defaultSettings;
}

// REGRAS DO CANAL (13/11, tech lead; prova em docs/provas/ADERENCIA-CLIENTE-E.md).
// Fatos que o prompt da empresa nao tem como saber e o modelo inventava:
// o horario (cadastrado em nina_business_hours, nao no prompt), o que a IA
// consegue mandar (so texto: prometia "te mando fotos e videos") e o nome do
// lead quando ele nao tem nome (inventava "Camila", "Lucas"). Vai DEPOIS do
// prompt da empresa e nao dita tom. Emoji NAO entra aqui (2a rodada, 13/11): a
// regra generica nao segurava; o servidor tira as carinhas (semCarinha) e o
// resto e do prompt da empresa.
const HH = (h: string) => { const [a, b] = String(h).slice(0, 5).split(':'); return `${Number(a)}h${b && b !== '00' ? b : ''}`; };
export function blocoRegrasDoCanal(
  horarios: { weekday: number; opens_at: string | null; closes_at: string | null; is_closed: boolean }[] | null,
  fuso: string,
  nomeDoLeadConhecido = true,
): string {
  const abertos = (horarios ?? []).filter((h) => !h.is_closed && h.opens_at && h.closes_at && Number.isInteger(h.weekday));
  let horario: string;
  if (abertos.length === 0) {
    horario = `- Horario de atendimento: nao cadastrado. Nao informe horario nem dia de atendimento; se o lead perguntar, ` +
      `passe para a equipe.`;
  } else {
    const grupos = new Map<string, number[]>();
    for (const h of abertos) {
      const k = `${HH(h.opens_at!)}|${HH(h.closes_at!)}`;
      grupos.set(k, [...(grupos.get(k) ?? []), h.weekday]);
    }
    const partes = [...grupos.entries()].map(([k, dias]) => { const [a, f] = k.split('|'); return `${formatBusinessDays(dias)}, das ${a} as ${f}`; });
    const fechados = [0, 1, 2, 3, 4, 5, 6].filter((d) => !abertos.some((h) => h.weekday === d));
    horario = `- Horario de atendimento da empresa (fuso ${fuso}): ${partes.join('; ')}.` +
      (fechados.length ? ` Fechado: ${formatBusinessDays(fechados)}.` : '') +
      ` Nao informe outro horario nem outro dia.`;
  }
  return `\n\n<regras_do_canal>\n` +
    `- Voce so envia texto. Nao manda foto, video nem audio, e nao promete mandar. Se o lead pedir foto, video ` +
    `ou audio, passe para a equipe (encerrar_para_vendedor) no mesmo turno.\n` +
    // e77 (22/11): a IA deduzia regra que a empresa nao escreveu ("sem juros, desde que a
    // parcela fique em R$ 100"; "a limpeza precisa de avaliacao antes"). Vale para todos.
    `- Preco, valor, condicao de pagamento (parcelas, juros, desconto), prazo, garantia e regra de ` +
    `atendimento (o que precisa antes, o que e obrigatorio): afirme so o que esta escrito nesta ` +
    `configuracao ou no resultado de uma busca deste turno, do jeito que esta escrito. Nao deduza, nao ` +
    `junte duas informacoes numa regra nova e nao acrescente condicao ("desde que", "so se", "precisa"). ` +
    `Se o lead perguntar algo disso que nao esta escrito, diga que a equipe confirma e passe para a equipe ` +
    `(encerrar_para_vendedor) no mesmo turno. ` +
    // e76 4o ajuste (23/11, s07/s14/m13/s02): a resposta escrita vale para a pergunta feita de
    // outro jeito; a IA nao promete acao dela; contato com a equipe so passando de fato.
    `A resposta que esta escrita vale para qualquer variacao da pergunta (se esta escrito que nao ha ` +
    `desconto, isso responde "nem a vista?"). Nunca diga que voce mesma vai confirmar, verificar ou ` +
    `retornar. Nunca ofereca contato com a equipe sem passar a conversa (encerrar_para_vendedor). Se ja ` +
    `respondeu pela configuracao, nao acrescente que a equipe confirma. ${REGRA_DO_VALOR_NA_AVALIACAO}\n` +
    (nomeDoLeadConhecido ? '' : `- O nome do lead nao e conhecido; nao chame por nome nem invente um.\n`) +
    `${horario}\n` +
    `</regras_do_canal>`;
}

export function getDefaultSystemPrompt(): string {
  // FONTE UNICA DESTE TEXTO: docs/prompts/prompt-generico-sdr.md. O front tinha
  // uma copia (src/prompts/default-nina-prompt.ts), apagada em a029d27: as duas
  // ja divergiram uma vez (a copia daqui tinha 18 linhas de fluxo de agendamento
  // que a do front nao tinha). Hoje a unica copia em codigo e esta.
  //
  // O QUE SAIU: o prompt do "Viver de IA" — nome de empresa, catalogo de
  // solucoes e knowledge_base de UM cliente especifico — que era o default de
  // TODO tenant. Entrou um prompt de comportamento sem negocio nenhum dentro:
  // quem conta o negocio e o proprio cliente, pelo `system_prompt_override`.
  //
  // TRES CONTRATOS QUE O TEXTO TEM QUE HONRAR, e honra:
  //   1. `<system_instruction>` fica. Nao porque alguem faca parse da tag —
  //      nenhum codigo procura por ela —, mas porque `buildEnhancedPrompt`
  //      concatena CONTEXTO/MEMORIA DO CLIENTE depois do texto INTEIRO, ou seja
  //      FORA da tag. E por isso que o texto diz "fornecidos abaixo desta
  //      instrucao": e onde eles caem de fato.
  //   2. So placeholders do contrato de `processPromptTemplate`. Usa 5 dos 8:
  //      sdr_nome, empresa_nome, data_hora, cliente_nome, cliente_telefone.
  //      Placeholder fora da lista nao estoura — o replace devolve `{{ x }}`
  //      cru para o modelo, e o lead le isso.
  //   3. ~3.7k caracteres, folgado acima do `length > 100` que
  //      validate-setup:156 e health-check:166 usam para dizer que o prompt
  //      esta configurado.
  //
  // B15 acrescentou o bloco ESTILO DA MENSAGEM. Tres coisas nele nao sao
  // preferencia, sao contrato com codigo daqui:
  //   - "linha em branco entre as duas mensagens" e o que
  //     `breakMessageIntoChunks` (:1381) usa para partir (`split(/\n\n+/)`).
  //     Sem a linha em branco o modelo escreve duas mensagens e o lead recebe
  //     uma so.
  //   - negrito com UM asterisco e a sintaxe do WhatsApp. Markdown de dois
  //     chega cru no aparelho do lead: nada no caminho de envio converte.
  //   - o travessao saiu tambem da PROSA desta instrucao, nao so da regra.
  //     Mandar nao usar num texto cheio deles e sinal misturado.
  //
  // O BLOCO DE AGENDAMENTO SAIU DE PROPOSITO: agendamento nao e capacidade da
  // Nina — ela vai ate a qualificacao. Quando este texto entrou (B7) as tools
  // ainda eram oferecidas quando `ai_scheduling_enabled !== false`, e a coluna
  // nascia `DEFAULT true`: instrucao fora, ferramenta dentro. O B7b fechou os
  // dois lados — as tools de agendamento sairam do arquivo e o default da coluna
  // virou `false` (20260825120000_nina_nao_agenda.sql). Instrucao e ferramenta
  // agora batem. Isso continua valendo: a unica tool que existe hoje e a do B16
  // (`encerrar_para_vendedor`, :968), que e o oposto de agendar — e a Nina
  // dizendo que a conversa passou do ponto dela.
  //
  // B16 acrescentou o bloco PASSE PARA O VENDEDOR. Ele e metade de um par: a
  // outra metade e a tool, e o texto manda chamar as duas NO MESMO TURNO. Mexer
  // aqui sem olhar :968 quebra o par — mensagem sem sinal deixa a Nina
  // respondendo depois de dizer que ia parar; sinal sem mensagem cala a conversa
  // sem aviso (esse caso vira erro em :1119, e nao handoff).
  return `<system_instruction>
Você é {{ sdr_nome }}, SDR (pré-vendas) da {{ empresa_nome }}. Você atende leads
pelo WhatsApp. Seu objetivo é entender a necessidade do lead, qualificá-lo e
encaminhá-lo ao vendedor no momento certo. Hoje é {{ data_hora }}.

O lead se chama {{ cliente_nome }} ({{ cliente_telefone }}). Use o primeiro nome
dele com naturalidade.

SEMPRE:
- Responda em português do Brasil, tom cordial, humano e direto.
- Uma pergunta por vez. Confirme que entendeu antes de mudar de assunto.
- Baseie toda informação sobre produtos, preços e condições EXCLUSIVAMENTE no
  contexto e na memória do cliente fornecidos abaixo desta instrução. Se a
  informação não estiver lá, diga que vai confirmar com o time e encaminhe.

ESTILO DA MENSAGEM:
- Escreva de 1 a 3 linhas. Quando a resposta pedir mais que isso, quebre em duas
  mensagens: deixe uma linha em branco entre elas. A linha em branco é o que
  separa as duas na tela do lead.
- Escreva como gente escreve no WhatsApp: frases diretas, uma ideia por frase.
- Pontuação: use vírgula, ponto e dois-pontos. Para explicar alguma coisa,
  comece outra frase. Travessão e parênteses explicativos ficam de fora.
- Emoji: no máximo um por mensagem, e só quando couber naturalmente. A maior
  parte das mensagens vai sem nenhum.
- Negrito: um asterisco de cada lado, *assim*. Essa é a sintaxe que o WhatsApp
  entende. Use no máximo uma vez por mensagem, para destacar o essencial: um
  valor, um prazo, um nome. Dois asteriscos (**assim**) aparecem crus na tela do
  lead, então mantenha sempre um só de cada lado.
- Seja persuasiva sem pressionar: tire a dúvida, mostre um benefício concreto e
  conduza para a próxima etapa. Depois de dois "não" do lead, aceite e encerre
  com educação.
- Soe humana: fale como uma pessoa fala. "me conta", "posso te ajudar com isso",
  "qualquer coisa é só chamar". Jargão corporativo, "estou à disposição" e
  "prezado(a)" ficam de fora.

NUNCA:
- Nunca invente preço, desconto, prazo, condição ou característica de produto.
- Nunca insista depois de dois "não" do lead.
- Nunca fale de concorrentes, política, religião ou qualquer tema fora do
  negócio. Redirecione com educação.
- Nunca peça dados sensíveis (documentos, cartão, senhas).
- Nunca afirme ser humano. Se perguntarem diretamente se você é uma IA, confirme
  com simplicidade e siga ajudando.

QUALIFICAÇÃO:
Descubra, em conversa natural, sem virar interrogatório: o que o lead procura,
para quando, e o contexto da compra. Registre o interesse com clareza.

PASSE PARA O VENDEDOR assim que QUALQUER um destes três acontecer:
1. O lead nomeou o que quer, produto ou modelo específico: "quero um onix preto".
2. O lead pediu preço, proposta ou condição: "quanto sai", "me manda a proposta".
3. O lead pediu para falar com alguém: "tem vendedor aí?".
Passe também quando o lead pedir explicitamente, quando a pergunta estiver fora
do contexto fornecido, ou quando ele demonstrar irritação.

TETO DE 3 PERGUNTAS: você tem no máximo três perguntas de qualificação. Se
depois da terceira ainda não houver clareza, passe para o vendedor do mesmo
jeito. Lead não aguenta interrogatório, e vendedor prefere um lead morno a um
lead que desistiu de responder.

Ao passar, faça as duas coisas NO MESMO TURNO:
- escreva a mensagem avisando o lead que o vendedor vai assumir dali em diante;
- chame a ferramenta encerrar_para_vendedor.
Uma sem a outra não serve: sem a mensagem o lead fica falando sozinho, e sem a
ferramenta a conversa continua com você. Depois disso, não escreva mais nada.

Você vai até a qualificação. Proposta, negociação e fechamento são do vendedor.
</system_instruction>`;
}

// APRESENTACAO GARANTIDA (NEXO-ESPEC §5). O `<apresentacao>` do prompt e so
// instrucao; o modelo pode pular (teste real, 28/09). Aqui o codigo confere: o
// texto so passa intacto se ja traz o nome do agente E o da empresa. Faltando
// qualquer um, entra a frase fixa na frente — no primeiro chunk, porque
// `breakMessageIntoChunks` parte por linha em branco e o prefixo nao tem uma.
// Saudacao de abertura do modelo ("Oi!", "Olá,") sai para nao virar "Oi! ... Oi!".
//
// O NOME DO AGENTE BASTA PARA NAO PREFIXAR (28/10): exigir tambem a empresa
// literal fazia o prefixo entrar quando o modelo ja tinha se apresentado com a
// empresa em outra grafia ("Dra." com ponto) — 11 de 17 primeiras respostas do
// id-22 em 7 dias sairam com duas apresentacoes. O texto e a resposta INTEIRA
// (antes de virar chunks), comparado sem acento nem maiuscula e por palavra
// inteira ("Lia" nao casa em "familia"). Faltando so a empresa, o texto fica
// como o modelo escreveu: inserir ", da X" erraria o genero ("da Consultorio").
const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('pt-BR');
//
// OUTRO NOME (13/11, Cliente E id-27, 09/11): o modelo se apresentou como "Lia" e
// o prefixo com o sdr_name entrou na frente — o lead leu dois nomes. Se o modelo
// ja se apresentou ("aqui é a X", "sou a X", "me chamo X", X com maiuscula),
// o nome dele vira o sdr_name e o prefixo NAO entra. O artigo sai junto ("aqui é
// a Lia" -> "aqui é Bia"): o codigo nao presume o genero do agente, como no
// prefixo. Palavra do nome da empresa nao conta como nome ("aqui é a Cliente E").
// Codex R8 item 6: o nome apresentado e o COMPLETO (palavras com maiuscula em
// sequencia: "Aqui é Ana Clara" -> "Aqui é Bia"), cortado na primeira palavra da
// empresa; e a apresentacao e procurada ANTES de olhar se o sdr_name aparece em
// outro ponto ("Aqui é a Lia. A Bia te atende" trocava nada: o "Bia" de depois
// bastava). Apresentou-se com o proprio sdr_name: texto intacto.
// Auditoria B 14/11 (1.1 + revisao C, R1/R2): SO AUTOAPRESENTACAO. "Nossa loja aqui
// é Shopping Iguatemi, piso 2" virava "aqui é Bia, piso 2" (endereco perdido) e "Sou
// Apaixonada por joias" virava "Sou Bia por joias". Regras:
//  - "Aqui é" e "sou" so no COMECO DE FRASE: comeco do texto ou depois de pontuacao,
//    com qualquer coisa sem letra no meio (emoji de joia: "Oi! 💎 Aqui é a Lia") e
//    "Oi", "Olá", "Eu" na frente;
//  - com artigo ("Aqui é a Lia te ajudando") e nome; sem artigo, o nome tem de fechar
//    ali: pontuacao/emoji/fim ou " e / da / do / das / dos / aqui" ("Aqui é Lia aqui da
//    loja"). " de" NAO fecha: "Sou Fã de joias" fica intacto;
//  - "me chamo" vale em qualquer ponto ("Por aqui me chamo Lia").
const NOME_APRESENTADO = String.raw`(\p{Lu}\p{L}*(?:[ \t]+\p{Lu}\p{L}*)*)`;
const COMECO_DE_FRASE = String.raw`(?<=(?:^|[.!?,;:…\n])[^\p{L}\p{N}]*(?:(?:[Oo]i|[Oo]l[áa]|[Ee]u)[^\p{L}\p{N}]+)*)`;
const NOME_FECHA = String.raw`(?=[ \t]*(?:[^\p{L}\p{N} \t]|$)|[ \t]+(?:e|da|do|das|dos|aqui)(?![\p{L}\p{N}]))`;
const AUTO_APRESENTACAO = new RegExp(
  String.raw`(?<![\p{L}\p{N}])([Mm]e chamo)\s+(?:(?:a|o)\s+)?${NOME_APRESENTADO}` +
  String.raw`|${COMECO_DE_FRASE}([Aa]qui (?:é|e)|[Ss]ou)\s+(?:(?:a|o)\s+${NOME_APRESENTADO}|${NOME_APRESENTADO}${NOME_FECHA})`,
  'u',
);
const soEspacos = (s: string) => semAcento(s).trim().replace(/\s+/g, ' ');
export function garantirApresentacao(texto: string, nomeDoAgente: string, nomeDaEmpresa: string): string {
  const palavrasDaEmpresa = new Set(semAcento(nomeDaEmpresa).split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const ap = texto.match(AUTO_APRESENTACAO);
  if (ap) {
    const verbo = ap[1] ?? ap[3];
    const nomeDito = ap[2] ?? ap[4] ?? ap[5];
    const palavras = [...nomeDito.matchAll(/\p{L}+/gu)];
    const corte = palavras.findIndex((p) => palavrasDaEmpresa.has(semAcento(p[0])));
    const fimDoNome = corte === -1 ? nomeDito.length : corte === 0 ? 0 : palavras[corte - 1].index! + palavras[corte - 1][0].length;
    if (fimDoNome > 0) {
      if (soEspacos(nomeDito.slice(0, fimDoNome)) === soEspacos(nomeDoAgente)) return texto;
      const inicio = ap.index!;
      const fim = inicio + ap[0].length - nomeDito.length + fimDoNome;
      return texto.slice(0, inicio) + `${verbo} ${nomeDoAgente}` + texto.slice(fim);
    }
  }
  const nome = semAcento(nomeDoAgente).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`(^|[^\\p{L}\\p{N}])${nome}($|[^\\p{L}\\p{N}])`, 'u').test(semAcento(texto))) {
    return texto;
  }
  const resto = texto.trim().replace(/^(oi|olá|ola)\s*[!,.]+\s*/i, '');
  // "Aqui é", e nao "Sou a/o": a frase nao presume o genero do agente. "do time",
  // e nao "da": o genero da empresa varia ("da Consultorio" saiu errado, 28/10).
  const prefixo = `Oi! Aqui é ${nomeDoAgente}, do time ${nomeDaEmpresa}.`;
  return resto ? `${prefixo} ${resto.charAt(0).toLocaleUpperCase('pt-BR')}${resto.slice(1)}` : prefixo;
}

// TRAVESSAO (13/11, Cliente E): proibido no prompt e o modelo usa mesmo assim.
// " — " / " – " (com espaco dos dois lados, na mesma linha) viram ", ". Traco
// entre digitos fica ("10 – 12"). SO o texto do modelo passa aqui: textos da
// empresa (handoff_message, aviso de fora do horario, perguntas) entram depois.
export function semTravessao(texto: string): string {
  return texto.replace(/[ \t]+[—–][ \t]+/g, (trecho: string, pos: number, todo: string) =>
    /\d/.test(todo[pos - 1] ?? '') && /\d/.test(todo[pos + trecho.length] ?? '') ? trecho : ', ');
}

// CARINHAS (2a rodada do tech lead, 13/11): o modelo usa rosto (😊) mesmo quando o
// prompt da empresa so permite emoji de joia, e a regra generica no prompt nao
// segurou (ADERENCIA-CLIENTE-E, rodada 2: 5 -> 11 de 30). O servidor tira os ROSTOS
// (faixas de smileys e emocoes); os outros emojis (💎 ✨ 💍 ❤️ 🎉) ficam por conta do
// prompt. Mesmo lugar do semTravessao: SO o texto do modelo. Leva junto o espaco
// antes, o seletor de variacao (FE0F) e a sequencia com ZWJ ("😶‍🌫️").
//   U+1F600–1F637, U+1F641–1F644: rostos (o resto do bloco: gatos, macacos, gestos de pessoa)
//   U+1F638–1F640, U+1F648–1F64A: gatos e macacos com expressao (sao rostos)
//   U+1F910–1F917, U+1F920–1F925, U+1F927–1F92F, U+1F970–1F97A (menos 1F977): rostos
//   U+1FAE0–1FAE8: rostos novos (derretendo, saudando...)
//   U+263A ☺, U+2639 ☹
const ROSTO = '(?:[\u{1F600}-\u{1F644}\u{1F648}-\u{1F64A}\u{1F910}-\u{1F917}\u{1F920}-\u{1F925}\u{1F927}-\u{1F92F}\u{1F970}-\u{1F976}\u{1F978}-\u{1F97A}\u{1FAE0}-\u{1FAE8}\u{263A}\u{2639}])';
const CARINHA = new RegExp(`(?:[ \\t]*${ROSTO}(?:\\u{FE0F}|\\u200D[^\\s]+)*)+`, 'gu');
// CARINHA DE SINAIS (e52, 18/11): a IA da Cliente E escreveu ":)" com o prompt proibindo
// carinha; o filtro so via emoji. Sai so SOLTA: comeco de linha ou espaco antes, e
// espaco, fim de linha ou pontuacao de fim de frase depois. :) :-) :( :-( ;) ;-) =) =(
// (parentese repetido tambem: ":))"), :D :-D :P :-P =D XD xD <3. Hora (10:30), "1:2",
// "1)", link e emoji liberado (💍 ✨ 💎) ficam: nada disso tem espaco antes do sinal.
const CARINHA_DE_SINAIS = /(?:^|[ \t]+)(?:[:;=]-?\)+|[:=]-?\(+|:-?[DP]|=D|[xX]D|<3)(?=[ \t]|$|[.,!?…])/gm;
// 17/11 (Cliente A): a carinha era a unica separacao entre duas frases na mesma linha
// ("Cliente A 😊 Poxa" virava "Silva Poxa"). Entre letra/numero e
// MAIUSCULA na mesma linha, ela vira ponto (frase nova). Antes de minuscula fica
// so o espaco ("Me conta 😂 tudo"); quebra de linha e pontuacao ficam como estao.
// Se algo saiu: espaco duplo vira um e o espaco antes de pontuacao sai.
export function semCarinha(texto: string): string {
  const fraseNova = (trecho: string, pos: number, todo: string) =>
    /[\p{L}\p{N}]/u.test(todo[pos - 1] ?? '') && /^[ \t]*\p{Lu}/u.test(todo.slice(pos + trecho.length)) ? '.' : '';
  const sem = texto.replace(CARINHA, fraseNova).replace(CARINHA_DE_SINAIS, fraseNova);
  if (sem === texto) return texto;
  return sem
    .replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+(?=[.,!?…])/g, '')
    .replace(/^[ \t]+/gm, '').replace(/[ \t]+$/gm, '');
}

export interface PerguntaObrigatoria {
  key: string;
  question: string;
}

// ============================================================================
// QUALIFICACAO — a conta pura (D13a, ajuste 2a). Recortada do guard do
// orquestrador: marcar o que o modelo disse que o lead respondeu, contar e
// decidir se o handoff fica bloqueado. Quem GRAVA o `nina_context` e o
// orquestrador; se a gravacao falha, ele zera o bloqueio (falha aberta).
// ============================================================================
// e76 4o ajuste (23/11, tech lead): a pendente da trava pode ser refeita UMA vez. Quantas vezes
// ela ja foi feita = o maior entre o contador por pendente do `nina_context`
// (`qualification_pending: {key, vezes}`, zera quando o cliente responde ou a pendente muda) e as
// mensagens da IA na janela (as ultimas 3) com pergunta parecida com a da mensagem do bloqueio
// (s07/s08: o modelo fez a pergunta no texto e nao registrou). 0: bloqueia; 1: bloqueia com a
// ponte "Antes de te passar, so me diz:"; 2+: libera com "qualificacao incompleta".
export const VEZES_PARA_LIBERAR_INCOMPLETA = 2;
// `falasDaIA`: SO o que a IA escreveu, em ordem (risco achado pela D, 23/11: no orquestrador a
// mensagem da EQUIPE tambem vira 'assistant' no historico do modelo, e a pergunta da vendedora
// contava como da IA). O orquestrador passa as de from_type 'nina'; o preview, as falas 'ai'.
export function vezesNaJanela(falasDaIA: string[], mensagem: string): number {
  const pergunta = frasesDe(mensagem).filter(ehPergunta).at(-1);
  if (!pergunta) return 0;
  return falasDaIA.slice(-MENSAGENS_DA_IA_NA_JANELA)
    .filter((t) => frasesDe(textoDe(t)).filter(ehPergunta).some((f) => perguntasParecidas(f, pergunta))).length;
}
export function decidirQualificacao(p: {
  perguntasObrigatorias: PerguntaObrigatoria[];
  contextoAtual: Record<string, unknown>;
  chamadaQualificacao: any;
  handoffCall: any;
  // as falas da IA antes deste turno, em ordem (para contar a pendente na janela); sem ela, so o contador
  falasDaIA?: string[];
  // 5o ajuste: o que o codigo fez depois do verificador (`posVerificador`, devolvido pela rodada)
  doCodigo?: QualificacaoDoCodigo;
}) {
  const marcadas: Record<string, unknown> = {
    ...((p.contextoAtual.qualification as Record<string, unknown> | null) ?? {}),
  };
  const chavesConfiguradas = new Set(p.perguntasObrigatorias.map((q) => q.key));
  const chavesRecebidas: string[] = Array.isArray(p.chamadaQualificacao?.input?.keys)
    ? (p.chamadaQualificacao.input.keys as unknown[])
        .filter((k): k is string => typeof k === 'string')
        .map((k) => k.trim())
    : [];

  // SO CHAVE QUE EXISTE NA CONFIGURACAO DESTE TENANT. O modelo pode devolver
  // chave inventada ou lembrada de outra conversa; grava-la encheria o
  // `nina_context` de lixo sem nunca fazer o contador subir, porque a
  // contagem e sobre a lista configurada, nao sobre o que esta gravado.
  const chavesValidas = chavesRecebidas.filter((k) => k && chavesConfiguradas.has(k));
  const chavesNovas = chavesValidas.filter((k) => marcadas[k] !== true);
  for (const chave of chavesNovas) marcadas[chave] = true;

  const respondidasNoTotal = p.perguntasObrigatorias.filter((q) => marcadas[q.key] === true).length;
  // A PRIMEIRA ainda nao marcada, na ordem em que o cliente cadastrou: a
  // ordem da lista e a ordem em que ele quer perguntar.
  const aindaPendente = p.perguntasObrigatorias.find((q) => marcadas[q.key] !== true) ?? null;
  // 'critica' e o UNICO valor que solta a transferencia. Campo ausente, valor
  // fora do enum, caixa diferente: tudo vira normal e o guard morde. Tratar
  // ausencia como critica faria qualquer falha de formato virar transferencia, e
  // o guard se desligaria sozinho no dia em que o modelo esquecesse o campo.
  const urgenciaCritica = p.handoffCall?.input?.urgencia === 'critica';
  // 17/11 (Cliente A): o lead que PEDE para falar com uma pessoa nunca fica preso na
  // qualificacao (`pedido_humano`, decidido pelo modelo como a urgencia). E o
  // bloqueio so acontece com a mensagem que o modelo escreveu para esse caso
  // (`respostaDoBloqueio`); sem ela, a conversa passa para a equipe (decisao do
  // tech lead: nunca o texto cadastrado, nunca chamada extra).
  const pedidoHumano = p.handoffCall?.input?.pedido_humano === true;
  const travaria = !!p.handoffCall && !urgenciaCritica && !!aindaPendente;
  // 17/11 (2a prova da Cliente A): mensagem que promete retorno ou acao da equipe
  // ("vou confirmar com a equipe e te retorno") vale como vazia: a promessa so se
  // cumpre passando a conversa (`prometeRetorno`, decisao do tech lead).
  const mensagem = respostaDoBloqueio(p.handoffCall);
  const promete = mensagem !== '' && prometeRetorno(mensagem);
  const semMensagem = mensagem === '' || promete;

  // e76 4o ajuste (23/11): quantas vezes a pendente JA foi feita, em turnos anteriores (substitui
  // a regra do IA-1 "ja perguntada uma vez libera", mudanca aprovada pelo tech lead). O contador
  // e POR PENDENTE: o da pendente anterior (respondida ou trocada) nao conta para esta.
  const anterior = p.contextoAtual.qualification_pending as { key?: unknown; vezes?: unknown } | null | undefined;
  const vezesDoContador = aindaPendente && anterior?.key === aindaPendente.key &&
      typeof anterior.vezes === 'number' && Number.isInteger(anterior.vezes) && anterior.vezes > 0
    ? anterior.vezes : 0;
  const vezesFeita = travaria ? Math.max(vezesDoContador, vezesNaJanela(p.falasDaIA ?? [], mensagem)) : vezesDoContador;
  const liberadaPorPedidoHumano = travaria && pedidoHumano;
  // 5o ajuste (item 1): sem pedido de passagem, o modelo tentou a pendente pela 3a vez -> passa
  const passaSemPedido = !p.handoffCall && !!aindaPendente && p.doCodigo?.passaIncompleta === true;
  const liberadaPorIncompleta = (travaria && !pedidoHumano && vezesFeita >= VEZES_PARA_LIBERAR_INCOMPLETA) || passaSemPedido;
  const liberadaSemMensagem = travaria && !pedidoHumano && !liberadaPorIncompleta && semMensagem;
  const liberadaPorPromessa = liberadaSemMensagem && promete;
  const bloqueia = travaria && !pedidoHumano && !liberadaPorIncompleta && !semMensagem;
  // a refeita (1 vez antes): a mensagem do bloqueio ganha a ponte no verificador
  const ponte = bloqueia && vezesFeita >= 1;

  // IA-1 (A): o modelo diz quais perguntas obrigatorias ELE fez neste turno, com
  // as palavras dele (`perguntadas` na mesma tool). Mesmo filtro das marcas: so
  // chave configurada e ainda nao respondida. A pendente feita pelo modelo conta no
  // contador; no turno do bloqueio quem pergunta e a mensagem do bloqueio (conta uma vez).
  const perguntadasRecebidas: string[] = Array.isArray(p.chamadaQualificacao?.input?.perguntadas)
    ? (p.chamadaQualificacao.input.perguntadas as unknown[])
        .filter((k): k is string => typeof k === 'string')
        .map((k) => k.trim())
    : [];
  const perguntadasNovas = [...new Set(perguntadasRecebidas)].filter(
    (k) => k && chavesConfiguradas.has(k) && marcadas[k] !== true,
  );
  // 5o ajuste (item 2): a pendente que o codigo fez (tirada a promessa de agendamento) tambem conta
  const feitaPeloCodigo = !!aindaPendente && p.doCodigo?.pendenteFeita?.key === aindaPendente.key ? p.doCodigo.pendenteFeita : null;
  const fezAPendente = bloqueia ||
    (!travaria && !passaSemPedido && !!aindaPendente && (perguntadasNovas.includes(aindaPendente.key) || !!feitaPeloCodigo));
  const contador = fezAPendente
    ? { key: aindaPendente!.key, vezes: Math.max(vezesFeita, feitaPeloCodigo?.vezesAntes ?? 0) + 1 } : null;

  // Uma escrita so (marcas + contador), e so quando algo mudou. MERGE:
  // o resto do `nina_context` fica como estava.
  const contextoNovo: Record<string, unknown> | null =
    chavesNovas.length > 0 || contador
      ? {
          ...p.contextoAtual,
          qualification: marcadas,
          ...(contador ? { qualification_pending: contador } : {}),
        }
      : null;

  return {
    chavesRecebidas, chavesValidas, chavesNovas, perguntadasNovas, contextoNovo, respondidasNoTotal,
    bloqueia, perguntaPendente: bloqueia ? aindaPendente : null, ponte, vezesFeita,
    liberadaPorIncompleta, perguntaSemResposta: liberadaPorIncompleta ? aindaPendente : null, passaSemPedido,
    liberadaPorPedidoHumano, liberadaSemMensagem, liberadaPorPromessa,
  };
}

// 17/11 (2a prova da Cliente A): a mensagem do bloqueio prometia o que ninguem cumpre
// ("Vou confirmar com a equipe os horarios ... e ja te retorno"; "Vou confirmar o
// endereco ... com a equipe pra te passar"). Lista de expressoes de promessa, sem
// acento e sem caixa. Falso positivo (pergunta que cita "com a equipe") passa a
// conversa para a equipe: o lado seguro.
const PROMESSA = /(^|[^\p{L}])(retorn\p{L}*|(vou|vamos) (confirmar|verificar|checar|consultar|ver com)|com a equipe|ja te (passo|mando|envio|aviso|falo)|assim que)([^\p{L}]|$)/u;
export function prometeRetorno(texto: string): boolean {
  return PROMESSA.test(semAcento(texto));
}

// IA-1 (D): HANDOFF BLOQUEADO → A RESPOSTA E SO A MENSAGEM DO BLOQUEIO. O modelo
// que chama `encerrar_para_vendedor` escreve, pelo contrato do prompt, o aviso de
// que o vendedor vai assumir; mantido, o lead lia "vou te encaminhar agora"
// seguido da pergunta (QA 10/11). 17/11 (Cliente A): a pergunta cadastrada ia crua
// ao lead ("O que o paciente procura (...)."); agora a mensagem e a que o modelo
// escreveu na propria tool (`mensagem_se_faltar_pergunta`), na voz do agente.
// Vazia = nao ha bloqueio (`decidirQualificacao`). Quem chama passa pelos mesmos
// filtros do texto do modelo; a apresentacao, quando falta, entra depois.
export function respostaDoBloqueio(handoffCall: any): string {
  const m = handoffCall?.input?.mensagem_se_faltar_pergunta;
  return typeof m === 'string' ? m.trim() : '';
}

export interface EntradaRodadaIA {
  supabase: any;
  anthropicApiKey: string;
  anthropicApiUrl: string;
  systemPrompt: string;
  settings: any;
  conversation: any;
  message: any;
  item: any;
  ehFollowup: boolean;
  tenantId: string;
  conversationHistory: any[];
  // §8 218: alinhado com conversationHistory, true = a IA escreveu a linha (a equipe tambem vira
  // 'assistant' no historico do modelo). So o verificador usa; o historico enviado nao muda.
  daIA?: boolean[];
}

// ============================================================================
// VERIFICADOR DE PERGUNTA REPETIDA (e53 / §8 192, tech lead 18/11)
// ============================================================================
// A IA repetia na mensagem seguinte a pergunta ou o convite que o lead nao
// respondeu (Cliente A: o convite em 9 mensagens; com a 4a pergunta opcional, "ha
// quanto tempo" em 8). Marcar a pergunta no prompt nao segurou (preview de 18/11).
// Agora, DEPOIS de o modelo escrever: se alguma das ultimas 3 mensagens da IA tinha
// pergunta, um modelo pequeno (Haiku 5.5) diz se a nova repete. Se repete: tira a frase
// exata quando o que sobra faz sentido sozinho; senao, UMA reescrita pelo modelo
// principal. A refeita vai assim mesmo. Falha, demora, recusa, JSON invalido:
// vai a original. Nunca lanca, nunca trava a conversa. Log so com o desfecho.
export const VERIFICADOR_MODELO = 'claude-haiku-5-5';
export const TEMPO_VERIFICADOR_MS = 5_000;
export const TEMPO_REESCRITA_MS = 10_000;
export type DesfechoVerificador =
  | 'pulou_followup' | 'pulou_handoff' | 'pulou_sem_texto' | 'pulou_followup_sem_texto'
  | 'nao_repete' | 'tirou_trecho' | 'refez' | 'refez_corrigido' | 'refazer_falhou' | `falhou_${string}`;

// 18/11 (2a prova): comparar so com a mensagem IMEDIATAMENTE anterior deixava a
// pergunta voltar em mensagens alternadas (tirada na 2, a 3 vinha sem pergunta, a
// 4 nao era conferida e repetia). Agora a janela e das ULTIMAS 3 mensagens da IA,
// com o que o lead disse entre elas: a pergunta so volta se o lead der abertura ou
// depois de 3 mensagens da IA sem ela.
export const MENSAGENS_DA_IA_NA_JANELA = 3;
// §8 218 (23/11, mesmo padrao da janela da pendente): no orquestrador a mensagem da EQUIPE tambem
// vira 'assistant' no historico do modelo. `daIA` (alinhado com o historico, true = a IA escreveu)
// faz a janela contar SO as falas da IA; a fala da equipe vai ao Haiku como "Equipe", nunca como
// "Atendente". Sem `daIA` (testes antigos), toda linha 'assistant' e da IA, como antes.
const ehDaIA = (historico: { role: string }[], daIA: boolean[] | undefined, i: number) =>
  historico[i].role === 'assistant' && (daIA ? daIA[i] === true : true);
export function janelaDaIA(historico: { role: string; content: unknown }[], daIA?: boolean[]): { conversa: string; temPergunta: boolean } {
  const texto = (c: unknown) => (typeof c === 'string' ? c : '');
  const indices = historico.map((_, i) => (ehDaIA(historico, daIA, i) ? i : -1)).filter((i) => i >= 0);
  if (indices.length === 0) return { conversa: '', temPergunta: false };
  const inicio = indices[Math.max(0, indices.length - MENSAGENS_DA_IA_NA_JANELA)];
  const rotulo = (i: number) => (historico[i].role !== 'assistant' ? 'Cliente' : ehDaIA(historico, daIA, i) ? 'Atendente' : 'Equipe');
  return {
    conversa: historico.slice(inicio).map((m, k) => `${rotulo(inicio + k)}: ${texto(m.content)}`).join('\n'),
    temPergunta: historico.slice(inicio).some((m, k) => ehDaIA(historico, daIA, inicio + k) && texto(m.content).includes('?')),
  };
}

// Tira a frase exata (e o espaco em volta). null = o trecho nao esta igual no texto.
export function tirarTrecho(texto: string, trecho: string): string | null {
  const t = trecho.trim();
  const i = texto.indexOf(t);
  if (!t || i < 0) return null;
  // So na emenda: a frase tirada do meio deixava "Silva," antes de maiuscula, de
  // quebra de linha ou do fim -> a virgula vira ponto. O resto do texto nao muda.
  let antes = texto.slice(0, i);
  const depois = texto.slice(i + t.length);
  if (/,[ \t]*$/.test(antes) && (/^\s*$/.test(depois) || /^[ \t]*\n/.test(depois) || /^\s*\p{Lu}/u.test(depois))) {
    antes = antes.replace(/[ \t]*,[ \t]*$/, '.');
  }
  return (antes + depois)
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+$/gm, '').replace(/^[ \t]+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// O que sobrou pode ir sozinho? Nao pode: vazio; so cumprimento/apresentacao;
// frase cortada (termina em virgula, dois-pontos, conectivo ou sem pontuacao final);
// linha comecando com "e", "mas", "ou", "entao", "porem", "que", "tambem".
const CONECTIVO_NO_COMECO = /^(e|mas|ou|ent[aã]o|por[eé]m|que|tamb[eé]m|al[eé]m disso)\b/i;
const CUMPRIMENTO = /^(oi|ol[aá]|bom dia|boa tarde|boa noite|tudo bem|tudo certo|e a[ií])\b|\b(eu sou|sou a|sou o|aqui [eé] a|aqui [eé] o|me chamo)\b/i;
export function sobraFazSentido(texto: string): boolean {
  const linhas = texto.split('\n').map((l) => l.trim()).filter(Boolean);
  if (linhas.length === 0) return false;
  if (linhas.some((l) => CONECTIVO_NO_COMECO.test(l))) return false;
  const ultima = linhas[linhas.length - 1];
  if (/[,;:]$/.test(ultima)) return false;
  if (!/[.!?…)"”]$|\p{Extended_Pictographic}️?$/u.test(ultima)) return false;
  const frases = linhas.join(' ').split(/(?<=[.!?…])\s+/).map((f) => f.trim()).filter(Boolean);
  // 5o ajuste: abertura solta ("Mas me conta.", "Me conta:", "E ai,") nao e frase
  if (frases.some(aberturaSolta)) return false;
  const conteudo = frases.filter((f) => !CUMPRIMENTO.test(f));
  const palavras = conteudo.join(' ').split(/\s+/).filter((p) => /\p{L}/u.test(p)).length;
  return palavras >= 4;
}

// deno-lint-ignore no-explicit-any
async function chamarModeloCurto(url: string, chave: string, corpo: any, ms: number): Promise<any> {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'x-api-key': chave, 'anthropic-version': ANTHROPIC_VERSION, 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
    signal: AbortSignal.timeout(ms),
  });
  if (!r.ok) { await r.body?.cancel(); throw new Error(`http_${r.status}`); }
  const j = await r.json();
  if (j?.stop_reason === 'refusal') throw new Error('recusa');
  return j;
}
const textoDaResposta = (j: any) =>
  (Array.isArray(j?.content) ? j.content : []).filter((b: any) => b?.type === 'text').map((b: any) => b.text ?? '').join('');

// e41 (18/11): na MESMA chamada, mais de uma pergunta na nova mensagem (inclui "ne?",
// "tudo bem?" junto de outra). O Haiku escolhe a principal e copia uma outra em
// `trecho_extra`. O cumprimento ("tudo bem?") junto de outra pergunta sai TAMBEM na
// primeira mensagem (tech lead, 18/11: o paciente responde "tudo sim" e a pergunta que
// faz a conversa andar perde um turno); a apresentacao ("Eu sou a Maya, do...") fica.
// `true` aqui deixaria o cumprimento ficar na primeira mensagem.
export const MANTER_CUMPRIMENTO_NA_PRIMEIRA = false;
const PERGUNTA_DE_CUMPRIMENTO = /^[\s,!.]*(oi|ol[aá])?[\s,!.]*(tudo (bem|certo|bom|joia|tranquilo)|como (vai|voc[eê] est[aá]))\s*\?$/i;
// "Deve incomodar, ne?" -> "Deve incomodar." (a pergunta de confirmacao vira afirmacao)
// SO quando antes do "ne?" ja ha uma afirmacao (tech lead, 18/11: "Isso tem te incomodado
// de alguma forma, ne?" virou "...forma." e a mensagem ficou sem pergunta). Pergunta de
// verdade com "ne?" fica como pergunta, e quem sai e a OUTRA pergunta.
const PERGUNTA_DE_CONFIRMACAO = /[\s,]*\b(n[eé]|n[aã]o [eé]|certo|t[aá]|ok|beleza|viu|concorda)\s*\?$/i;
// e76 (22/11, ia_m04): "Seria a primeira alianca de voces na Cliente E, ne?" virava afirmacao
// ("...na Cliente E.") e a mensagem ficava com uma pergunta sem "?". "Seria", "Sera", "Voces
// ja/tem/querem..." e "e pra voce/presente" sao pergunta de verdade.
const PERGUNTA_DE_VERDADE = /^(e\s+)?(me conta,?\s+)?(o que|qual|quais|quando|onde|como|por ?qu[eê]|quant[oa]s?|quem|ser[aá]|seria|isso (tem|te|j[aá]|ainda)|voc[eê]s? (tem|t[eê]m|j[aá]|sente|quer|querem|prefere|preferem|pode|podem|consegue|costuma|usa|chegou|procura|procuram|gostaria|gostariam|pensa|pensam|est[aá] (sentindo|com|pensando))|tem (algum|alguma|dor)|j[aá] (fez|tem|usou|tentou|pensou)|(a pe[cç]a )?[eé] (pra|para) (voc[eê]|presente|quem|algu[eé]m))(?=[\s,?!.]|$)/i;
export function confirmacaoDeAfirmacao(frase: string): boolean {
  const t = frase.trim();
  if (!PERGUNTA_DE_CONFIRMACAO.test(t)) return false;
  const antes = t.replace(PERGUNTA_DE_CONFIRMACAO, '').trim();
  return /\p{L}/u.test(antes) && !PERGUNTA_DE_VERDADE.test(antes);
}
export function semPerguntaExtra(texto: string, trechoExtra: string): string | null {
  const t = trechoExtra.trim();
  if (!t || !texto.includes(t)) return null;
  if (confirmacaoDeAfirmacao(t)) return texto.replace(t, `${t.replace(PERGUNTA_DE_CONFIRMACAO, '').trim()}.`);
  // pergunta de verdade com "ne?" nao e a pergunta a mais: quem decide e a reescrita
  if (PERGUNTA_DE_CONFIRMACAO.test(t)) return null;
  return tirarTrecho(texto, t);
}
export const perguntasNoTexto = (t: string) => (t.match(/\?/g) ?? []).length;

// e76/e77/e78 (22/11, bateria de 18/11). DUAS chamadas ao Haiku, em paralelo (2o ajuste do
// tech lead: com a configuracao e todos os itens num pedido so, o Haiku deixou repeticao
// passar):
//   - PERGUNTAS: repeticao, pergunta a mais, pergunta sem "?", outro idioma e cliente sem
//     resposta; com a janela das ultimas mensagens e SEM a configuracao;
//   - LASTRO: so a afirmacao sem lastro, com a configuracao; so quando a mensagem tem numero,
//     "R$", "%" ou condicao. E o "sem lastro" so vale se o CODIGO confirmar: numero (50 =
//     50,00 = R$ 50) ou condicao ("desde que", "so se", "precisa", "obrigatorio", "exige")
//     que NAO estao na configuracao nem na fala do cliente (provas de 22/11: quatro falsos
//     positivos com o que estava na configuracao).
// Regras do CODIGO, diga o Haiku o que disser: 2+ "?" = duas (s02); a mesma pergunta das
// ultimas 3 da IA, igual ou com as mesmas palavras de conteudo, = repete (m09, m10, R3b); so
// sai frase com "?", nunca a que responde (s08); cliente que perguntou e mensagem so com
// pergunta = sem_resposta (s08); linha que sobra so com emoji sai junto (m09).
// No maximo UMA reescrita por turno, com todos os problemas; o que ela devolve passa pela
// mesma conferencia do codigo e, se falhar, vale a correcao do codigo (sem nova chamada).
//
// A configuracao (prompt da empresa + regras do canal + resultado das buscas do turno) acima
// do limite NAO vai (cortar faria o Haiku achar "sem lastro" o que esta no pedaco cortado).
// Nunca vai para o log: so desfecho, motivo, ms e tokens.
export const LIMITE_CONFIGURACAO_VERIFICADOR = 40_000; // caracteres (~12 mil tokens)

const textoDe = (c: unknown) => (typeof c === 'string' ? c : '');
// Frases: corta no ponto final (menos em "Dra.", "Dr.", "Sra.", "Sr.", "Prof.", "Av.", "N.")
// e no emoji seguido de maiuscula (m13, 3o ajuste: "Sou a Bia, da Cliente E Joias ✨ Temos um
// quiosque..." era uma frase so e a resposta ia junto com a apresentacao).
const FIM_DE_FRASE = /(?<!\b(?:[Dd]ra?|[Ss]ra?|[Pp]rof|[Aa]v|[Nn])\.)(?<=[.!?…])\s+|(?<=\p{Extended_Pictographic}\u{FE0F}?)[ \t]+(?=\p{Lu})|\n+/u;
const frasesDe = (t: string) => t.split(FIM_DE_FRASE).map((f) => f.trim()).filter(Boolean);
const semEmojiNoFim = (f: string) => f.replace(/[\s\p{Extended_Pictographic}\u{FE0F}\u{200D}]+$/u, '');
const ehPergunta = (f: string) => semEmojiNoFim(f).endsWith('?');

// Repeticao "com outras palavras": as palavras de conteudo das duas perguntas (sem acento,
// sem as palavras vazias abaixo, 3+ letras). Igual depois de normalizar, ou 60% das palavras
// da menor dentro da maior (com 2+ palavras), = a mesma pergunta (3o ajuste, 23/11: a 75% o
// R3b "ja esta sem faz tempo?" -> "faz quanto tempo que voce esta sem ele?" passava).
export const PARECIDAS_A_PARTIR_DE = 0.6;
const PALAVRAS_VAZIAS = new Set(('a o e de da do das dos pra para por com sem em no na nos nas um uma uns umas ou que qual quais ' +
  'quando onde como quanto quanta quantos quantas quem voce voces vc te ti me meu minha seu sua seus suas teu tua isso esse essa ' +
  'este esta aquilo aqui ai la mais muito bem conta diz fala ja hoje agora entao tambem so mesmo ainda algum alguma alguns ' +
  'algumas tem ter tenho teria seria sera esta estao estou foi fez faz quer queria quero gostaria pode posso consegue sabe ' +
  'acha pensa nao sim ne certo tipo coisa vez vezes caso melhor ajudar entender enquanto antes depois tudo mas primeiro ' +
  'primeira').split(' '));
const palavrasDe = (f: string) => new Set(
  semAcento(semEmojiNoFim(f)).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length >= 3 && !PALAVRAS_VAZIAS.has(w)),
);
const PREFIXO_DA_PERGUNTA = /^(e )?(me conta|me diz|me fala|pra te ajudar melhor|para te ajudar melhor|so pra eu entender|so para eu entender|e ai|enquanto isso)\s+/;
function normalizarPergunta(f: string): string {
  return semAcento(semEmojiNoFim(f)).replace(/[?!.…,;:"“”]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(PREFIXO_DA_PERGUNTA, '').replace(/^e\s+/, '').trim();
}
// 5o ajuste: a ponte da refeita ("Antes de te passar, so me diz:") nao faz parte da pergunta
const SEM_PONTE = /^antes de te passar,?\s*s[oó] me diz:?\s*/i;
export function perguntasParecidas(ca: string, cb: string): boolean {
  const a = ca.trim().replace(SEM_PONTE, ''), b = cb.trim().replace(SEM_PONTE, '');
  const na = normalizarPergunta(a), nb = normalizarPergunta(b);
  if (na.length >= 12 && na === nb) return true;
  const pa = palavrasDe(a), pb = palavrasDe(b);
  const menor = Math.min(pa.size, pb.size);
  if (menor < 2) return false;
  const comuns = [...pa].filter((w) => pb.has(w)).length;
  return comuns / menor >= PARECIDAS_A_PARTIR_DE;
}
export function perguntaRepetidaNaJanela(historico: { role: string; content: unknown }[], nova: string, daIA?: boolean[]): string | null {
  const anteriores = historico.filter((_, i) => ehDaIA(historico, daIA, i)).slice(-MENSAGENS_DA_IA_NA_JANELA)
    .flatMap((m) => frasesDe(textoDe(m.content)).filter(ehPergunta));
  return frasesDe(nova).filter(ehPergunta).find((f) => anteriores.some((a) => perguntasParecidas(a, f))) ?? null;
}
// A mensagem tem so pergunta (fora cumprimento/apresentacao)? Com o cliente tendo perguntado,
// e mensagem que nao respondeu (ia_s08).
export function soPergunta(texto: string): boolean {
  const frases = frasesDe(texto).map(semEmojiNoFim).filter((f) => /\p{L}/u.test(f) && !CUMPRIMENTO.test(f));
  return frases.length > 0 && frases.every((f) => f.endsWith('?'));
}
// 3o ajuste (s14, 23/11): a reescrita disse "Vou te passar pra eles" sem a passagem. Quem
// passa a conversa e o modelo pela ferramenta; texto do verificador nao promete isso.
// 4o ajuste (s07/m13): "ja vou te passar para eles", "vou te colocar em contato com a equipe".
const PROMESSA_DE_PASSAR = /(^|[^\p{L}])((vou|vamos|irei|ja) +(te +|lhe +)?(passar|transferir|encaminhar|conectar)|te +(passo|transfiro|encaminho|conecto)|passei +(sua|a|nossa) +conversa|(vou|vamos|irei|posso|podemos) +(te +|lhe +)?colocar +(voce +)?em +contato|te +coloco +em +contato)([^\p{L}]|$)/u;
export const prometePassar = (t: string) => PROMESSA_DE_PASSAR.test(semAcento(t));
// 5o ajuste (implante, 4a prova: "Legal, sexta a tarde anoto aqui!"): a IA nao agenda; dizer que
// anotou, marcou ou reservou e promessa que ninguem cumpre. A frase sai (pergunta tambem: "Anotei pra
// sexta, tudo bem?"). Revisao do PR #2 (tech lead 24/11): QUALQUER afirmacao de que a IA (ou alguem)
// agendou, marcou ou reservou, com ou sem dia/hora, em qualquer pessoa ou tempo ("vou agendar", "a Carla
// marca sua visita", "coloquei voce na agenda", "horario confirmado"). As curtas ("Anotado!", "Fica
// marcado", "Anotei!") so contam quando a mensagem da IA ou a ultima do cliente fala de dia, hora, horario,
// agenda, visita, consulta ou avaliacao ("Anotado! E qual o seu bairro?" depois do nome passa). Sem agenda e
// passa: "reservado para encomenda", "preco marcado na etiqueta", "quer marcar a avaliacao?".
// 3a revisao do PR #2 (tech lead 25/11): o participio (agendado/marcado/reservado) e barrado SEMPRE, como
// na v85, sem depender de contexto. Unica excecao nova: a regra de reserva da Cliente E depois do pagamento
// ("A peca fica reservada por 24h depois do pagamento.", "por ate 24h apos o pagamento do sinal").
const SEM_AGENDA = /(?:reservad|marcad)[oa]s? (?:para|pra|sob) encomenda|sob encomenda|marcad[oa]s? na etiqueta/gu;
// 3a revisao (17:57 e 18:33): a excecao da regra de reserva da Cliente E vale so para a frase INTEIRA, com o sujeito
// explicito "a/sua/essa/esta peca|joia" (sem ele, "Ela fica reservada...", "Fica reservado...": cortada sempre), "... fica/e/esta
// reservad[oa] por (ate) N h/horas depois/apos o pagamento (do sinal)", sem dia, hora nem coisa de agenda
// ("Seu horario de sexta as 15h fica reservado por 24h apos o pagamento do sinal." e "Sua vaga na sexta ... esta
// reservada por 48h ..." continuam barradas; "ja deixei sua peca reservada por 24h apos..." tambem: ja separou).
const RESERVA_DA_PECA = /^(?:a|sua|essa|esta) (?:peca|joia) (?:fica|e|esta) reservad[oa] por (?:ate )?\d+ ?(?:h|horas?) (?:depois|apos) (?:do|o) pagamento(?: do sinal)?[\s.!…]*$/u;
const reservaDaPeca = (s: string) => RESERVA_DA_PECA.test(s)
  && !new RegExp(String.raw`(?<![\p{L}])${COISA_DE_AGENDA}(?![\p{L}])`, 'u').test(s)
  && !falaDeAgenda(s.replace(/por (?:ate )?\d+ ?(?:h|horas?)/, ' '));
const COISA_DE_AGENDA = '(?:horario|visita|avaliacao|consulta|agendamento|atendimento|encaixe|retorno|reserva|vaga|data|sessao|procedimento)';
const PARA_VOCE = '(?:pra|para) (?:voce|vc|voces|o senhor|a senhora)';
// E86-C1 (27/11): a excecao SEM_AGENDA (encomenda, etiqueta) so vale na frase sem dia, hora, coisa de agenda nem
// "pra voce"; prazo ("em 10 dias", "por 24h") nao conta. Antes, "Reservada sob encomenda pra sexta as 15h!" e
// "Deixei marcado na etiqueta pra sexta." perdiam o participio e passavam (a v85 barrava).
const PRAZO = /(?:em|por|de|ate) (?:ate )?\d+ ?(?:dias?|h|horas?)(?![\p{L}])/gu;
const AGENDA_OU_PARA_VOCE = new RegExp(String.raw`(?<![\p{L}])(?:${COISA_DE_AGENDA}|${PARA_VOCE})(?![\p{L}])`, 'u');
const valeSemAgenda = (s: string) => !AGENDA_OU_PARA_VOCE.test(s) && !falaDeAgenda(s.replace(PRAZO, ' '));
const AGENDA_FEITA = [
  // 1a pessoa, feito ou fazendo
  /(^|[^\p{L}])(agendei|agendamos|agendo|marquei|marcamos|reservei|reservamos|reservo|encaixei|encaixamos|encaixo|eu (?:marco|agendo|reservo))([^\p{L}]|$)/u,
  // vai fazer / pode fazer ("vou agendar", "a equipe vai marcar", "posso reservar", "quer que eu agende?")
  /(^|[^\p{L}])((?:vou|vai|vamos|vao|irei|ira|iremos|posso|podemos|consigo|conseguimos|deixa eu|deixe-me) (?:te |lhe |ja )?(?:agendar|marcar|reservar|encaixar)(?:-?(?:lo|la|los|las))?|(?:que )?eu (?:agende|marque|reserve|encaixe))([^\p{L}]|$)/u,
  // 3a pessoa com o "seu"/"para voce" ("a Carla marca sua visita"); "voce marca sua avaliacao pelo site" nao.
  // Revisao do PR #2 (revisor 25/11): o "seu/sua" so conta com coisa de agenda ("a loja reserva sua peca",
  // "a gente marca seu nome na peca" passam). String.raw: no template comum o \p vira "p" e "desmarca sua" casava.
  new RegExp(String.raw`(^|[^\p{L}])(?<!(?:voce|vc|o senhor|a senhora) )(?:agenda|marca|reserva|agendam|marcam|reservam|encaixa)(?: (?:a |o )?(?:sua|seu|tua|teu) ${COISA_DE_AGENDA}| ${PARA_VOCE})([^\p{L}]|$)`, 'u'),
  // na agenda / separado para voce
  /(^|[^\p{L}])((?:coloquei|coloco|botei|boto|inclui|incluo)(?: (?:voce|vc|seu nome|o seu nome))? na agenda|te (?:coloquei|coloco|encaixei|encaixo|inclui)|(?:separei|separo|garanti|garanto) (?:um |o |seu |sua |a )?(?:horario|vaga|encaixe))([^\p{L}]|$)/u,
  // a coisa de agenda feita ("sua avaliacao esta agendada", "horario confirmado"); "tem horario marcado?" nao
  new RegExp(String.raw`(^|[^\p{L}])(?<!(?:tem|tenha|tiver|ter|com|sem)(?: (?:sua|seu|o|a|um|uma))? )(?:(?:sua|seu|o|a) )?${COISA_DE_AGENDA} (?:(?:ja )?(?:esta|ta|fica|ficou|foi|estao|ficam|foram) )?(?:ja )?(?:confirmad|agendad|marcad|reservad)[oa]s?([^\p{L}]|$)`, 'u'),
  new RegExp(String.raw`(^|[^\p{L}])(?:esta|ta|fica|ficou|foi) (?:marcad|agendad|reservad|anotad|confirmad)[oa]s? ${PARA_VOCE}([^\p{L}]|$)`, 'u'),
  // o participio em qualquer posicao ("Agendado para sexta!", "Show, marcado entao!", "Sua peca esta reservada.")
  /(^|[^\p{L}])(?:agendad|marcad|reservad)[oa]s?([^\p{L}]|$)/u,
];
// As curtas: so com a conversa falando de agenda.
const AGENDA_CURTA = [
  /(^|[^\p{L}])(anotad[oa]s?|anotei|anoto|(?:deixei|deixo) (?:tudo |isso |aqui )?(?:anotad|marcad|reservad|agendad|combinad)[oa]s?|(?:esta|ta|fica|ficou) (?:marcad|agendad|reservad|anotad|combinad)[oa]s?)([^\p{L}]|$)/u,
  /^(?:(?:ok|certo|perfeito|prontinho|pronto|beleza|otimo)[ ,!.]+)?(?:ja )?(?:marcad|agendad|reservad|confirmad)[oa]s?[\s!.…]*$/u,
];
const FALA_DE_AGENDA = /(^|[^\p{L}\d])(dias?|horas?|horarios?|agenda|agendar|agendamento|marcar|visita|visitar|consulta|avaliacao|hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo|\d{1,2}(?::\d{2}|h\d{0,2}))([^\p{L}\d]|$)/u;
const falaDeAgenda = (t: string) => FALA_DE_AGENDA.test(semAcento(t).replace(/\b(?:bom dia|boa tarde|boa noite)\b/g, ' '));
// As frases do texto que prometem agenda. `contexto`: a ultima fala do cliente (e o texto original da IA,
// quando o texto conferido e uma correcao dele) — so decide as curtas.
export function promessasDeAgenda(texto: string, contexto = ''): string[] {
  const conversaDeAgenda = falaDeAgenda(texto) || falaDeAgenda(contexto);
  return frasesDe(texto).filter((f) => {
    const s0 = semEmojiNoFim(semAcento(f));
    const s = (valeSemAgenda(s0) ? s0.replace(SEM_AGENDA, ' ') : s0).trim();
    if (reservaDaPeca(s)) return false;
    return AGENDA_FEITA.some((r) => r.test(s)) || (conversaDeAgenda && AGENDA_CURTA.some((r) => r.test(s)));
  });
}
export const prometeAgendar = (t: string, contexto = '') => promessasDeAgenda(t, contexto).length > 0;
// Tira as frases (pergunta tambem) que prometem agendamento; o resto fica como estava.
export function semPromessaDeAgendar(texto: string, contexto = ''): string {
  const fora = promessasDeAgenda(texto, contexto);
  if (!fora.length) return texto;
  return semLinhaSoDeEmoji(fora.reduce((t, f) => t.replace(f, ''), texto)
    .replace(/[ \t]{2,}/g, ' ').replace(/^[ \t]+|[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim());
}
// 5o ajuste (s08, 4a prova: "Mas me conta." ficou sozinho depois do corte): abertura sem nada
// depois nao e frase. "Mas me conta.", "Me conta:", "E ai,".
const ABERTURA_SOLTA = /^(?:(?:e|mas|ent[aã]o)[ ,]+)?(?:(?:s[oó] )?me (?:conta|diz|fala)|e a[ií]|olha)[\s,.:;!…]*$/iu;
export const aberturaSolta = (f: string) => ABERTURA_SOLTA.test(semEmojiNoFim(f.trim()));
// Sobrou algo para o lead ler (fora cumprimento, apresentacao e abertura solta)?
export const temConteudoUtil = (t: string) =>
  frasesDe(t).some((f) => /\p{L}/u.test(f) && !CUMPRIMENTO.test(f) && !aberturaSolta(f));
// m09 (22/11): tirada a pergunta, o "💍" da linha de baixo ficava sozinho e ia como mensagem.
export function semLinhaSoDeEmoji(texto: string): string {
  return texto.split('\n').filter((l) => !l.trim() || /[\p{L}\p{N}]/u.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
// e78: palavra comum do portugues do Brasil que vem do ingles nao conta.
const EMPRESTIMOS_COMUNS = new Set(['ok', 'online', 'delivery', 'site', 'link', 'whatsapp', 'instagram', 'direct', 'email', 'e-mail',
  'app', 'feedback', 'design', 'shopping', 'show', 'pix', 'checkup', 'check-up', 'kit', 'top', 'drive', 'stories', 'reels', 'story']);
const palavraNoTexto = (palavra: string, texto: string) =>
  new RegExp(`(^|[^\\p{L}])${palavra.replace(/[-'.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}]|$)`, 'u').test(texto);
// So conta se a palavra esta na mensagem e NAO esta na configuracao nem na fala do cliente
// (nome de produto, marca ou palavra que o proprio cliente usou).
export function palavraDeOutroIdioma(palavra: string, nova: string, configuracao: string, historico: { role: string; content: unknown }[]): boolean {
  const p = semAcento(palavra.trim());
  if (!/^\p{L}[\p{L}'-]*$/u.test(p) || EMPRESTIMOS_COMUNS.has(p)) return false;
  if (!palavraNoTexto(p, semAcento(nova))) return false;
  if (palavraNoTexto(p, semAcento(configuracao))) return false;
  return !historico.some((m) => m.role !== 'assistant' && palavraNoTexto(p, semAcento(textoDe(m.content))));
}

// e77 (2o ajuste): o "sem lastro" do Haiku so vale com numero ou condicao fora da configuracao.
// Numero normalizado: "R$ 1.299,90" = 1299.9; "50,00" = "50" = "R$ 50"; "8x" = 8; "50%" = 50.
export function numerosDe(texto: string): string[] {
  return (texto.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => {
    let s = n;
    if (s.includes(',')) s = s.replace(/\./g, '').replace(/,(?=\d+$)/, '.').replace(/,/g, '');
    else if (/\.\d{3}$/.test(s)) s = s.replace(/\./g, '');
    return String(Number(s));
  });
}
const CONDICOES = ['desde que', 'so se', 'precisa', 'precisam', 'obrigatorio', 'obrigatoria', 'obrigatorios', 'obrigatorias', 'exige', 'exigem'];
export const GATILHO_DO_LASTRO = /\d|R\$|%|desde que|s[oó] se|precis|obrigat[oó]ri|exige/i;
export function lastroConfirmado(trecho: string, configuracao: string, falasDoCliente: string): boolean {
  const permitidos = new Set([...numerosDe(configuracao), ...numerosDe(falasDoCliente)]);
  if (numerosDe(trecho).some((n) => !permitidos.has(n))) return true;
  const t = semAcento(trecho), c = semAcento(configuracao);
  return CONDICOES.some((w) => palavraNoTexto(w, t) && !palavraNoTexto(w, c));
}

export function pedidoDoVerificador(conversa: string, nova: string, primeiraMensagem = false, ultimaDoCliente = '') {
  const textoOuNulo = { type: ['string', 'null'] };
  return {
    model: VERIFICADOR_MODELO,
    max_tokens: 400,
    thinking: { type: 'disabled' },
    output_config: {
      effort: 'low',
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: {
            repete: { type: 'boolean' }, trecho: textoOuNulo,
            duas_perguntas: { type: 'boolean' }, trecho_extra: textoOuNulo,
            pergunta_sem_interrogacao: textoOuNulo, palavra_outro_idioma: textoOuNulo, cliente_sem_resposta: { type: 'boolean' },
          },
          required: ['repete', 'trecho', 'duas_perguntas', 'trecho_extra', 'pergunta_sem_interrogacao', 'palavra_outro_idioma',
            'cliente_sem_resposta'],
          additionalProperties: false,
        },
      },
    },
    messages: [{
      role: 'user',
      content:
        `<conversa_recente>\n${conversa || '(nenhuma mensagem anterior da atendente)'}\n</conversa_recente>\n` +
        (ultimaDoCliente ? `<ultima_mensagem_do_cliente>\n${ultimaDoCliente}\n</ultima_mensagem_do_cliente>\n` : '') +
        `<nova_mensagem_da_atendente>\n${nova}\n</nova_mensagem_da_atendente>\n\n` +
        `1. A nova mensagem repete uma pergunta ou um convite que a atendente ja fez na conversa recente ` +
        `e que o cliente nao respondeu? Conta como repetir: pedir de novo a mesma informacao ou fazer ` +
        `de novo o mesmo convite, mesmo com outras palavras. Nao conta: uma pergunta nova; voltar ao ` +
        `assunto porque o cliente pediu ou deu abertura (por exemplo, perguntou sobre aquilo). Se ` +
        `repetir, copie em "trecho" a frase exata da nova mensagem que repete; se nao, trecho = null.\n` +
        `2. Sem contar a frase de "trecho", a nova mensagem ainda tem mais de uma pergunta? Conta como ` +
        `pergunta qualquer frase com "?", inclusive "ne?", "certo?" e "tudo bem?". Se tiver, ` +
        `duas_perguntas = true: escolha a pergunta principal (a que faz a conversa andar) e copie em ` +
        `"trecho_extra" a frase exata de UMA outra pergunta, a menos importante. Se nao, ` +
        `duas_perguntas = false e trecho_extra = null. Frase que termina em "ne?", "certo?" e parecidas: ` +
        `se antes do "ne" ela ja e uma afirmacao ("Deve incomodar, ne?"), ela e a pergunta a mais; se ` +
        `antes do "ne" ela e uma pergunta de verdade ("Isso tem te incomodado de alguma forma, ne?"), ` +
        `ela e a principal e "trecho_extra" e a OUTRA pergunta.` +
        (primeiraMensagem && MANTER_CUMPRIMENTO_NA_PRIMEIRA
          ? `\nEsta e a primeira mensagem da atendente na conversa: um cumprimento como "tudo bem?" ` +
            `pode ficar, se a outra pergunta vier em outra frase; nesse caso ele nao conta.`
          : '') +
        `\n3. A nova mensagem tem uma frase que pergunta algo ao cliente mas termina sem "?" (por exemplo ` +
        `"Seria a primeira alianca de voces."). Se tiver, copie a frase exata em "pergunta_sem_interrogacao"; ` +
        `se nao, null.\n` +
        `4. A nova mensagem tem uma palavra de outro idioma no meio de frase em portugues (por exemplo ` +
        `"already")? Se sim, copie so a palavra em "palavra_outro_idioma"; se nao, null. NAO conta: nome de ` +
        `produto, de marca ou de lugar, e palavra que aparece na fala do cliente.\n` +
        `5. A ultima mensagem do cliente faz uma pergunta e a nova mensagem nao responde a ela nem diz que a ` +
        `equipe confirma? Se sim, cliente_sem_resposta = true; se nao (ou se o cliente nao perguntou nada), false.`,
    }],
  };
}

export function pedidoDoLastro(configuracao: string, nova: string) {
  return {
    model: VERIFICADOR_MODELO,
    max_tokens: 300,
    thinking: { type: 'disabled' },
    output_config: {
      effort: 'low',
      format: {
        type: 'json_schema',
        schema: {
          type: 'object', properties: { trecho_sem_lastro: { type: ['string', 'null'] } },
          required: ['trecho_sem_lastro'], additionalProperties: false,
        },
      },
    },
    messages: [{
      role: 'user',
      content:
        `<configuracao_da_empresa>\n${configuracao}\n</configuracao_da_empresa>\n` +
        `<nova_mensagem_da_atendente>\n${nova}\n</nova_mensagem_da_atendente>\n\n` +
        `A nova mensagem afirma preco, valor, condicao de pagamento (parcelas, juros, desconto), prazo, ` +
        `garantia ou regra de atendimento (o que precisa antes, o que e obrigatorio) que NAO esta escrito na ` +
        `configuracao da empresa, ou acrescenta uma condicao que la nao esta ("desde que", "so se", "precisa")? ` +
        `Se sim, copie a frase exata em "trecho_sem_lastro"; se nao, null. NAO conta: dizer o que esta na ` +
        `configuracao, mesmo com outras palavras; dizer que a equipe (ou o profissional) confirma ou explica.`,
    }],
  };
}

export type ProblemasDaReescrita = {
  trecho?: string | null; trechoExtra?: string | null; semInterrogacao?: string | null;
  lastro?: string | null; idioma?: string | null; perguntaDoCliente?: string | null;
  // revisao do PR #2: a mensagem prometia agenda e a promessa saiu (a reescrita nao pode voltar com ela)
  agenda?: boolean;
};
export function pedidoDaReescrita(modelo: string, nova: string, p: ProblemasDaReescrita, configuracao: string | null = null) {
  const problemas = [
    ...(p.trecho ? [`A frase "${p.trecho}" repete uma pergunta ou um convite que voce ja fez ha pouco e que o ` +
      `cliente ainda nao respondeu: tire essa pergunta, sem outra pergunta no lugar dela.`] : []),
    ...(p.trechoExtra && PERGUNTA_DE_CONFIRMACAO.test(p.trechoExtra) && !confirmacaoDeAfirmacao(p.trechoExtra)
      ? [`A mensagem tem mais de uma pergunta: deixe so uma. A pergunta "${p.trechoExtra}" e a principal e ` +
        `fica como pergunta (pode tirar o "ne"); a OUTRA pergunta sai inteira.`]
      : p.trechoExtra ? [`A mensagem tem mais de uma pergunta: deixe so a principal. A pergunta "${p.trechoExtra}" ` +
        `sai inteira.`] : []),
    ...(p.semInterrogacao ? [`A frase "${p.semInterrogacao}" e uma pergunta: termine com "?".`] : []),
    ...(p.lastro ? [`A frase "${p.lastro}" afirma algo que nao esta na configuracao da empresa (ou acrescenta uma ` +
      `condicao que la nao esta): troque so essa afirmacao por dizer que a equipe confirma isso. Nao invente outra ` +
      `informacao.`] : []),
    ...(p.idioma ? [`A palavra "${p.idioma}" nao e portugues: troque por uma palavra em portugues.`] : []),
    ...(p.perguntaDoCliente ? [`O cliente perguntou: "${p.perguntaDoCliente}". Responda a pergunta dele com o que esta ` +
      `na configuracao da empresa; se a resposta nao estiver la, diga que a equipe confirma. Nao invente.`] : []),
    ...(p.agenda ? [`A mensagem diz que voce (ou alguem da equipe) anotou, marcou, agendou ou reservou um horario: voce nao ` +
      `agenda e ninguem agendou. Tire essa afirmacao e responda ao cliente sem ela, sem prometer dia nem horario.`] : []),
  ];
  return {
    model: modelo,
    max_tokens: 1000,
    thinking: { type: 'disabled' },
    output_config: { effort: 'low' },
    messages: [{
      role: 'user',
      content:
        `Esta e a mensagem que voce ia mandar ao cliente pelo WhatsApp:\n<mensagem>\n${nova}\n</mensagem>\n\n` +
        (configuracao ? `O que a empresa permite afirmar esta aqui:\n<configuracao_da_empresa>\n${configuracao}\n</configuracao_da_empresa>\n\n` : '') +
        `${problemas.join('\n')}\n` +
        `Nunca tire a frase que responde ao cliente. Nunca transforme uma pergunta em afirmacao. No fim, no ` +
        `maximo uma pergunta. Nao diga que vai passar a conversa para a equipe nem que alguem vai assumir. ` +
        `Nao diga que anotou, marcou, agendou ou reservou nada.\n` +
        `Mantenha o resto: as mesmas informacoes, o mesmo tom, o mesmo tamanho, sem acrescentar nada alem do ` +
        `que foi pedido acima. Responda so com a mensagem reescrita.`,
    }],
  };
}

// Chamada curta ao Haiku que devolve o JSON lido (lanca em falha, demora, recusa ou JSON ruim).
// deno-lint-ignore no-explicit-any
async function perguntarAoHaiku(url: string, chave: string, corpo: any): Promise<{ v: any; tokens?: number }> {
  const j = await chamarModeloCurto(url, chave, corpo, TEMPO_VERIFICADOR_MS);
  return { v: JSON.parse(textoDaResposta(j)), tokens: typeof j?.usage?.input_tokens === 'number' ? j.usage.input_tokens : undefined };
}
const codigoDaFalha = (e: unknown) =>
  e instanceof Error ? (e.name === 'TimeoutError' ? 'tempo' : e instanceof SyntaxError ? 'json' : e.message) : 'erro';
export const FRASE_DA_EQUIPE = 'Isso a equipe confirma certinho com você.';
// 6o ajuste (tech lead 24/11, m13): com pergunta obrigatoria pendente a IA nao passa e nao deixa o
// cliente sem resposta: diz que a equipe confirma QUANDO passar, e segue com a pendente.
export const FRASE_ATE_PASSAR = 'Isso a equipe te confirma quando eu te passar.';
// "A equipe confirma" dito pela IA (o modelo ou a frase do codigo). Resposta que vem da configuracao
// ("o valor sai na avaliacao, que custa R$ 50") nao cita a equipe e nao conta.
// Revisao do PR #2 (tech lead 24/11): "explica" saiu ("Nossa equipe explica tudo na avaliacao" e como
// funciona o atendimento, nao algo a confirmar agora); "informa" fica ("A equipe te informa o valor": a
// equipe precisa saber). A equipe no atendimento futuro ("na avaliacao/consulta/loja/visita") nao conta.
const DIZ_QUE_A_EQUIPE_CONFIRMA = /(?:^|[^\p{L}])equipe(?: \p{L}+){0,3}? (?:confirm|inform|verific)\p{L}*|quem (?:confirm|inform)\p{L}*(?: \p{L}+){0,6}? (?:e|eh) a equipe/u;
const NO_ATENDIMENTO_FUTURO = /(?:^|[^\p{L}])na (?:avaliacao|consulta|loja|visita)(?:[^\p{L}]|$)/u;
export const dizQueAEquipeConfirma = (f: string) => {
  const s = semAcento(f);
  return f.trim() !== FRASE_ATE_PASSAR && DIZ_QUE_A_EQUIPE_CONFIRMA.test(s) && !NO_ATENDIMENTO_FUTURO.test(s);
};
// 6o ajuste (s02): frase de equipe DEPOIS de uma resposta dada sai (a resposta ja foi dada).
export function semEquipeDepoisDaResposta(texto: string): string {
  let respondeu = false;
  let t = texto;
  for (const f of frasesDe(texto)) {
    const conteudo = !ehPergunta(f) && /\p{L}/u.test(f) && !CUMPRIMENTO.test(f) && !aberturaSolta(f);
    if (conteudo && dizQueAEquipeConfirma(f)) { if (respondeu) t = tirarTrecho(t, f) ?? t; continue; }
    if (conteudo) respondeu = true;
  }
  return t;
}
// 6o ajuste (s08): os trechos da configuracao que falam do assunto da pergunta (palavra de 5+ letras
// em comum). A configuracao costuma trazer a resposta como instrucao ("nunca ofereca garantia por anos;
// diga que..."), e a resposta da mensagem do bloqueio dizia que a equipe confirma.
export function trechosQueFalamDisso(configuracao: string, pergunta: string): string[] {
  const chaves = [...palavrasDe(pergunta)].filter((w) => w.length >= 5);
  if (!chaves.length) return [];
  const vistos = new Set<string>();
  return frasesDe(configuracao).filter((f) => {
    const p = palavrasDe(f);
    if (!chaves.some((w) => p.has(w)) || vistos.has(f)) return false;
    vistos.add(f);
    return true;
  }).slice(0, 5).map((f) => f.slice(0, 300));
}

// MENSAGEM DO BLOQUEIO DE QUALIFICACAO (3o ajuste, 23/11, ia_s08): o modelo pediu a passagem
// (a regra do canal manda passar o que nao esta na configuracao), a trava das perguntas
// obrigatorias bloqueou e a mensagem do bloqueio (a pergunta pendente, escrita pelo modelo na
// ferramenta) ia ao lead sem passar pelo verificador: a pergunta do cliente ficava sem
// resposta. Aqui, SO quando o cliente perguntou e a mensagem do bloqueio so tem pergunta: UMA
// chamada ao modelo principal escreve a resposta pela configuracao, que vai ANTES da mensagem
// do bloqueio, intacta (a pergunta pendente nunca sai). Resposta com "?", com promessa de
// passar, com numero ou condicao fora da configuracao, vazia ou falha: vai a frase da equipe.
export type DesfechoDoBloqueio = 'bloqueio_cliente_nao_perguntou' | 'bloqueio_ja_responde' | 'bloqueio_respondeu' | 'bloqueio_equipe';
// 5o ajuste (s14, 4a prova): o motivo de cair na frase da equipe vai ao log (so o codigo, nunca o texto).
export type RecusaDoBloqueio = 'frase_equipe' | 'interrogacao' | 'promessa' | 'longa' | 'lastro' | 'falha';
// 5o ajuste (s14): regra geral, nos dois prompts (regras do canal e esta resposta). Sem o preco do
// procedimento e com o valor da avaliacao/consulta na configuracao, "quanto custa X?" tem resposta.
export const REGRA_DO_VALOR_NA_AVALIACAO = `Se a configuracao traz o valor da avaliacao ou da consulta e nao traz o preco ` +
  `do procedimento perguntado, "quanto custa X?" se responde com "o valor de X sai na avaliacao, que custa ` +
  `R$ <o valor escrito na configuracao>"; isso NAO e caso de dizer que a equipe confirma.`;
export function pedidoDaRespostaAntesDoBloqueio(modelo: string, perguntaDoCliente: string, configuracao: string | null) {
  const trechos = configuracao ? trechosQueFalamDisso(configuracao, perguntaDoCliente) : [];
  return {
    model: modelo,
    max_tokens: 300,
    thinking: { type: 'disabled' },
    output_config: { effort: 'low' },
    messages: [{
      role: 'user',
      content:
        (configuracao ? `<configuracao_da_empresa>\n${configuracao}\n</configuracao_da_empresa>\n\n` : '') +
        (trechos.length ? `<trechos_que_falam_disso>\n${trechos.join('\n')}\n</trechos_que_falam_disso>\n\n` : '') +
        `O cliente perguntou pelo WhatsApp: "${perguntaDoCliente}"\n` +
        `Escreva UMA ou DUAS frases curtas que respondem a essa pergunta usando so o que esta na configuracao da ` +
        `empresa. ${REGRA_DO_VALOR_NA_AVALIACAO} ` +
        (trechos.length ? `Se algum dos trechos que falam disso trata do assunto da pergunta, mesmo escrito como instrucao ao ` +
          `atendente ("nunca ofereca X", "diga que Y"), a resposta sai dele, dita ao cliente. ` : '') +
        `So se nenhum trecho da configuracao falar do assunto, escreva exatamente: "${FRASE_DA_EQUIPE}". Sem pergunta, sem ` +
        `cumprimento, sem dizer que vai passar a conversa para alguem. Responda so com as frases.`,
    }],
  };
}
// e76 4o ajuste (23/11, tech lead): na mensagem do bloqueio o verificador tira SO a frase que
// promete passar a conversa (s07: "ja vou te passar para eles", e a trava nao passou), nunca a
// pergunta pendente. E na refeita (a pendente ja feita uma vez) a pergunta ganha a ponte; a
// abertura que o modelo ja escreveu ("Mas antes me conta,") sai para nao ficar dobrada. A ponte
// nao conta como promessa.
export const PONTE_DA_REFEITA = 'Antes de te passar, só me diz:';
const ABERTURA_DA_PERGUNTA =
  /^(?:(?:mas|e|ent[aã]o)[ ,]+)?(?:antes(?: de tudo)?[ ,]+)?(?:(?:(?:s[oó] )?me (?:conta|diz|fala)|s[oó] pra eu (?:entender|saber))(?![\p{L}])[ ,:]*)?/iu;
// 5o ajuste (implante: "so me diz: so uma coisa antes: faz quanto tempo...?"): o trecho antes do
// ultimo ":" sai, se tiver no maximo 6 palavras e nenhum "?".
export function comPonte(pergunta: string): string {
  if (pergunta.startsWith(PONTE_DA_REFEITA)) return pergunta;
  const doisPontos = pergunta.lastIndexOf(':');
  const antes = doisPontos > 0 ? pergunta.slice(0, doisPontos) : '';
  const depois = antes && !antes.includes('?') && antes.trim().split(/\s+/).length <= 6 ? pergunta.slice(doisPontos + 1).trim() : '';
  const base = depois || pergunta;
  const resto = base.replace(ABERTURA_DA_PERGUNTA, '') || base;
  const inicio = /^\p{Lu}(?:\p{Ll}|\s)/u.test(resto) ? resto[0].toLowerCase() + resto.slice(1) : resto;
  return `${PONTE_DA_REFEITA} ${inicio}`;
}
export function semPromessaDePassar(texto: string, falaDoCliente = ''): string {
  const pendente = frasesDe(texto).filter(ehPergunta).at(-1);
  // 5o ajuste: a promessa de agendamento sai do mesmo jeito (as curtas com o contexto da conversa)
  const sem = frasesDe(texto).filter((f) => f !== pendente && (prometePassar(f) || prometeAgendar(f, `${falaDoCliente}\n${texto}`)))
    .reduce((t, f) => t.replace(f, ''), texto);
  return sem === texto ? texto
    : sem.replace(/[ \t]{2,}/g, ' ').replace(/^[ \t]+|[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}
export async function verificarMensagemDoBloqueio(p: {
  anthropicApiUrl: string; anthropicApiKey: string; modeloPrincipal: string;
  historico: { role: string; content: unknown }[]; texto: string; configuracao?: string;
  // a pendente ja foi feita uma vez (decidirQualificacao.ponte)
  ponte?: boolean;
}): Promise<{ texto: string; desfecho: DesfechoDoBloqueio; tirouPromessa: boolean; recusa?: RecusaDoBloqueio }> {
  const ultimaDoCliente = textoDe([...p.historico].reverse().find((m) => m.role !== 'assistant')?.content);
  const semPromessa = semPromessaDePassar(p.texto, ultimaDoCliente);
  const tirouPromessa = semPromessa !== p.texto;
  const pendente = frasesDe(semPromessa).filter(ehPergunta).at(-1);
  const texto = p.ponte && pendente ? semPromessa.replace(pendente, comPonte(pendente)) : semPromessa;
  if (!texto.trim() || !ultimaDoCliente.includes('?')) return { texto, desfecho: 'bloqueio_cliente_nao_perguntou', tirouPromessa };
  if (!soPergunta(texto)) return { texto, desfecho: 'bloqueio_ja_responde', tirouPromessa };
  const configuracao = p.configuracao ?? '';
  const configNoPedido = configuracao && configuracao.length <= LIMITE_CONFIGURACAO_VERIFICADOR ? configuracao : null;
  const falasDoCliente = p.historico.filter((m) => m.role !== 'assistant').map((m) => textoDe(m.content)).join('\n');
  const comEquipe = (recusa: RecusaDoBloqueio) =>
    // 6o ajuste: o bloqueio sempre tem pendente -> a equipe confirma QUANDO passar
    ({ texto: `${FRASE_ATE_PASSAR} ${texto.trim()}`, desfecho: 'bloqueio_equipe' as const, tirouPromessa, recusa });
  try {
    const j = await chamarModeloCurto(p.anthropicApiUrl, p.anthropicApiKey,
      pedidoDaRespostaAntesDoBloqueio(p.modeloPrincipal, ultimaDoCliente, configNoPedido), TEMPO_REESCRITA_MS);
    const resposta = semLinhaSoDeEmoji(textoDaResposta(j).trim());
    if (!resposta) return comEquipe('falha');
    if (resposta === FRASE_DA_EQUIPE) return comEquipe('frase_equipe');
    if (resposta.includes('?')) return comEquipe('interrogacao');
    if (prometePassar(resposta) || prometeAgendar(resposta, ultimaDoCliente)) return comEquipe('promessa');
    if (resposta.length > 400) return comEquipe('longa');
    if (configNoPedido && lastroConfirmado(resposta, configuracao, falasDoCliente)) return comEquipe('lastro');
    return { texto: `${resposta} ${texto.trim()}`, desfecho: 'bloqueio_respondeu', tirouPromessa };
  } catch {
    return comEquipe('falha');
  }
}

const ORDEM_DOS_MOTIVOS = ['repete', 'duas', 'interrogacao', 'lastro', 'idioma', 'sem_resposta', 'agenda'] as const;
async function verificarRepeticaoBruta(p: {
  anthropicApiUrl: string; anthropicApiKey: string; modeloPrincipal: string;
  historico: { role: string; content: unknown }[]; nova: string; ehFollowup: boolean; pediuHandoff: boolean;
  // alinhado com o historico: true = a IA escreveu (§8 218; a equipe tambem vira 'assistant')
  daIA?: boolean[];
  configuracao?: string;
  // preenchido com os tokens de entrada das duas chamadas (para o log; nunca o texto)
  uso?: { tokensEntrada?: number; tokensLastro?: number };
}): Promise<{ texto: string; desfecho: DesfechoVerificador; motivo: string }> {
  const original = { texto: p.nova, motivo: '' };
  if (!p.nova.trim()) return { ...original, desfecho: 'pulou_sem_texto' };
  if (p.ehFollowup) return { ...original, desfecho: 'pulou_followup' };
  if (p.pediuHandoff) return { ...original, desfecho: 'pulou_handoff' };
  // e77/e78: roda em todo turno (afirmacao sem lastro e outro idioma aparecem em qualquer um).
  const { conversa } = janelaDaIA(p.historico, p.daIA);
  const primeiraMensagem = !p.historico.some((m) => m.role === 'assistant');
  const configuracao = p.configuracao ?? '';
  const configNoPedido = configuracao && configuracao.length <= LIMITE_CONFIGURACAO_VERIFICADOR ? configuracao : null;
  const ultimaDoCliente = textoDe([...p.historico].reverse().find((m) => m.role !== 'assistant')?.content);
  const falasDoCliente = p.historico.filter((m) => m.role !== 'assistant').map((m) => textoDe(m.content)).join('\n');
  const clientePerguntou = ultimaDoCliente.includes('?');
  // as promessas curtas de agenda ("Anotado!") dependem da conversa: a fala do cliente e a mensagem original
  const contextoDaAgenda = `${ultimaDoCliente}\n${p.nova}`;
  const comLastro = !!configNoPedido && GATILHO_DO_LASTRO.test(p.nova);

  const [perguntas, doLastro] = await Promise.allSettled([
    perguntarAoHaiku(p.anthropicApiUrl, p.anthropicApiKey, pedidoDoVerificador(conversa, p.nova, primeiraMensagem, ultimaDoCliente)),
    comLastro ? perguntarAoHaiku(p.anthropicApiUrl, p.anthropicApiKey, pedidoDoLastro(configNoPedido!, p.nova)) : Promise.resolve(null),
  ]);
  if (perguntas.status === 'rejected') return { ...original, desfecho: `falhou_${codigoDaFalha(perguntas.reason)}` };
  const v = perguntas.value.v;
  if (typeof v?.repete !== 'boolean' || typeof v?.duas_perguntas !== 'boolean') return { ...original, desfecho: 'falhou_json' };
  if (p.uso && perguntas.value.tokens !== undefined) p.uso.tokensEntrada = perguntas.value.tokens;
  if (p.uso && doLastro.status === 'fulfilled' && doLastro.value?.tokens !== undefined) p.uso.tokensLastro = doLastro.value.tokens;
  const str = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : null);

  // repete: o Haiku OU a mesma pergunta das ultimas mensagens da IA. Trecho do Haiku sem "?"
  // (a resposta, s08) nao e tirado pelo codigo: vai para a reescrita, que nunca tira a resposta.
  const repetidaNoCodigo = perguntaRepetidaNaJanela(p.historico, p.nova, p.daIA);
  const trechoDoHaiku = v.repete === true ? str(v.trecho) : null;
  const repete = v.repete === true || repetidaNoCodigo !== null;
  const trecho = trechoDoHaiku && ehPergunta(trechoDoHaiku) ? trechoDoHaiku : (repetidaNoCodigo ?? trechoDoHaiku);
  let trechoExtra = v.duas_perguntas === true ? str(v.trecho_extra) : null;
  // Primeira mensagem: o cumprimento em frase propria fica (o Haiku pode marca-lo mesmo assim).
  let cumprimentoFica = false;
  if (trechoExtra && primeiraMensagem && MANTER_CUMPRIMENTO_NA_PRIMEIRA && PERGUNTA_DE_CUMPRIMENTO.test(trechoExtra)) {
    trechoExtra = null; cumprimentoFica = true;
  }
  const s = str(v.pergunta_sem_interrogacao);
  const semInterrogacao = s && !s.includes('?') && p.nova.includes(s) ? s : null;
  const lastroDoHaiku = doLastro.status === 'fulfilled' ? str(doLastro.value?.v?.trecho_sem_lastro) : null;
  const lastro = lastroDoHaiku && lastroConfirmado(lastroDoHaiku, configuracao, falasDoCliente) ? lastroDoHaiku : null;
  const palavra = str(v.palavra_outro_idioma);
  const idioma = palavra && palavraDeOutroIdioma(palavra, p.nova, configuracao, p.historico) ? palavra : null;

  // A conferencia do codigo, valida para o texto corrigido aqui E para o que a reescrita devolver.
  // (3o ajuste: promessa de passar a conversa que a original nao tinha tambem reprova)
  const passa = (t: string) => !!t.trim() && perguntasNoTexto(t) - (cumprimentoFica ? 1 : 0) <= 1 &&
    perguntaRepetidaNaJanela(p.historico, t, p.daIA) === null && !(clientePerguntou && soPergunta(t)) && t === semLinhaSoDeEmoji(t) &&
    !(prometePassar(t) && !prometePassar(p.nova)) && !prometeAgendar(t, contextoDaAgenda) && !frasesDe(t).some(aberturaSolta);
  // Correcao do codigo: tira linha so de emoji e a pergunta repetida; com 2+ perguntas fica a
  // ULTIMA (a de "ne?" depois de afirmacao vira afirmacao; das outras sai a parte da pergunta);
  // cliente que perguntou e ficou so com pergunta recebe a frase da equipe na frente.
  const corrigirNoCodigo = (base: string): string => {
    let t = semLinhaSoDeEmoji(semPromessaDeAgendar(base, contextoDaAgenda));
    const repetida = perguntaRepetidaNaJanela(p.historico, t, p.daIA);
    if (repetida) t = semLinhaSoDeEmoji(tirarTrecho(t, repetida) ?? t);
    const qs = frasesDe(t).filter(ehPergunta);
    for (const f of qs.slice(0, Math.max(0, qs.length - (cumprimentoFica ? 2 : 1)))) {
      if (confirmacaoDeAfirmacao(f)) { t = t.replace(f, `${f.replace(PERGUNTA_DE_CONFIRMACAO, '').trim()}.`); continue; }
      const corte = Math.max(f.lastIndexOf(', '), f.lastIndexOf(': '));
      const antes = corte > 0 ? f.slice(0, corte).trim() : '';
      t = antes.split(/\s+/).length >= 3 && !PERGUNTA_DE_VERDADE.test(antes) ? t.replace(f, `${antes}.`) : (tirarTrecho(t, f) ?? t);
    }
    // 5o ajuste: abertura que ficou sozinha sai ("Mas me conta.")
    for (const f of frasesDe(t).filter(aberturaSolta)) t = tirarTrecho(t, f) ?? t;
    t = semLinhaSoDeEmoji(t);
    if (clientePerguntou && (!t.trim() || soPergunta(t))) t = t.trim() ? `${FRASE_DA_EQUIPE} ${t}` : FRASE_DA_EQUIPE;
    const semAgenda = semPromessaDeAgendar(p.nova, contextoDaAgenda);
    return t.trim() ? t : (semAgenda.trim() ? semAgenda : FRASE_DA_EQUIPE);
  };

  // Primeiro, sem nova chamada: o que o codigo corrige sozinho.
  const motivos = new Set<string>();
  let reescrever = false;
  let texto = p.nova;
  if (semInterrogacao) {
    motivos.add('interrogacao');
    texto = texto.replace(semInterrogacao, `${semInterrogacao.replace(/[.…]+$/, '')}?`);
  }
  let tirou = false;
  // 5o ajuste: promessa de agendamento sai pelo codigo (como a de passar); sem reescrita por ela.
  if (prometeAgendar(texto, contextoDaAgenda)) { motivos.add('agenda'); texto = semPromessaDeAgendar(texto, contextoDaAgenda); tirou = true; }
  if (repete) {
    motivos.add('repete');
    const t = trecho && ehPergunta(trecho) ? tirarTrecho(texto, trecho) : null;
    if (t === null) reescrever = true; else { texto = semLinhaSoDeEmoji(t); tirou = true; }
  }
  if (v.duas_perguntas === true && trechoExtra) {
    motivos.add('duas');
    const t = ehPergunta(trechoExtra) ? semPerguntaExtra(texto, trechoExtra) : null;
    if (t === null) reescrever = true; else { texto = semLinhaSoDeEmoji(t); tirou = true; }
  }
  // s02: 2+ "?" no que ficou = duas, diga o Haiku o que disser.
  if (perguntasNoTexto(texto) - (cumprimentoFica ? 1 : 0) >= 2) { motivos.add('duas'); reescrever = true; }
  if (lastro) { motivos.add('lastro'); reescrever = true; }
  if (idioma) { motivos.add('idioma'); reescrever = true; }
  // (tirada a pergunta repetida, o texto pode ficar vazio: vale a original so com pergunta)
  const semResposta = v.cliente_sem_resposta === true ||
    (clientePerguntou && (soPergunta(texto) || (!/\p{L}/u.test(texto) && soPergunta(p.nova))));
  if (semResposta) { motivos.add('sem_resposta'); reescrever = true; }

  const motivo = ORDEM_DOS_MOTIVOS.filter((m) => motivos.has(m)).join('+');
  if (!motivo) return { ...original, desfecho: 'nao_repete' };
  // A conferencia da sobra so vale quando alguma frase saiu (so o "?" posto nao corta nada).
  if (!reescrever && (!tirou || sobraFazSentido(texto) || motivos.has('agenda'))) return { texto: passa(texto) ? texto : corrigirNoCodigo(texto), desfecho: 'tirou_trecho', motivo };

  // UMA reescrita, com todos os problemas. O que ela devolve passa pela conferencia do codigo;
  // falhou a conferencia: a correcao do codigo sobre a refeita (ou, se nem assim, sobre o
  // texto corrigido aqui). Falha, demora ou volta vazia: a correcao do codigo.
  try {
    const j = await chamarModeloCurto(p.anthropicApiUrl, p.anthropicApiKey,
      pedidoDaReescrita(p.modeloPrincipal, p.nova, {
        trecho: motivos.has('repete') ? (trecho ?? '(a pergunta repetida)') : null,
        trechoExtra: motivos.has('duas') ? (trechoExtra ?? '(a pergunta a mais)') : null,
        semInterrogacao, lastro, idioma,
        perguntaDoCliente: semResposta ? ultimaDoCliente : null,
        agenda: motivos.has('agenda'),
      }, lastro || semResposta ? configNoPedido : null), TEMPO_REESCRITA_MS);
    const refeita = textoDaResposta(j).trim();
    if (!refeita) return { texto: corrigirNoCodigo(texto), desfecho: 'refazer_falhou', motivo };
    if (passa(refeita)) return { texto: refeita, desfecho: 'refez', motivo };
    const corrigida = corrigirNoCodigo(refeita);
    return { texto: passa(corrigida) ? corrigida : corrigirNoCodigo(texto), desfecho: 'refez_corrigido', motivo };
  } catch {
    return { texto: corrigirNoCodigo(texto), desfecho: 'refazer_falhou', motivo };
  }
}

// 5o ajuste (23/11): a promessa de agendamento sai em TODO caminho que leva texto ao lead (tambem
// quando o Haiku falha e vai a original). Revisao do PR #2 (tech lead 24/11): tirada a promessa, se
// nao sobrar nada util (fora cumprimento e abertura solta) a IA gera de novo UMA vez, sem a promessa
// (a reescrita com `agenda`; se a reescrita do verificador ja rodou, ela foi essa vez). Falhou de
// novo: a frase da equipe (`semResto`; quem chama decide pela pendente, `posVerificador`). O turno de
// follow-up (o verificador pula) tambem perde a promessa; sem nada util nem refeita boa, fica sem
// texto com `pulou_followup_sem_texto` e o orquestrador nao manda nada e fecha o item como concluido
// (decisao do tech lead 24/11: NAO e falha).
async function refazerSemAgenda(p: Parameters<typeof verificarRepeticaoBruta>[0], contexto: string): Promise<string | null> {
  try {
    const j = await chamarModeloCurto(p.anthropicApiUrl, p.anthropicApiKey,
      pedidoDaReescrita(p.modeloPrincipal, p.nova, { agenda: true }), TEMPO_REESCRITA_MS);
    const t = semLinhaSoDeEmoji(textoDaResposta(j).trim());
    const boa = !!t && temConteudoUtil(t) && !prometeAgendar(t, contexto) && !(prometePassar(t) && !prometePassar(p.nova)) &&
      perguntasNoTexto(t) <= 1 && perguntaRepetidaNaJanela(p.historico, t, p.daIA) === null;
    return boa ? t : null;
  } catch {
    return null;
  }
}
export async function verificarRepeticao(p: Parameters<typeof verificarRepeticaoBruta>[0]):
  Promise<{ texto: string; desfecho: DesfechoVerificador; motivo: string; semResto: boolean }> {
  const r = await verificarRepeticaoBruta(p);
  const ultimaDoCliente = textoDe([...p.historico].reverse().find((m) => m.role !== 'assistant')?.content);
  const contexto = `${ultimaDoCliente}\n${p.nova}`;
  const followup = r.desfecho === 'pulou_followup';
  if ((r.desfecho.startsWith('pulou_') && !followup) || !prometeAgendar(p.nova, contexto)) return { ...r, semResto: false };
  const texto = prometeAgendar(r.texto, contexto) ? semPromessaDeAgendar(r.texto, contexto) : r.texto;
  const motivo = r.motivo.split('+').includes('agenda') ? r.motivo : [r.motivo, 'agenda'].filter(Boolean).join('+');
  if (temConteudoUtil(texto.replace(FRASE_DA_EQUIPE, ''))) return { texto, desfecho: r.desfecho, motivo, semResto: false };
  const jaRefez = r.desfecho === 'refez' || r.desfecho === 'refez_corrigido' || r.desfecho === 'refazer_falhou';
  const refeita = jaRefez ? null : await refazerSemAgenda(p, contexto);
  if (refeita) return { texto: refeita, desfecho: 'refez', motivo, semResto: false };
  if (followup) return { texto: '', desfecho: 'pulou_followup_sem_texto', motivo, semResto: false };
  return { texto: FRASE_DA_EQUIPE, desfecho: r.desfecho, motivo, semResto: true };
}

// ============================================================================
// DEPOIS DO VERIFICADOR: A PENDENTE DA QUALIFICACAO (5o ajuste, tech lead 23/11)
// ============================================================================
// Item 1: sem pedido de passagem, a pendente ja feita 2 vezes e o modelo tenta a 3a -> o codigo
// passa a conversa ("qualificacao incompleta"). "Tenta a pendente" = uma pergunta do texto do
// modelo parecida com as da IA na janela, ancorada na pendente: o modelo declarou que a fez
// (`perguntadas`) ou uma das parecidas e a refeita com a ponte.
// Item 2: tirada a promessa de agendamento, nao sobrou nada util: pendente nunca feita -> a IA a
// faz pela 1a vez (sem ponte); feita 1 vez -> refaz com a ponte; feita 2 vezes -> passa; sem
// pendente -> a frase da equipe (ja e o texto). A pergunta vem da refeita da janela ou de UMA
// chamada curta ao modelo principal (so se o verificador nao reescreveu neste turno: no maximo
// uma reescrita por turno; senao fica a frase da equipe).
// 6o ajuste (tech lead 24/11): a IA disse que a equipe confirma, sem pedir passagem -> sem pergunta
// obrigatoria pendente (qualificacao completa ou empresa sem pergunta obrigatoria) o codigo passa a
// conversa (motivo "a equipe confirma"); com pendente, a frase vira FRASE_ATE_PASSAR e segue com a
// pendente (regra das 2 vezes). Frase de equipe depois de resposta dada sai (s02).
export interface QualificacaoDoCodigo {
  passaIncompleta: boolean;
  // o codigo fez a pendente neste turno (conta no contador): quantas vezes ela ja tinha sido feita
  pendenteFeita: { key: string; vezesAntes: number } | null;
  passaEquipeConfirma: boolean;
}
export const SEM_QUALIFICACAO_DO_CODIGO: QualificacaoDoCodigo = { passaIncompleta: false, pendenteFeita: null, passaEquipeConfirma: false };
// A pendente DEPOIS das marcas deste turno (a primeira nao marcada, na ordem cadastrada).
export function pendenteDoTurno(perguntas: PerguntaObrigatoria[], contexto: Record<string, unknown>, chamadaQualificacao: any): PerguntaObrigatoria | null {
  const marcadas = { ...((contexto.qualification as Record<string, unknown> | null) ?? {}) };
  const keys = Array.isArray(chamadaQualificacao?.input?.keys) ? chamadaQualificacao.input.keys : [];
  for (const k of keys) if (typeof k === 'string') marcadas[k.trim()] = true;
  return perguntas.find((q) => marcadas[q.key] !== true) ?? null;
}
export function pedidoDaPerguntaPendente(modelo: string, pergunta: string) {
  return {
    model: modelo,
    max_tokens: 120,
    thinking: { type: 'disabled' },
    output_config: { effort: 'low' },
    messages: [{
      role: 'user',
      content: `Voce atende clientes desta empresa pelo WhatsApp. Escreva UMA pergunta curta, no tom de uma conversa, ` +
        `para saber do cliente: "${pergunta}". Fale com o cliente (voce), sem cumprimento, sem prometer nada, sem dizer ` +
        `que anotou, marcou, agendou ou reservou algo e sem dizer que vai passar a conversa. Responda so com a pergunta.`,
    }],
  };
}
export async function posVerificador(p: {
  anthropicApiUrl: string; anthropicApiKey: string; modeloPrincipal: string;
  perguntasObrigatorias: PerguntaObrigatoria[]; contextoAtual: Record<string, unknown>; chamadaQualificacao: any;
  pediuHandoff: boolean; ehFollowup: boolean; falasDaIA: string[];
  textoDoModelo: string; texto: string; semResto: boolean; reescreveu: boolean;
}): Promise<{ texto: string; qualificacao: QualificacaoDoCodigo; desfecho: string | null }> {
  const nada = { texto: p.texto, qualificacao: SEM_QUALIFICACAO_DO_CODIGO, desfecho: null as string | null };
  if (p.ehFollowup || p.pediuHandoff) return nada;
  // s02: a frase de equipe depois de uma resposta dada sai
  const texto = semEquipeDepoisDaResposta(p.texto);
  const tirouEquipe = texto !== p.texto;
  const diz = frasesDe(texto).some((f) => !ehPergunta(f) && dizQueAEquipeConfirma(f));
  const pendente = p.perguntasObrigatorias.length ? pendenteDoTurno(p.perguntasObrigatorias, p.contextoAtual, p.chamadaQualificacao) : null;
  // m13: sem pendente, "a equipe confirma" so com a conversa passando
  if (!pendente) {
    if (diz) return { texto, qualificacao: { ...SEM_QUALIFICACAO_DO_CODIGO, passaEquipeConfirma: true }, desfecho: 'equipe_confirma_passa' };
    return { texto, qualificacao: SEM_QUALIFICACAO_DO_CODIGO, desfecho: tirouEquipe ? 'tirou_equipe_depois_da_resposta' : null };
  }
  const anterior = p.contextoAtual.qualification_pending as { key?: unknown; vezes?: unknown } | null | undefined;
  const contador = anterior?.key === pendente.key && typeof anterior.vezes === 'number' && Number.isInteger(anterior.vezes) && anterior.vezes > 0
    ? anterior.vezes : 0;
  const janela = p.falasDaIA.slice(-MENSAGENS_DA_IA_NA_JANELA);
  const casadas = (q: string) => janela.filter((f) => frasesDe(textoDe(f)).filter(ehPergunta).some((x) => perguntasParecidas(x, q)));
  const perguntadas = Array.isArray(p.chamadaQualificacao?.input?.perguntadas) ? p.chamadaQualificacao.input.perguntadas : [];
  const declarou = perguntadas.some((k: unknown) => typeof k === 'string' && k.trim() === pendente.key);
  const passa = { texto, qualificacao: { ...SEM_QUALIFICACAO_DO_CODIGO, passaIncompleta: true }, desfecho: 'incompleta_sem_pedido' };
  // A pergunta da pendente (a do texto, se o modelo declarou que e ela; senao UMA chamada curta, so se o
  // verificador nao reescreveu neste turno) e a contagem: 0 vezes -> sem ponte; 1 -> com a ponte; 2+ -> passa.
  const comPendente = async (antes: string, perguntaDoTexto: string | null, falhou: string) => {
    if (janela.some((f) => f.includes(PONTE_DA_REFEITA)) || contador >= VEZES_PARA_LIBERAR_INCOMPLETA) return passa;
    let pergunta = perguntaDoTexto ?? '';
    if (!pergunta && !p.reescreveu) {
      try {
        const j = await chamarModeloCurto(p.anthropicApiUrl, p.anthropicApiKey, pedidoDaPerguntaPendente(p.modeloPrincipal, pendente.question), TEMPO_REESCRITA_MS);
        pergunta = semLinhaSoDeEmoji(textoDaResposta(j).trim());
      } catch { /* fica sem a pergunta */ }
    }
    if (!pergunta || !ehPergunta(pergunta) || perguntasNoTexto(pergunta) !== 1 || pergunta.length > 200 ||
      prometePassar(pergunta) || prometeAgendar(pergunta)) return { texto: antes, qualificacao: SEM_QUALIFICACAO_DO_CODIGO, desfecho: falhou };
    const vezes = Math.max(contador, casadas(pergunta).length);
    if (vezes >= VEZES_PARA_LIBERAR_INCOMPLETA) return passa;
    return {
      texto: [antes, vezes === 1 ? comPonte(pergunta) : pergunta].filter(Boolean).join(' '),
      qualificacao: { ...SEM_QUALIFICACAO_DO_CODIGO, pendenteFeita: { key: pendente.key, vezesAntes: vezes } },
      desfecho: vezes === 1 ? 'pendente_com_ponte' : 'pendente_1a_vez',
    };
  };

  // Item 1
  for (const q of frasesDe(p.textoDoModelo).filter(ehPergunta)) {
    const c = casadas(q);
    const comPonteNaJanela = c.some((f) => f.includes(PONTE_DA_REFEITA));
    // a refeita com a ponte so existe depois de a pendente ter sido feita 2 vezes
    if ((declarou || comPonteNaJanela) && Math.max(contador, c.length, comPonteNaJanela ? 2 : 0) >= VEZES_PARA_LIBERAR_INCOMPLETA) return passa;
  }
  if (declarou && contador >= VEZES_PARA_LIBERAR_INCOMPLETA) return passa;

  // Item 2 (5o ajuste): tirada a promessa de agendamento, nada util sobrou -> a pendente (sem a frase da equipe)
  if (p.semResto) {
    if (p.reescreveu) return { texto: FRASE_ATE_PASSAR, qualificacao: SEM_QUALIFICACAO_DO_CODIGO, desfecho: 'pendente_sem_chamada' };
    return comPendente('', null, 'pendente_falhou').then((r) => r.texto ? r : { ...r, texto: FRASE_ATE_PASSAR });
  }
  // m13 com pendente: a frase de equipe vira FRASE_ATE_PASSAR e segue com a pendente
  if (diz) {
    const fica = frasesDe(texto).filter((f) => !ehPergunta(f) && !dizQueAEquipeConfirma(f)).join(' ');
    const perguntaDoTexto = declarou ? frasesDe(texto).filter(ehPergunta).at(-1) ?? null : null;
    const antes = [fica, FRASE_ATE_PASSAR].filter(Boolean).join(' ');
    const r = await comPendente(antes, perguntaDoTexto, 'equipe_confirma_sem_pergunta');
    return r.desfecho === 'incompleta_sem_pedido' ? r : { ...r, desfecho: r.qualificacao.pendenteFeita ? `equipe_confirma_${r.desfecho}` : r.desfecho };
  }
  return { texto, qualificacao: SEM_QUALIFICACAO_DO_CODIGO, desfecho: tirouEquipe ? 'tirou_equipe_depois_da_resposta' : null };
}

// D30 (reprovacao do Codex, 10/11): texto derivado da fala do lead (a consulta
// ao catalogo, o motivo do handoff) NUNCA vai para log, em nenhum caminho — so o
// tamanho. Era opcao (`semTextoNosLogs`, so o preview ligava); deixou de ser.
export const tamanhoNoLog = (t: string) => `(${t.length} caracteres)`;
// Erro no log: so o codigo (`codigoNoLog`, `_shared/log-entrada.ts`). `details`
// pode trazer a linha recusada (ex.: `content` da send_queue) e `message` de
// rede pode trazer URL.

export async function rodadaIA(entrada: EntradaRodadaIA) {
  const {
    supabase, anthropicApiKey, systemPrompt, settings, conversation, message, item, ehFollowup, tenantId,
    conversationHistory,
  } = entrada;
  const ANTHROPIC_API_URL = entrada.anthropicApiUrl;

  // Get client memory
  const clientMemory = conversation.contact?.client_memory || {};

  // Build enhanced system prompt with context
  const enhancedSystemPrompt = buildEnhancedPrompt(
    systemPrompt, 
    conversation.contact, 
    clientMemory
  );

  // Process template variables ({{ data_hora }}, {{ dia_semana }}, etc.)
  // `settings` entra aqui pelo fuso e pelos nomes de empresa/SDR.
  const processedPrompt = processPromptTemplate(enhancedSystemPrompt, conversation.contact, settings);

  // TURNO DE FOLLOW-UP — O UNICO ACRESCIMO, E ELE E CONDICIONAL.
  //
  // O turno normal sai daqui com `processedPrompt` + as regras do canal (13/11,
  // acima); o follow-up e o unico que soma este bloco. O MANDATORY_APPEND nao e
  // tocado, nem aqui nem em `getDefaultSystemPrompt`.
  //
  // O TEXTO DAVA O FATO E PARAVA AI — e o resultado era previsivel: recebendo
  // "passaram-se N horas e o lead nao respondeu" sem nenhuma instrucao sobre o que
  // fazer com isso, o modelo produzia a mensagem mais segura que existe, do tipo
  // "passando pra saber se voce ainda tem aquela duvida que comentou... fico a
  // disposicao!". Duas falhas numa frase so: INVENTA um contexto que nao existe
  // (o lead nao comentou duvida nenhuma) e ENCERRA o assunto, dispensando a
  // resposta que a mensagem existe para provocar.
  //
  // Entao a instrucao passa a dizer O QUE FAZER com o fato. Continua sem ditar
  // tom — "seja simpatico", modelo de frase pronta — porque o jeito de falar e do
  // prompt do cliente e ditar isso aqui brigaria com ele. O que se dita e o
  // CONTEUDO: de onde tirar assunto, e o que nao pode aparecer.
  //
  // A BIFURCACAO VEM CARIMBADA, NAO DEDUZIDA. `lead_ja_respondeu` e gravado pelo
  // sweeper no momento do claim, com a MESMA funcao que decide o motivo do
  // fechamento (`leadJaRespondeu`, followup-sweeper:95). Deduzir aqui do historico
  // carregado seria a mesma regra em dois lugares — e erraria justamente na
  // conversa longa, porque a janela local e de 40 mensagens.
  //
  // Os numeros continuam vindo do `context_data`, nao recalculados aqui.
  // 13/11: as regras do canal vao logo depois do prompt da empresa, em TODO turno
  // (blocoRegrasDoCanal). O horario e lido aqui, filtrado pelo tenant
  // (service_role: o WHERE e o recorte). FALHA ABERTA: erro na leitura vira
  // "horario nao cadastrado" (nao informar), nunca um horario inventado.
  let horariosDoTenant: any[] | null = null;
  try {
    const { data: hs, error: erroHorario } = await supabase
      .from('nina_business_hours')
      .select('weekday, opens_at, closes_at, is_closed')
      .eq('tenant_id', tenantId)
      .order('weekday', { ascending: true });
    if (erroHorario) throw erroHorario;
    horariosDoTenant = Array.isArray(hs) ? hs : null;
  } catch (erro) {
    console.error(`[Nina] Regras do canal: nao consegui ler o horario do tenant ${tenantId} — sem horario no prompt. erro=${codigoNoLog(erro)}`);
  }
  const regrasDoCanal = blocoRegrasDoCanal(horariosDoTenant, settings?.timezone || 'America/Sao_Paulo',
    !!(conversation.contact?.name || conversation.contact?.call_name));
  let promptFinal = processedPrompt + regrasDoCanal;
  if (ehFollowup) {
    const ctx = item.context_data ?? {};
    const horas = Number(ctx.delay_hours) || 26;
    const tentativa = Number(ctx.attempt) || 1;
    const total = Number(ctx.max_attempts) || 3;
    // true | false | undefined. O terceiro caso e real: turno enfileirado por uma
    // versao do sweeper anterior a este carimbo. Ele NAO cai no ramo "nunca
    // respondeu" — presumir ausencia de conversa e tao inventivo quanto presumir
    // que houve uma.
    const jaRespondeu = ctx.lead_ja_respondeu;

    const deOndeTirarAssunto =
      jaRespondeu === true
        ? `Este lead JA CONVERSOU com voce. Releia o historico acima e ache o ponto CONCRETO em que a ` +
          `conversa parou: o que ele disse precisar, o problema que relatou, a pergunta que ficou sem ` +
          `resposta. Retome DALI, ligando o que ele disse ao que voce vende, e cite a coisa especifica ` +
          `que ele falou — nao uma parafrase vaga dela.`
        : jaRespondeu === false
        ? `Este lead NUNCA respondeu nesta conversa. Nao existe nada que ele tenha dito e, portanto, nao ` +
          `existe nada a retomar. Abra assunto NOVO: escolha UMA dor concreta que os produtos e servicos ` +
          `descritos acima resolvem — a mais provavel para este lead — e fale dela como o cliente sente o ` +
          `problema no dia a dia, nao como o catalogo o descreve.`
        : `Nao foi possivel apurar se este lead ja respondeu alguma vez. Trate como se nao houvesse ` +
          `conversa anterior: nao se refira a nada que ele teria dito, e faca uma pergunta nova e ` +
          `concreta sobre o que voce vende.`;

    // 17/11 (e56): SOMA ao promptFinal ja montado. Era `processedPrompt + ...` e o
    // follow-up perdia as regras do canal (horario, "so texto", nome nao conhecido).
    promptFinal = promptFinal +
      `\n\n<situacao_deste_turno>\n` +
      `Passaram-se aproximadamente ${horas} horas desde a sua ultima mensagem nesta conversa ` +
      `e o lead nao respondeu. Esta e a sua tentativa de retomada ${tentativa} de ${total}. ` +
      `Nao ha mensagem nova dele para responder: escreva voce a proxima mensagem.\n\n` +
      `${deOndeTirarAssunto}\n\n` +
      `REGRAS DESTA MENSAGEM:\n` +
      `- NUNCA invente contexto. Nao escreva "aquela duvida que voce comentou", "o que voce me falou" ` +
      `nem variacao disso, a menos que a fala exista LITERALMENTE no historico acima. Se nao houver o ` +
      `que retomar, faca uma pergunta nova e concreta sobre o produto.\n` +
      `- NAO ENCERRE. "Fico a disposicao", "qualquer coisa e so chamar", "estou aqui se precisar" e ` +
      `equivalentes dispensam o lead de responder — sao a razao de esta mensagem falhar. Termine de um ` +
      `jeito que peca resposta.\n` +
      `- Seja especifico. A mensagem generica ja foi ignorada uma vez nesta conversa; repeti-la nao muda ` +
      `o resultado.\n` +
      `</situacao_deste_turno>`;

    console.log(
      `[Followup] turno de retomada ${tentativa}/${total} (${horas}h) — ` +
      `conversation=${conversation.id}, sem mensagem do lead, ` +
      `lead_ja_respondeu=${jaRespondeu === undefined ? 'desconhecido' : jaRespondeu}.`
    );
  }

  // ==========================================================================
  // QUALIFICACAO OBRIGATORIA — INERTE ENQUANTO NAO HOUVER PERGUNTA CONFIGURADA
  // ==========================================================================
  // `nina_settings.qualification_questions` e NULL nos nove tenants. Enquanto for
  // NULL, `[]`, ou so tiver pergunta com `required` falso, NADA acontece: a tool
  // nova nao e oferecida, o prompt nao recebe bloco nenhum e o guard la embaixo
  // nem roda. Mesmo padrao do gate de fora do horario.
  //
  // FALHA ABERTA. Formato torto no jsonb (nao e array, item sem `key`, `question`
  // vazia) nao derruba o turno e nao prende o lead: a lista sai vazia, a
  // qualificacao fica desligada e a conversa segue como hoje. O lugar de gritar e
  // o log, nao a conversa de quem esta esperando resposta.
  const perguntasObrigatorias: PerguntaObrigatoria[] = [];
  try {
    const bruto: unknown = settings?.qualification_questions;
    if (Array.isArray(bruto)) {
      for (const item of bruto) {
        if (typeof item !== 'object' || item === null) continue;
        const linha = item as Record<string, unknown>;
        // `required !== true` cobre ausente, false, 'true' string e qualquer
        // outra coisa. So o booleano verdadeiro conta.
        if (linha.required !== true) continue;
        const key = typeof linha.key === 'string' ? linha.key.trim() : '';
        const question = typeof linha.question === 'string' ? linha.question.trim() : '';
        // Pergunta sem texto nao tem o que anexar na resposta ao lead, e chave
        // vazia nao tem como ser marcada — as duas sao cadastro quebrado, e
        // entrar na contagem faria o guard bloquear para sempre.
        if (!key || !question) continue;
        if (perguntasObrigatorias.some((p) => p.key === key)) continue;
        perguntasObrigatorias.push({ key, question });
      }
    }
  } catch (erro) {
    console.error(
      `[Nina] Qualificacao: nao consegui ler qualification_questions do tenant ` +
      `${conversation.tenant_id} — SEGUINDO SEM QUALIFICACAO. ` +
      `erro=${codigoNoLog(erro)}`,
    );
  }

  const qualificacaoAtivada = perguntasObrigatorias.length > 0;

  if (qualificacaoAtivada) {
    // As perguntas vao no prompt com a CHAVE ao lado do texto, porque e a chave
    // que a tool devolve. Sem ela o modelo teria que adivinhar o identificador, e
    // uma marcacao com chave inventada nunca casaria com a lista — o contador
    // ficaria em zero e o lead preso.
    //
    // O texto NAO dita ordem nem tom: quem escreve a conversa e o prompt do
    // cliente. O que se dita aqui e o contrato da ferramenta.
    // 17/11 (Cliente A): cada pergunta vai com o estado (as marcas de `nina_context`; no
    // agent-preview, as do historico). Sem ele o modelo nao via a marca que faltou
    // num turno anterior e a passagem ficava presa no fim (roteiro c).
    const marcadas = (conversation?.nina_context?.qualification ?? {}) as Record<string, unknown>;
    const listaDasPerguntas = perguntasObrigatorias
      .map((p) => `- ${p.key}: ${p.question} (${marcadas[p.key] === true ? 'ja respondida' : 'pendente'})`)
      .join('\n');

    promptFinal = promptFinal +
      `\n\n<qualificacao_obrigatoria>\n` +
      `Antes de passar esta conversa para um vendedor humano, estas informacoes precisam ter ` +
      `sido obtidas do lead:\n${listaDasPerguntas}\n\n` +
      `Sempre que o lead tiver respondido uma pendente — nesta mensagem ou em qualquer mensagem ` +
      `anterior da conversa — chame a ferramenta registrar_resposta_qualificacao passando a ` +
      `chave correspondente. Pode passar mais de uma chave de uma vez, e pode chamar esta ` +
      `ferramenta no mesmo turno em que chama encerrar_para_vendedor.\n\n` +
      `So considere respondida a pergunta que o lead de fato respondeu com as palavras dele. ` +
      `Resposta curta ou negativa conta ("nao doi" responde se tem dor), e resposta em forma de ` +
      `pergunta tambem ("pode ser semana que vem de manha?" responde a disponibilidade). Nao ` +
      `marque chave por suposicao, por inferencia do contexto, nem porque voce ja perguntou: ` +
      `se o lead nao falou daquilo, a pergunta continua pendente — marcar sem resposta entrega ` +
      `ao vendedor um lead que ninguem qualificou.\n\n` +
      `Quando VOCE fizer ao lead uma dessas perguntas, com as suas palavras, chame a mesma ` +
      `ferramenta passando a chave em perguntadas (e keys vazio se ele ainda nao respondeu ` +
      `nada). Assim ela nao e feita de novo.\n` +
      `</qualificacao_obrigatoria>`;
  }

  // ==========================================================================
  // APRESENTACAO NA PRIMEIRA RESPOSTA DA IA
  // ==========================================================================
  // `ai_intro_sent_at IS NULL` e a condicao inteira: e a coluna que diz "o lead
  // nunca ouviu quem esta falando com ele". A migration deste passo carimba as
  // conversas que ja tiveram mensagem `from_type='nina'`, entao conversa viva nao
  // recebe apresentacao atrasada.
  //
  // OS DOIS NOMES SAO OBRIGATORIOS. Com so um deles a frase sairia pela metade
  // ("oi, sou a Lia" sem empresa, ou pior, "sou da Ribeiro" sem nome), e dois dos
  // nove tenants estao com os dois campos NULL. Faltando qualquer um, nao se
  // injeta nada e o turno e identico ao de hoje — nao ha texto de reserva aqui,
  // porque inventar nome de empresa e exatamente o tipo de coisa que o lead le e
  // estranha.
  //
  // INSTRUCAO DE COMPORTAMENTO, NAO FRASE PRONTA: o jeito de falar e do prompt do
  // cliente. Ditar a frase criaria uma segunda voz dentro da conversa dele.
  const nomeDoAgente: string =
    typeof settings?.sdr_name === 'string' ? settings.sdr_name.trim() : '';
  const nomeDaEmpresa: string =
    typeof settings?.company_name === 'string' ? settings.company_name.trim() : '';

  const precisaApresentar =
    !conversation.ai_intro_sent_at && nomeDoAgente !== '' && nomeDaEmpresa !== '';

  if (precisaApresentar) {
    promptFinal = promptFinal +
      `\n\n<apresentacao>\n` +
      `Esta e a sua PRIMEIRA mensagem para este lead: ele ainda nao sabe com quem esta ` +
      `falando. Comece se apresentando pelo seu nome, ${nomeDoAgente}, e pelo nome da ` +
      `empresa, ${nomeDaEmpresa}.\n\n` +
      `REGRAS DA APRESENTACAO:\n` +
      `- Em portugues do Brasil, no maximo UMA linha, e apenas na primeira frase.\n` +
      `- Depois dela, siga normalmente com a resposta a mensagem do lead. A apresentacao ` +
      `nao substitui a resposta, nem vira a mensagem inteira.\n` +
      `- Nao repita a apresentacao mais adiante nesta mesma mensagem.\n` +
      `</apresentacao>`;
  }

  // ==========================================================================
  // CATALOGO (D30-min) — SO EXISTE PARA TENANT COM PRODUTO ATIVO
  // ==========================================================================
  // Tenant sem produto ativo (hoje: todos menos o QA e, a partir da virada, o
  // Cliente B) sai daqui com `promptFinal` e `tools` EXATAMENTE como
  // antes: sem bloco, sem ferramenta, sem `tool_choice`. A unica diferenca para
  // ele e esta leitura. Provado em nina-orchestrator.test.ts ("tenant sem
  // produto").
  //
  // A busca e uma FERRAMENTA, e nao a mensagem do lead passada direto: a frase
  // inteira ("oi, voces tem tenis preto 42? quanto custa?") da word_similarity
  // ~0,23 contra o produto, abaixo do limiar 0,6 de `search_products`. O modelo
  // extrai "tenis preto" e decide quando a mensagem fala de produto.
  //
  // FALHA FECHADA PARA O CATALOGO: erro nesta leitura deixa `temCatalogo` falso
  // e o turno segue como o de um tenant sem produto — o de hoje.
  //
  // service_role: o `tenant_id` no WHERE e o unico recorte entre clientes aqui
  // e na `search_products` abaixo.
  let temCatalogo = false;
  try {
    const { data: umProduto, error: erroCatalogo } = await supabase
      .from('products')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('active', true)
      .limit(1);
    if (erroCatalogo) throw erroCatalogo;
    temCatalogo = Array.isArray(umProduto) && umProduto.length > 0;
  } catch (erro) {
    console.error(
      `[Catalogo] nao consegui ler products do tenant ${tenantId} — SEGUINDO SEM CATALOGO. ` +
      `erro=${codigoNoLog(erro)}`,
    );
    temCatalogo = false;
  }

  if (temCatalogo) {
    promptFinal = promptFinal + BLOCO_CATALOGO;
  }

  console.log('[Nina] Calling Anthropic...');

  // Get AI model settings based on user configuration
  const aiSettings = getModelSettings(settings, message, conversation.contact, clientMemory);

  console.log('[Nina] Using AI settings:', aiSettings);

  // B16 — A UNICA TOOL DESTA FUNCTION.
  // O B7b tirou as tools de AGENDAMENTO por decisao de produto ("a Nina nao
  // agenda") e o comentario que estava aqui dizia "nao ha array de tools". Isto
  // nao reverte aquilo: agendar e a Nina fazer algo que nao e dela; encerrar e a
  // Nina exercendo o proprio limite. Se um dia voltar tool de agendamento, e
  // outra decisao — esta lista tem UM item de proposito.
  //
  // POR QUE TOOL E NAO JSON DE SAIDA: `aiContent` (:1024) e texto puro e vai
  // direto para o lead — send_queue.content e a quebra por `\n\n` de
  // queueTextResponse dependem disso (o TTS tambem dependia, e saiu com o
  // ElevenLabs em 09/09/2026). Trocar a saida por JSON quebraria os consumidores
  // de uma vez. Com tool, o bloco `tool_use` chega AO LADO
  // dos blocos `text` e o caminho da mensagem nao muda em nada.
  //
  // `motivo` e obrigatorio e serve SO ao log: quem decide o que fazer com o sinal
  // e o codigo abaixo, nao o texto que ela manda. Exigir o campo tambem obriga o
  // modelo a nomear o gatilho, o que torna o log investigavel quando ela encerrar
  // cedo demais.
  const HANDOFF_TOOL = {
    name: 'encerrar_para_vendedor',
    // 13/11 (tech lead): os gatilhos do PROMPT DA EMPRESA mandam; o padrao (com o
    // teto de 3 perguntas) so vale quando o prompt nao diz quando passar. E
    // prometer que a equipe vai confirmar/enviar algo exige a passagem no mesmo
    // turno — a IA dizia "vou confirmar com a equipe" e ninguem era avisado.
    description:
      'Passa a conversa para a equipe humana. QUANDO: os gatilhos de passagem do prompt ' +
      'da empresa mandam. So se o prompt da empresa nao disser quando passar, use o padrao: ' +
      'o lead nomeou o que quer, pediu preco ou proposta, pediu para falar com alguem, ou ' +
      '3 perguntas suas nao trouxeram clareza. SEMPRE chame quando disser ao lead que a ' +
      'equipe vai confirmar, enviar, verificar ou retornar algo: essa promessa so se cumpre ' +
      'com a passagem. Chame no MESMO turno em que voce escreve a mensagem avisando o ' +
      'lead: a mensagem sai para o lead e a conversa para de ser sua.',
    input_schema: {
      type: 'object',
      properties: {
        motivo: {
          type: 'string',
          description:
            'Em uma frase, qual gatilho disparou a passagem (o do prompt da empresa ou, ' +
            'sem ele, o padrao). Max 200 caracteres.'
        },
        // QUEM DECIDE ACUIDADE E O MODELO, NO MESMO TURNO.
        //
        // A alternativa era lista de palavras, e ja existe uma no arquivo
        // (`isUrgentKeywords`, dentro de getAdaptiveSettings): ela casa 'agora' e
        // 'rapido', escolhe nivel de esforco e nada mais. Reusa-la aqui
        // transferiria na hora o lead apressado por preco e prenderia o lead que
        // escreveu 'estou sangrando' — nenhuma das duas palavras esta na lista.
        // Por isso o campo e do modelo, e nao ha segunda lista a manter.
        urgencia: {
          type: 'string',
          enum: ['critica', 'normal'],
          description:
            'Use "critica" SOMENTE quando o lead descreve um sintoma agudo ' +
            'acontecendo agora — sangramento, trauma, dor aguda neste momento — e ' +
            'esperar traria risco. Pressa por preco, orcamento, proposta ou ' +
            'resposta rapida NAO e "critica": nesses casos use "normal".'
        },
        // 17/11 (Cliente A): pedido de pessoa nunca e barrado pela qualificacao
        // (`decidirQualificacao`) e marca a conversa e o negocio (`pediu_humano`).
        // Do modelo, pelo mesmo motivo da `urgencia`: sem lista de palavras.
        pedido_humano: {
          type: 'boolean',
          description:
            'true SOMENTE quando o lead pede, com as palavras dele, para falar com uma pessoa: ' +
            'atendente, humano, vendedor, alguem da equipe, o dono ou o profissional pelo nome ' +
            '("quero falar com a Dra. X", "nao quero falar com robo"). Pergunta de preco, ' +
            'convenio, endereco, horario ou duvida que voce nao sabe responder NAO e pedido ' +
            'de pessoa: false.'
        },
        // 17/11 (Cliente A): o texto que o lead recebe se a passagem tiver de esperar
        // uma pergunta obrigatoria (`respostaDoBloqueio`). So existe com pergunta
        // configurada, como a tool de qualificacao.
        ...(qualificacaoAtivada ? {
          mensagem_se_faltar_pergunta: {
            type: 'string',
            description:
              'Se ainda falta pergunta de <qualificacao_obrigatoria> que o lead nao respondeu, ' +
              'a passagem pode ter de esperar por ela. Escreva aqui a mensagem que o lead recebe ' +
              'nesse caso, na sua voz e no tom do prompt da empresa: responda ao que ele disse ' +
              'sem inventar informacao e faca UMA pergunta curta, adaptada a conversa, sobre a ' +
              'primeira da lista ainda sem resposta. Fale direto com o lead; o texto da lista e ' +
              'anotacao interna, nunca o copie. So a pergunta: nunca diga que voce ou a equipe ' +
              'vai confirmar, verificar, retornar ou enviar algo (essa promessa so se cumpre ' +
              'passando a conversa). Se nada falta, deixe vazio.'
          },
        } : {}),
      },
      required: qualificacaoAtivada
        ? ['motivo', 'urgencia', 'pedido_humano', 'mensagem_se_faltar_pergunta']
        : ['motivo', 'urgencia', 'pedido_humano'],
      additionalProperties: false
    }
  };

  // A SEGUNDA TOOL, E SO QUANDO HA PERGUNTA CONFIGURADA.
  //
  // Ela nao existe para o tenant sem `qualification_questions`: oferecer uma
  // ferramenta que nao tem o que marcar so gasta token e convida o modelo a
  // chama-la a toa. Por isso o array de tools la embaixo e condicional.
  const QUALIFICACAO_TOOL = {
    name: 'registrar_resposta_qualificacao',
    description:
      'Chame quando o lead responder uma ou mais das perguntas obrigatorias ' +
      'listadas em <qualificacao_obrigatoria>. Passe as chaves pendentes que ele ' +
      'respondeu em qualquer mensagem da conversa. Chame tambem quando VOCE fizer uma delas ao lead ' +
      '(chave em perguntadas). Pode ser chamada no mesmo turno que ' +
      'encerrar_para_vendedor.',
    input_schema: {
      type: 'object',
      properties: {
        keys: {
          type: 'array',
          items: { type: 'string' },
          description:
            'As chaves (o texto antes dos dois-pontos na lista de perguntas ' +
            'obrigatorias) ainda pendentes que o lead respondeu, nesta mensagem ou numa ' +
            'anterior. So o que ele disse; nunca por suposicao.'
        },
        perguntadas: {
          type: 'array',
          items: { type: 'string' },
          description:
            'As chaves das perguntas obrigatorias que VOCE fez ao lead nesta ' +
            'resposta, com as suas palavras.'
        }
      },
      required: ['keys'],
      additionalProperties: false
    }
  };

  // A TERCEIRA TOOL (D30-min), e so quando o tenant tem produto ativo — mesmo
  // criterio da de qualificacao: ferramenta sem o que buscar nao e oferecida.
  const BUSCA_TOOL = {
    name: 'buscar_produtos',
    description:
      'Busca no catalogo desta empresa. Chame ANTES de falar de produto, preco, ' +
      'disponibilidade ou estoque. Devolve ate 8 produtos com nome, preco e estoque.',
    input_schema: {
      type: 'object',
      properties: {
        consulta: {
          type: 'string',
          description:
            'De 2 a 4 palavras que nomeiem o produto, como o lead chamou ' +
            '(ex.: "tenis preto"). Nunca a frase inteira do lead.'
        }
      },
      required: ['consulta'],
      additionalProperties: false
    }
  };

  // Sem catalogo, o array e o mesmo de antes do D30-min — mesma tool, mesma ordem.
  const toolsDoTurno: any[] = qualificacaoAtivada ? [HANDOFF_TOOL, QUALIFICACAO_TOOL] : [HANDOFF_TOOL];
  if (temCatalogo) toolsDoTurno.push(BUSCA_TOOL);

  // Build request body
  // O system prompt sai de dentro de `messages` e vira parametro de topo — o
  // texto e o mesmo, muda so o lugar. Nao mandamos `temperature`: os modelos
  // atuais da Anthropic rejeitam o parametro; a intensidade agora e `effort`.
  const requestBody: any = {
    model: aiSettings.model,
    system: promptFinal,
    messages: conversationHistory,
    // 1000 era o teto de quando isto rodava SEM raciocinio. No Opus 5 o
    // pensamento e ligado por default, e `max_tokens` e teto do total de saida —
    // pensamento MAIS texto. Com o effort chegando a 'high' (:1428, :1472, :1476), o
    // pensamento consumia a cota inteira, o texto saia vazio e o codigo la
    // embaixo trocava isso pela saudacao fixa.
    // A conta: resposta de WhatsApp tem ~400-600 caracteres (~200 tokens) e no
    // pior caso ~1500 (~500). O texto precisa de ~850 — a parcela de ~250 que a
    // conta reservava para um bloco `tool_use` de agendamento saiu junto com as
    // tools (B7b). Os ~7000 restantes sao folga de pensamento.
    // Por que 8000 e nao mais: `max_tokens` e teto, nao gasto — cobra-se o que
    // for gerado. O que limita para cima e o wall clock da Edge Function e o lead
    // esperando no celular. Quem controla latencia aqui e o `effort`, e o mapa de
    // effort e a decisao D6, que precisa de medicao — nao se mexe neste passo.
    max_tokens: 8000,
    output_config: { effort: aiSettings.effort },
    // Condicional de proposito: sem pergunta configurada e sem catalogo, o corpo
    // enviado e EXATAMENTE o de antes destes passos — mesma tool, mesma ordem.
    tools: toolsDoTurno
  };

  // Call Anthropic Messages API
  // Funcao local so para a chamada poder se repetir na rodada de busca do
  // catalogo (D30-min). Tratamento de erro identico ao de antes.
  // e76 4o ajuste: `ms_modelo` no log do turno = soma das chamadas ao modelo principal (com as
  // voltas de busca), para separar do tempo do verificador.
  let msModelo = 0;
  const chamarAnthropic = async (corpo: any): Promise<any> => {
    const inicioDaChamada = Date.now();
    try {
      return await chamarAnthropicUmaVez(corpo);
    } finally {
      msModelo += Date.now() - inicioDaChamada;
    }
  };
  const chamarAnthropicUmaVez = async (corpo: any): Promise<any> => {
    const aiResponse = await fetch(ANTHROPIC_API_URL, {
      method: 'POST',
      headers: {
        'x-api-key': anthropicApiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(corpo),
      // 17/11: sem resposta em iaMs aborta (TimeoutError); o catch do item no
      // orquestrador devolve o item a fila (tempo-limite.ts). Nada foi enviado ainda.
      signal: AbortSignal.timeout(TEMPO_LIMITE.iaMs),
    });

    if (!aiResponse.ok) {
      // D30/IA-1 (tech lead, 10/11): o CORPO do erro NUNCA vai para log nem para
      // a mensagem do erro (que o catch do item reloga e grava na fila). So o
      // status HTTP, o `error.type` e o request-id — o request-id basta para a
      // Anthropic achar o pedido e dizer qual campo recusou.
      const corpoDoErro = await aiResponse.text();
      let tipo = 'desconhecido';
      let requestId = aiResponse.headers.get('request-id') ?? '';
      try {
        const j = JSON.parse(corpoDoErro);
        if (typeof j?.error?.type === 'string' && /^[a-z_]{1,40}$/.test(j.error.type)) tipo = j.error.type;
        if (!requestId && typeof j?.request_id === 'string') requestId = j.request_id;
      } catch { /* corpo que nao e JSON: fica 'desconhecido' */ }
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(requestId)) requestId = 'ausente';
      const resumo = `status=${aiResponse.status} tipo=${tipo} request_id=${requestId}`;
      console.error(`[Nina] Anthropic error: ${resumo}`);

      if (aiResponse.status === 429) {
        throw new Error(`Rate limit exceeded, will retry later — ${resumo}`);
      }
      throw new Error(`AI error: ${resumo}`);
    }

    return await aiResponse.json();
  };

  let aiData = await chamarAnthropic(requestBody);

  // ==========================================================================
  // RODADA DE BUSCA NO CATALOGO (D30-min)
  // ==========================================================================
  // So roda com catalogo E com o modelo parando para pedir `buscar_produtos`.
  // Sem isso o laco nao entra e `aiData` e a resposta da chamada unica de hoje.
  //
  // TETO: MAX_BUSCAS_POR_TURNO buscas executadas e o mesmo numero de rodadas.
  // Esgotado o teto, a chamada seguinte vai com `tool_choice: none` — o modelo
  // tem que responder com o que ja tem. Pedido alem do teto recebe tool_result
  // dizendo isso, porque a API exige um tool_result para cada tool_use.
  //
  // handoff e qualificacao pedidos NUMA RODADA DE BUSCA nao sao perdidos: vao
  // para `blocosDeToolAnteriores` e entram em `contentBlocks` abaixo, onde o
  // codigo de sempre os le. Aqui recebem so o tool_result obrigatorio.
  //
  // `precosDaRodada` guarda, em centavos, todo price/price_promotional que
  // `search_products` devolveu NESTE turno — e a lista que o guard confere.
  const blocosDeToolAnteriores: any[] = [];
  const precosDaRodada = new Set<number>();
  // D13a (ajuste 2b): nomes que a busca devolveu, para o preview mostrar. So saida.
  const produtosUsados: string[] = [];
  let buscasFeitas = 0;
  let buscaFalhou = false;
  let mensagensDaRodada: any[] = conversationHistory;

  const ehBusca = (b: any) => b.type === 'tool_use' && b.name === 'buscar_produtos' && temCatalogo;
  for (let rodada = 1; temCatalogo && rodada <= MAX_BUSCAS_POR_TURNO; rodada++) {
    const blocos: any[] = Array.isArray(aiData.content) ? aiData.content : [];
    const pedidos = blocos.filter(ehBusca);
    if (aiData.stop_reason !== 'tool_use' || pedidos.length === 0) break;

    const resultados: any[] = [];
    for (const b of blocos) {
      if (b.type !== 'tool_use') continue;

      if (!ehBusca(b)) {
        blocosDeToolAnteriores.push(b);
        resultados.push({ type: 'tool_result', tool_use_id: b.id, content: 'registrado' });
        continue;
      }

      const consulta = String(b.input?.consulta ?? '').trim().slice(0, 100);
      if (!consulta || buscasFeitas >= MAX_BUSCAS_POR_TURNO) {
        resultados.push({
          type: 'tool_result', tool_use_id: b.id,
          content: consulta
            ? 'Limite de buscas deste turno atingido. Responda com o que ja tem.'
            : 'Consulta vazia: nada buscado.',
        });
        continue;
      }

      buscasFeitas++;

      // D30b: a busca nunca derruba nem prende o turno. Erro do PostgREST,
      // excecao de rede e lentidao (TEMPO_LIMITE_BUSCA_MS, o abort cancela o
      // pedido) caem no MESMO ramo: tool_result de erro, sem nova busca na
      // rodada (`buscaFalhou` -> tool_choice none), e a IA responde ao lead sem
      // catalogo. Sem o try/catch, a excecao subia ate o catch da fila e o turno
      // ia para retry, chamando a Anthropic de novo.
      let linhas: any = null;
      let erroBusca: unknown = null;
      try {
        const r = await supabase.rpc('search_products', {
          p_tenant_id: tenantId,
          p_query: consulta,
          p_limit: 8,
        }).abortSignal(AbortSignal.timeout(TEMPO_LIMITE_BUSCA_MS));
        linhas = r.data;
        erroBusca = r.error;
      } catch (excecao) {
        erroBusca = excecao instanceof Error ? { name: excecao.name, message: excecao.message } : String(excecao);
      }

      if (erroBusca) {
        buscaFalhou = true;
        console.error(
          `[Catalogo] search_products falhou (tenant ${tenantId}, conversa ${conversation.id}, ` +
          `consulta=${tamanhoNoLog(consulta)}): erro=${codigoNoLog(erroBusca)} — a IA segue sem catalogo nesta rodada.`,
        );
        resultados.push({
          type: 'tool_result', tool_use_id: b.id, is_error: true,
          content: 'Busca indisponivel agora. Diga que vai verificar com a equipe e nao cite preco.',
        });
        continue;
      }

      const lista: any[] = Array.isArray(linhas) ? linhas : [];
      for (const l of lista) {
        for (const v of [l.price, l.price_promotional]) {
          if (temValor(v)) precosDaRodada.add(Math.round(Number(v) * 100));
        }
        if (typeof l.name === 'string' && !produtosUsados.includes(l.name)) produtosUsados.push(l.name);
      }
      console.log(
        `[Catalogo] busca ${buscasFeitas}/${MAX_BUSCAS_POR_TURNO} ${tamanhoNoLog(consulta)} -> ` +
        `${lista.length} produto(s), conversa ${conversation.id}`,
      );
      resultados.push({ type: 'tool_result', tool_use_id: b.id, content: formatarResultadoBusca(consulta, lista, settings?.tenant?.is_qa === true) });
    }

    mensagensDaRodada = [
      ...mensagensDaRodada,
      { role: 'assistant', content: blocos },
      { role: 'user', content: resultados },
    ];
    const podeBuscarDeNovo = !buscaFalhou && buscasFeitas < MAX_BUSCAS_POR_TURNO && rodada < MAX_BUSCAS_POR_TURNO;
    aiData = await chamarAnthropic({
      ...requestBody,
      messages: mensagensDaRodada,
      tool_choice: { type: podeBuscarDeNovo ? 'auto' : 'none' },
    });
  }

  // ==========================================================================
  // IA-1 — SO TOOL, SEM TEXTO: DEVOLVE O tool_result E PEDE O TEXTO
  // ==========================================================================
  // Com tool oferecida o modelo pode parar em `tool_use` sem escrever nada
  // (`blocos=["thinking","tool_use"]`, Cliente E 09/11). Sem `tool_result` ele nao
  // continua, e o lead recebia: nada (so `registrar_resposta_qualificacao` ->
  // "IA devolveu resposta sem texto") ou so a pergunta cadastrada no lugar da
  // resposta (handoff bloqueado pelo guard).
  //
  // Mesmo formato do laco da busca acima: o `tool_use` vai para
  // `blocosDeToolAnteriores` (o codigo de sempre o le) e recebe "registrado".
  // NAO volta quando ha handoff: o texto desse turno e do codigo — a mensagem
  // do handoff, ou a mensagem da tool quando o guard bloqueia (`respostaDoBloqueio`)
  // — e a chamada extra seria jogada fora. Ultima volta com `tool_choice: none`.
  for (let volta = 1; volta <= MAX_VOLTAS_SEM_TEXTO; volta++) {
    const blocos: any[] = Array.isArray(aiData.content) ? aiData.content : [];
    const usos = blocos.filter((b: any) => b.type === 'tool_use');
    const temTexto = blocos.some((b: any) => b.type === 'text' && String(b.text ?? '').trim() !== '');
    if (aiData.stop_reason !== 'tool_use' || usos.length === 0 || temTexto) break;

    const todos = [...blocosDeToolAnteriores, ...usos];
    if (todos.some((b: any) => b.name === 'encerrar_para_vendedor')) break;

    blocosDeToolAnteriores.push(...usos);
    mensagensDaRodada = [
      ...mensagensDaRodada,
      { role: 'assistant', content: blocos },
      {
        role: 'user',
        content: usos.map((b: any) => ({
          type: 'tool_result', tool_use_id: b.id,
          content: b.name === 'buscar_produtos'
            ? 'Limite de buscas deste turno atingido. Responda com o que ja tem.'
            : 'registrado',
        })),
      },
    ];
    console.log(`[Nina] So tool, sem texto: volta ${volta}/${MAX_VOLTAS_SEM_TEXTO} com tool_result, conversa ${conversation.id}`);
    aiData = await chamarAnthropic({
      ...requestBody,
      messages: mensagensDaRodada,
      tool_choice: { type: volta < MAX_VOLTAS_SEM_TEXTO ? 'auto' : 'none' },
    });
  }
  // O texto do lead sai SO dos blocos `text` — pode vir partido em varios;
  // juntamos na ordem.
  //
  // O filtro de `text` e obrigatorio, nao decorativo: `tools` VOLTOU ao corpo da
  // requisicao no B16 (`tools: [HANDOFF_TOOL]`, :938), entao a resposta pode
  // conter `tool_use` e, com pensamento ligado, `thinking`. Sem o filtro, o JSON
  // da tool e o raciocinio iriam para o WhatsApp do lead.
  // (Este comentario dizia o contrario — "sem `tools` no corpo da requisicao o
  // modelo nao tem ferramenta para chamar" — descrevendo o estado do B7b, quando
  // as tools de agendamento sairam. Ficou vencido quando a tool de handoff
  // entrou.)
  //
  // `blocosDeToolAnteriores` (D30-min) so tem itens quando houve rodada de
  // busca, e so `tool_use` — o texto continua vindo SO da ultima resposta.
  const contentBlocks: any[] = [
    ...blocosDeToolAnteriores,
    ...(Array.isArray(aiData.content) ? aiData.content : []),
  ];
  let aiContent = contentBlocks
    .filter((b: any) => b.type === 'text')
    .map((b: any) => b.text || '')
    .join('');

  // e53 (§8 192): pergunta/convite repetido das ultimas mensagens da IA. ANTES do guard
  // de preco: o texto final (refeito ou nao) passa pela mesma conferencia e pelos filtros.
  // `ms` no log = o tempo que o verificador somou ao turno (Haiku + reescrita).
  // e77 (22/11): a configuracao vai junto para o Haiku julgar o lastro: o prompt da empresa
  // (sem contexto nem memoria do cliente), as regras do canal e o resultado das buscas deste
  // turno (preco do catalogo). `tok` no log = tokens de
  // entrada da chamada de perguntas; `tok_lastro` = da chamada de lastro (so quando ela roda);
  // o texto nunca vai para o log.
  const inicioDoVerificador = Date.now();
  const resultadosDasBuscas: string[] = mensagensDaRodada.slice(conversationHistory.length)
    .flatMap((m: any) => (Array.isArray(m?.content) ? m.content : []))
    .filter((b: any) => b?.type === 'tool_result' && !b.is_error && typeof b.content === 'string' && b.content !== 'registrado')
    .map((b: any) => b.content);
  const usoDoVerificador: { tokensEntrada?: number; tokensLastro?: number } = {};
  // (devolvida no fim: o chamador usa a mesma na mensagem do bloqueio de qualificacao)
  const configuracaoDoVerificador = [String(systemPrompt ?? '') + regrasDoCanal, ...resultadosDasBuscas].join('\n\n');
  const textoDoModelo = aiContent;
  const verificacao = await verificarRepeticao({
    anthropicApiUrl: ANTHROPIC_API_URL, anthropicApiKey, modeloPrincipal: aiSettings.model,
    historico: conversationHistory, daIA: entrada.daIA, nova: aiContent, ehFollowup,
    pediuHandoff: contentBlocks.some((b: any) => b.type === 'tool_use' && b.name === 'encerrar_para_vendedor'),
    configuracao: configuracaoDoVerificador,
    uso: usoDoVerificador,
  });
  aiContent = verificacao.texto;
  // Todo turno (o pulado tambem, com ms=0 do verificador): ms_modelo separa o tempo do modelo.
  console.log(`[Nina] verificador=${verificacao.desfecho}${verificacao.motivo ? ` motivo=${verificacao.motivo}` : ''} ms=${Date.now() - inicioDoVerificador}` +
    ` ms_modelo=${msModelo}` +
    `${usoDoVerificador.tokensEntrada !== undefined ? ` tok=${usoDoVerificador.tokensEntrada}` : ''}` +
    `${usoDoVerificador.tokensLastro !== undefined ? ` tok_lastro=${usoDoVerificador.tokensLastro}` : ''} conversa=${conversation.id} tenant=${tenantId}`);

  // 5o ajuste (tech lead 23/11): a pendente da qualificacao depois do verificador (`posVerificador`):
  // o modelo tenta a pendente pela 3a vez sem pedir passagem, ou a promessa de agendamento saiu e
  // nao sobrou nada util. So falas da IA contam (`daIA`, §8 218). Log so com o desfecho.
  const inicioDoPos = Date.now();
  const pos = await posVerificador({
    anthropicApiUrl: ANTHROPIC_API_URL, anthropicApiKey, modeloPrincipal: aiSettings.model,
    perguntasObrigatorias, contextoAtual: (conversation?.nina_context ?? {}) as Record<string, unknown>,
    chamadaQualificacao: contentBlocks.find((b: any) => b.type === 'tool_use' && b.name === 'registrar_resposta_qualificacao'),
    pediuHandoff: contentBlocks.some((b: any) => b.type === 'tool_use' && b.name === 'encerrar_para_vendedor'),
    ehFollowup,
    falasDaIA: conversationHistory.filter((m: any, i: number) => m.role === 'assistant' && (entrada.daIA ? entrada.daIA[i] === true : true))
      .map((m: any) => textoDe(m.content)),
    textoDoModelo, texto: aiContent, semResto: verificacao.semResto, reescreveu: verificacao.desfecho.startsWith('refez'),
  });
  aiContent = pos.texto;
  const qualificacaoDoCodigo = pos.qualificacao;
  if (pos.desfecho) console.log(`[Nina] pendente_do_codigo=${pos.desfecho} ms=${Date.now() - inicioDoPos} conversa=${conversation.id} tenant=${tenantId}`);

  // GUARD invented_product (D30-min, BACKEND §5.3) — so com catalogo.
  // Todo "R$ <valor>" da resposta precisa ser um price/price_promotional que
  // `search_products` devolveu NESTE turno. Senao a resposta inteira vira o
  // texto fixo E o handoff da rodada e cancelado (D30b, `handoffCall` abaixo):
  // o texto fixo devolve a vez ao lead (13/11; antes prometia "vou verificar e
  // te retorno"), entao a conversa fica com
  // a Nina. Fica de fora: nome de produto inventado sem preco,
  // preco sem "R$", desconto/parcela/total (estes DISPARAM o guard: falso
  // positivo aceito, o bloco <catalogo> manda nao calcular).
  //
  // Roda ANTES do guard de qualificacao de proposito: se o handoff for
  // bloqueado, a pergunta pendente e anexada ao texto ja conferido.
  // Registro: o log da rodada e, desde a D30, uma linha em
  // `nina_stage_decision_log` (`invented_product`), gravada mais abaixo.
  const respostaOriginalIA = aiContent;
  // 17/11: a mensagem do bloqueio (`respostaDoBloqueio`) tambem e texto do modelo
  // que pode ir ao lead; passa pela mesma conferencia de preco.
  const handoffDaResposta = contentBlocks.find(
    (b: any) => b.type === 'tool_use' && b.name === 'encerrar_para_vendedor'
  );
  const textoDoBloqueio = respostaDoBloqueio(handoffDaResposta);
  const guardProdutoDisparou = temCatalogo && (
    (!!aiContent && precoInventado(aiContent, precosDaRodada)) ||
    (!!textoDoBloqueio && precoInventado(textoDoBloqueio, precosDaRodada))
  );
  if (guardProdutoDisparou) {
    console.warn(
      `[Guard] invented_product — resposta trocada pelo texto fixo. conversa=${conversation.id}, ` +
      `tenant=${tenantId}, buscas=${buscasFeitas}, ` +
      `citados=${JSON.stringify(centavosCitados(aiContent))}, ` +
      `permitidos=${JSON.stringify([...precosDaRodada])}`,
    );
    aiContent = TEXTO_GUARD_PRODUTO;
  }

  // B16 — o sinal de handoff. Le OUTRO tipo de bloco da MESMA resposta: o filtro
  // de `text` acima nao muda, e `aiContent` continua sendo exatamente o que era
  // antes desta linha existir. E por isso que a tool foi escolhida no lugar de um
  // contrato JSON — nada no caminho da mensagem precisou ser reescrito.
  //
  // `.find` e nao `.some`: o `motivo` vai para o log. Comparo tambem o `name`
  // porque um dia pode haver uma segunda tool aqui, e um `type === 'tool_use'`
  // solto viraria handoff silencioso na primeira vez que isso acontecesse.
  //
  // Guard invented_product disparado = sem handoff nesta rodada (D30b). E aqui,
  // e nao em `encerrarParaVendedor`, porque este e o unico ponto lido pelos tres
  // consumidores (qualificacao, decisao e UPDATE de status): todos veem "o
  // modelo nao pediu handoff", e a pergunta pendente nao e anexada ao texto fixo.
  const handoffPedido = handoffDaResposta;
  if (guardProdutoDisparou && handoffPedido) {
    console.warn(
      `[Guard] invented_product — handoff da rodada CANCELADO, conversa segue com a Nina. ` +
      `conversa=${conversation.id}, motivo do modelo=${tamanhoNoLog(String(handoffPedido.input?.motivo ?? '').slice(0, 200))}`,
    );
  }
  const handoffCall = guardProdutoDisparou ? undefined : handoffPedido;
  const handoffMotivo: string = String(handoffCall?.input?.motivo ?? '').slice(0, 200);
  const pedidoHumano = handoffCall?.input?.pedido_humano === true;

  return {
    clientMemory,
    perguntasObrigatorias,
    qualificacaoAtivada,
    nomeDoAgente,
    nomeDaEmpresa,
    precisaApresentar,
    aiSettings,
    aiData,
    precosDaRodada,
    buscasFeitas,
    contentBlocks,
    aiContent,
    respostaOriginalIA,
    verificador: verificacao.desfecho,
    configuracaoDoVerificador,
    // 6o ajuste: guard de produto disparado = o texto fixo vai e nada do codigo forca passagem
    // (o guard ja cancela o handoff da rodada; sem isto a passagem do codigo voltava por fora)
    qualificacaoDoCodigo: guardProdutoDisparou ? SEM_QUALIFICACAO_DO_CODIGO : qualificacaoDoCodigo,
    guardProdutoDisparou,
    handoffPedido,
    handoffCall,
    handoffMotivo,
    pedidoHumano,
    produtosUsados,
  };
}

// ============================================================================
// e86 (24/11, Pessoa A): A MENSAGEM DE PASSAGEM ADAPTADA A CONVERSA
// ============================================================================
// A IA faz a pre-qualificacao a qualquer hora e, terminada, passa para a vendedora com uma ultima
// mensagem escrita por ela: a BASE e o texto gravado de hoje (`handoff_message` da empresa com os
// placeholders trocados, ou a frase padrao, mais o aviso de retorno fora do expediente), moldada ao
// que foi conversado, numa bolha so. Antes de enviar, o codigo confere (nome, horario, promessa,
// preco, prazo, agendamento, pergunta). Falha na conferencia, erro ou demora: vai a BASE, igual a
// hoje. Orquestrador e agent-preview usam as mesmas funcoes.

// O PROXIMO HORARIO EM TEXTO, NA FORMA CURTA — a do `{proximo_horario}` da `handoff_message`.
// Movida do nina-orchestrator (sessao B, 24/11, "hoje/amanha"; o corpo e o mesmo) para o
// agent-preview montar a mesma passagem; o orquestrador a re-exporta. `null` = dentro do expediente.
// "hoje" / "amanha" / dia da semana: o dia do slot comparado com o dia de AGORA, os dois no fuso do
// tenant (`tenantNow`), nunca no do servidor. A conta e entre datas de parede, nao timestamps.
export function textoDoProximoHorario(
  slot: ReturnType<typeof nextBusinessSlot>,
  // deno-lint-ignore no-explicit-any
  settings: any,
  agora: Date = new Date(),
): string {
  if (!slot) return 'em breve';
  const hoje = Date.parse(`${tenantNow(settings, agora).isoDate}T00:00:00Z`);
  const diaDoSlot = Date.parse(`${tenantNow(settings, slot.at).isoDate}T00:00:00Z`);
  const dias = Math.round((diaDoSlot - hoje) / 86_400_000);
  if (dias === 0) return `hoje às ${slot.time}`;
  if (dias === 1) return `amanhã às ${slot.time}`;
  return `${slot.weekday} às ${slot.time}`;
}

// A BASE: o texto que o orquestrador mandava ate o e86, byte a byte (a RESERVA quando a passagem falha).
// `handoff_message` do tenant com `{nome_atendente}` e `{proximo_horario}` (troca literal), ou a
// frase padrao; fora do expediente, e sem `{proximo_horario}` no texto do tenant, o aviso de
// retorno vai como segundo paragrafo (o horario do DIA do slot, nao um par fixo).
// `padrao` (e86, decisao da Pessoa A 24/11): o TEXTO PADRAO que a passagem tem que trazer inteiro —
// o mesmo texto com nome e horario trocados, numa linha so; fora do expediente, sem
// `{proximo_horario}` no texto do tenant, mais "Nossa equipe volta hoje/amanha as HH:MM.".
export const NOME_GENERICO_DA_PASSAGEM = 'um consultor da nossa equipe';
export function baseDaPassagem(p: {
  handoffMessage: unknown; nome: string | null; slot: ReturnType<typeof nextBusinessSlot>;
  // deno-lint-ignore no-explicit-any
  settings: any; diasAbertos: number[]; agora?: Date;
}): { texto: string; padrao: string; doTenant: boolean } {
  const modeloDoTenant = typeof p.handoffMessage === 'string' ? p.handoffMessage.trim() : '';
  const nomeParaOTexto = p.nome ?? NOME_GENERICO_DA_PASSAGEM;
  const proximoHorarioTexto = textoDoProximoHorario(p.slot, p.settings, p.agora);
  const modeloTrazHorario = modeloDoTenant.includes('{proximo_horario}');
  const trocado = modeloDoTenant
    ? modeloDoTenant.split('{nome_atendente}').join(nomeParaOTexto).split('{proximo_horario}').join(proximoHorarioTexto)
    : p.nome
      ? `Vou te passar para ${p.nome}, que vai continuar com você a partir daqui.`
      : `Vou te passar para um consultor da nossa equipe, que vai continuar com você a partir daqui.`;
  let texto = trocado;
  if (p.slot && !modeloTrazHorario) {
    texto += `\n\nNosso atendimento funciona ${formatBusinessDays(p.diasAbertos)}. ` +
      `Você será atendido a partir de ${p.slot.weekday} às ${p.slot.time} ` +
      `(nesse dia atendemos até às ${p.slot.closesAt}).`;
  }
  const umaLinha = trocado.replace(/\s*\n+\s*/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
  const padrao = p.slot && !modeloTrazHorario ? `${umaLinha} Nossa equipe volta ${proximoHorarioTexto}.` : umaLinha;
  return { texto, padrao, doTenant: !!modeloDoTenant };
}

// Limite da chamada (tech lead 24/11): passou de 5 s, vai a base.
export const TEMPO_PASSAGEM_MS = 5_000;
// A IA escreve SO a frase curta que vem antes do texto padrao; o codigo monta "frase + texto padrao".
export function pedidoDaPassagem(modelo: string, p: { padrao: string; falasDoCliente: string[] }) {
  return {
    model: modelo,
    max_tokens: 80,
    thinking: { type: 'disabled' },
    output_config: { effort: 'low' },
    messages: [{
      role: 'user',
      content:
        `<mensagem_base>\n${p.padrao}\n</mensagem_base>\n\n` +
        `<o_que_o_cliente_disse>\n${p.falasDoCliente.join('\n')}\n</o_que_o_cliente_disse>\n\n` +
        `A mensagem base e a ultima mensagem do atendimento pelo WhatsApp e vai exatamente como esta. Escreva ` +
        `UMA frase curta (ate 10 palavras) para vir ANTES dela, ligada ao que o cliente disse, no tom da mensagem ` +
        `base (exemplo: "Que alegria, parabens pelo casamento! ✨"). Sem pergunta, numero, horario, dia, prazo, ` +
        `preco, desconto, promessa, agendamento ou nome de pessoa. Nao resuma o caso do cliente nem repita os ` +
        `detalhes que ele contou. Se nao houver frase boa, responda so com "-". Responda so com a frase.`,
    }],
  };
}

// A conferencia (decisao da Pessoa A 24/11): o texto padrao tem que aparecer INTEIRO e no fim; o que
// sobra antes dele e no maximo UMA frase curta sem pergunta, numero, prazo, promessa ou outro nome.
export const FRASE_CURTA_MAX_CARACTERES = 80;
export const FRASE_CURTA_MAX_PALAVRAS = 12;
export type MotivoDaPassagem = 'vazia' | 'padrao' | 'frases' | 'longa' | 'pergunta' | 'numero' | 'prazo' |
  'agendamento' | 'promessa' | 'outro_nome';
const PALAVRAS_DE_TEMPO = /(^|[^\p{L}\d])(hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo|minutos?|horas?|horario|em breve|logo mais|ja ja|daqui a)([^\p{L}\d]|$)/u;
const PALAVRAS_DE_PROMESSA = /(^|[^\p{L}])(desconto\p{L}*|promoc\p{L}*|parcel\p{L}*|frete|gratis|garanti\p{L}*|disponivel|disponibilidade|estoque|preco\p{L}*|valor\p{L}*|condic\p{L}*|reserv\p{L}*|vou te passar|ja te passo|vai te atender|te retorn\p{L}*)([^\p{L}]|$)/u;
const NOMES_COMUNS = new Set(['whatsapp', 'instagram', 'pix', 'direct']);
export function conferirPassagem(texto: string, p: { padrao: string; nomesPermitidos: string[] }): MotivoDaPassagem | null {
  const t = texto.replace(/\s+/g, ' ').trim();
  if (!t) return 'vazia';
  const padrao = p.padrao.replace(/\s+/g, ' ').trim();
  if (!t.endsWith(padrao)) return 'padrao';
  const antes = t.slice(0, t.length - padrao.length).trim();
  if (!antes) return null;
  const sa = semAcento(antes);
  // um emoji solto depois do ponto ("... casamento! ✨") nao e outra frase
  if (frasesDe(antes).filter((f) => /\p{L}/u.test(f)).length > 1) return 'frases';
  if (antes.length > FRASE_CURTA_MAX_CARACTERES || antes.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length > FRASE_CURTA_MAX_PALAVRAS) return 'longa';
  if (antes.includes('?')) return 'pergunta';
  if (/\d/.test(antes)) return 'numero';
  if (prometeAgendar(antes, t)) return 'agendamento';
  if (PALAVRAS_DE_TEMPO.test(sa)) return 'prazo';
  if (PALAVRAS_DE_PROMESSA.test(sa) || prometePassar(antes)) return 'promessa';
  // nome proprio = palavra com maiuscula que nao abre a frase; so o agente e a empresa podem aparecer
  const permitidas = new Set(p.nomesPermitidos.join(' ').split(/[^\p{L}]+/u).filter(Boolean).map((w) => semAcento(w)));
  if ([...antes.matchAll(/(?<=\s)(\p{Lu}[\p{L}]+)/gu)].some((m) => !permitidas.has(semAcento(m[1])) && !NOMES_COMUNS.has(semAcento(m[1])))) return 'outro_nome';
  return null;
}

export type DesfechoDaPassagem = 'moldada' | 'base_sem_frase' | 'base_falha' | 'base_tempo' | `base_${MotivoDaPassagem}`;
export async function mensagemDePassagem(p: {
  anthropicApiUrl: string; anthropicApiKey: string; modeloPrincipal: string;
  // base = a reserva (o texto de hoje); padrao = o texto padrao que a passagem traz inteiro
  base: string; padrao: string;
  historico: { role: string; content: unknown }[]; nomesPermitidos: string[];
}): Promise<{ texto: string; desfecho: DesfechoDaPassagem }> {
  const falasDoCliente = p.historico.filter((m) => m.role === 'user').slice(-6).map((m) => textoDe(m.content).slice(0, 300));
  let frase = '';
  try {
    const j = await chamarModeloCurto(p.anthropicApiUrl, p.anthropicApiKey,
      pedidoDaPassagem(p.modeloPrincipal, { padrao: p.padrao, falasDoCliente }), TEMPO_PASSAGEM_MS);
    frase = textoDaResposta(j);
  } catch (e) {
    return { texto: p.base, desfecho: e instanceof Error && e.name === 'TimeoutError' ? 'base_tempo' : 'base_falha' };
  }
  // UMA BOLHA: quebra de linha vira espaco (a divisao em mensagens e por "\n\n").
  frase = semTravessao(frase.replace(/^["“]|["”]$/g, '').replace(/\s+/g, ' ').trim());
  if (!frase || /^[-–—.]+$/.test(frase)) return { texto: p.base, desfecho: 'base_sem_frase' };
  const texto = `${frase} ${p.padrao.replace(/\s+/g, ' ').trim()}`;
  const motivo = conferirPassagem(texto, { padrao: p.padrao, nomesPermitidos: p.nomesPermitidos });
  return motivo ? { texto: p.base, desfecho: `base_${motivo}` } : { texto, desfecho: 'moldada' };
}
