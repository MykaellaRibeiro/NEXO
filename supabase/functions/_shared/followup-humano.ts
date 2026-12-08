// FOLLOW-UP COM A VENDEDORA: o RASCUNHO (e97 parte 2, regra da Pessoa A 24/11).
//
// A conversa esta com a equipe ('human'), a vendedora falou por ultimo e o cliente sumiu. Quem
// decide QUEM e QUANDO e o followup-sweeper (passo 0c); este arquivo escreve O QUE seria enviado:
//   1. le, sempre com o tenant_id da conversa (o sweeper roda com service_role, que nao tem RLS),
//      a configuracao da empresa, a conversa, as ultimas 40 mensagens e o horario;
//   2. monta o prompt com o que _shared/rodada-ia.ts ja exporta (prompt da empresa, variaveis,
//      regras do canal) + o bloco de situacao (as falas da vendedora depois da ultima do cliente
//      e as regras de produto);
//   3. chama o modelo, SEM ferramentas;
//   4. passa pela MESMA conferencia do nina-orchestrator v85: `verificarRepeticao` (pergunta
//      repetida, mais de uma pergunta, afirmacao sem lastro na configuracao, palavra de outro
//      idioma) e a trava de preco (`precoInventado`), mais as regras desta mensagem que o codigo
//      confere (no maximo 1 pergunta, nao diz que e IA, nao promete passar nem marcar horario);
//   5. grava em `followup_humano_rascunhos` (texto + desfecho). MODO OBSERVACAO: nada e enviado,
//      nada entra na send_queue nem na nina_processing_queue, a conversa nao muda.
//
// O nina-orchestrator NAO e usado: ele sai quando a conversa nao e 'nina' (index.ts:510), e
// isso fica assim (decisao do tech lead 24/11). rodada-ia.ts nao muda: so importamos.
// Log: so ids, contagens e desfecho; nunca o texto da conversa nem o do rascunho.

import {
  ANTHROPIC_MODEL,
  ANTHROPIC_VERSION,
  blocoRegrasDoCanal,
  centavosCitados,
  getDefaultSystemPrompt,
  perguntasNoTexto,
  precoInventado,
  processPromptTemplate,
  prometeAgendar,
  prometePassar,
  semCarinha,
  semTravessao,
  verificarRepeticao,
} from './rodada-ia.ts';
import { semCodigoDeRastreio } from './codigo-rastreio.ts';

/** Empresas em que o sweeper grava rascunho. Hoje so o QA id-02 (tech lead 24/11); a Cliente E
 *  entra so com o OK dele, depois de a Pessoa A aprovar os rascunhos do QA. */
export const EMPRESAS_COM_RASCUNHO: ReadonlySet<string> = new Set([
  '00000000-0000-4000-8000-000000000002', // QA
]);
/** E97-C2: no maximo N rascunhos por HORA (contados em followup_humano_rascunhos na ultima hora,
 *  com o sweeper de 15 em 15 min), e nenhuma chamada nova depois de PRAZO_MS desde o inicio do
 *  passo (o sweeper ainda tem o follow-up da IA para fazer). */
export const MAX_RASCUNHOS_POR_HORA = 3;
export const PRAZO_DOS_RASCUNHOS_MS = 60_000;
/** Chamada principal: curta (1 ou 2 frases). O verificador tem os limites dele. */
export const TEMPO_DO_MODELO_MS = 30_000;
export const MENSAGENS_NO_HISTORICO = 40;
export const ANTHROPIC_API_URL_PADRAO = 'https://api.anthropic.com/v1/messages';

const semAcento = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '');

/** "IA"/"I.A." so em maiusculas ("ele ia comprar" passa), e o resto sem acento e sem caixa. */
export function dizQueEIA(texto: string): boolean {
  if (/(^|[^\p{L}])(IA|I\.A\.)(?=$|[^\p{L}])/u.test(texto)) return true;
  return /(^|[^a-z])(inteligencia artificial|assistente virtual|atendente virtual|robo|robozinho|chatbot|bot|atendimento automatico|resposta automatica|mensagem automatica)(?=$|[^a-z])/
    .test(semAcento(texto.toLowerCase()));
}

const ROTULO_DA_MIDIA: Record<string, string> = {
  image: 'foto', video: 'video', audio: 'audio', document: 'arquivo', sticker: 'figurinha',
};

/** O texto de uma mensagem para o modelo: codigo de rastreio fora; midia vira um marcador. */
export function textoDaMensagem(m: { type?: string | null; content?: unknown; from_type?: string | null }): string {
  const conteudo = typeof m.content === 'string' ? semCodigoDeRastreio(m.content).trim() : '';
  const tipo = String(m.type ?? 'text');
  if (tipo === 'text') return conteudo || (m.from_type === 'user' ? 'Oi' : '');
  const rotulo = ROTULO_DA_MIDIA[tipo] ?? 'midia';
  const quem = m.from_type === 'user' ? 'o cliente' : 'a vendedora';
  return `[${quem} enviou ${rotulo === 'foto' || rotulo === 'figurinha' ? 'uma' : 'um'} ${rotulo}]${conteudo ? ` ${conteudo}` : ''}`;
}

export interface Historico {
  historico: { role: 'user' | 'assistant'; content: string }[];
  daIA: boolean[];
  falasDaVendedora: string[];
  falasDoCliente: string;
}

/** As mensagens (em ordem do mais antigo) viram o historico do modelo, que precisa comecar e
 *  terminar no cliente (como no orquestrador), e as falas da equipe DEPOIS da ultima do cliente,
 *  que vao no bloco de situacao. `null` = nenhuma fala do cliente. */
export function montarHistorico(mensagens: { type?: string | null; content?: unknown; from_type?: string | null }[]): Historico | null {
  const linhas = mensagens
    .map((m) => ({ role: (m.from_type === 'user' ? 'user' : 'assistant') as 'user' | 'assistant', content: textoDaMensagem(m), daIA: m.from_type === 'nina', from: m.from_type }))
    .filter((l) => l.content !== '');
  const primeira = linhas.findIndex((l) => l.role === 'user');
  let ultima = -1;
  for (let i = linhas.length - 1; i >= 0; i--) if (linhas[i].role === 'user') { ultima = i; break; }
  if (primeira === -1 || ultima === -1) return null;
  const corpo = linhas.slice(primeira, ultima + 1);
  return {
    historico: corpo.map((l) => ({ role: l.role, content: l.content })),
    daIA: corpo.map((l) => l.daIA),
    falasDaVendedora: linhas.slice(ultima + 1).filter((l) => l.from === 'human').map((l) => l.content),
    falasDoCliente: corpo.filter((l) => l.role === 'user').map((l) => l.content).join('\n'),
  };
}

export function blocoDaSituacao(p: { falasDaVendedora: string[]; horas: number; tentativa: number }): string {
  const falas = p.falasDaVendedora.length ? p.falasDaVendedora.join('\n') : '(sem texto)';
  return `\n\n<situacao_deste_turno>\n` +
    `A conversa esta com a equipe da empresa. A ultima mensagem foi da vendedora, ha cerca de ${p.horas} horas, ` +
    `e o cliente nao respondeu. Esta e a retomada ${p.tentativa} de 2.\n` +
    `O que a vendedora escreveu depois da ultima mensagem do cliente:\n"""\n${falas}\n"""\n` +
    `Escreva a proxima mensagem da empresa para o cliente, continuando de onde a vendedora parou.\n\n` +
    `REGRAS DESTA MENSAGEM:\n` +
    `- Curta: uma ou duas frases, no tom da empresa e da vendedora.\n` +
    `- Continue o assunto da ultima mensagem da vendedora. Nao recomece a conversa, nao se apresente, nao diga seu nome ` +
    `e nao cumprimente como se fosse o primeiro contato.\n` +
    `- No maximo UMA pergunta.\n` +
    `- Nao cite preco, valor, prazo, desconto, frete, parcela nem condicao que nao estejam escritos na configuracao acima ` +
    `ou na conversa.\n` +
    `- Nunca diga nem de a entender que e IA, robo, assistente virtual ou atendimento automatico.\n` +
    `- Nao prometa passar para outra pessoa, nao marque horario e nao encerre ("fico a disposicao", "qualquer coisa e so ` +
    `chamar"): termine de um jeito que peca resposta.\n` +
    `- Se a vendedora mandou foto, video ou arquivo, fale do que foi enviado sem descrever o que voce nao ve.\n` +
    `</situacao_deste_turno>`;
}

/** As regras desta mensagem que o codigo confere depois da conferencia do v85. Vazio = ok. */
export function travasDoRascunho(texto: string, permitidos: Set<number>): string[] {
  const travas: string[] = [];
  if (!texto.trim()) travas.push('sem_texto');
  if (precoInventado(texto, permitidos)) travas.push('preco');
  if (perguntasNoTexto(texto) > 1) travas.push('mais_de_uma_pergunta');
  if (dizQueEIA(texto)) travas.push('diz_que_e_ia');
  if (prometePassar(texto)) travas.push('promete_passar');
  if (prometeAgendar(texto)) travas.push('promete_agendar');
  return travas;
}

export type ResultadoDoRascunho =
  | { resultado: 'gravado'; chamouModelo: true; desfecho: string }
  | { resultado: 'ja_existia'; chamouModelo: false }
  | { resultado: 'sem_fala_do_cliente'; chamouModelo: false }
  | { resultado: 'erro'; chamouModelo: boolean; codigo: string };

// deno-lint-ignore no-explicit-any
const erroDe = (e: any) => String(e?.code ?? e?.message ?? 'desconhecido').slice(0, 40);

export async function gerarRascunhoHumano(p: {
  // deno-lint-ignore no-explicit-any
  supabase: any;
  anthropicApiKey: string;
  anthropicApiUrl: string;
  tenantId: string;
  conversationId: string;
  tentativa: number;
  desde: string;
  agora: Date;
}): Promise<ResultadoDoRascunho> {
  const { supabase, tenantId, conversationId } = p;

  // Um rascunho por conversa, espera e tentativa: nao chama o modelo de novo.
  const { data: existente, error: erroExistente } = await supabase
    .from('followup_humano_rascunhos')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('conversation_id', conversationId)
    .eq('followup_humano_desde', p.desde)
    .eq('tentativa', p.tentativa)
    .maybeSingle();
  if (erroExistente) return { resultado: 'erro', chamouModelo: false, codigo: `ler_rascunho:${erroDe(erroExistente)}` };
  if (existente) return { resultado: 'ja_existia', chamouModelo: false };

  // Do contato, so o que o prompt usa (processPromptTemplate: nome, apelido, telefone; regras do canal: nome).
  const [cfg, conversa, msgs, horas] = await Promise.all([
    supabase.from('nina_settings').select('*').eq('tenant_id', tenantId).maybeSingle(),
    supabase.from('conversations').select('id, tenant_id, status, contact:contacts(name, call_name, phone_number)').eq('id', conversationId).eq('tenant_id', tenantId).maybeSingle(),
    supabase.from('messages').select('type, content, from_type, created_at')
      .eq('tenant_id', tenantId).eq('conversation_id', conversationId)
      .order('created_at', { ascending: false }).limit(MENSAGENS_NO_HISTORICO),
    supabase.from('nina_business_hours').select('weekday, opens_at, closes_at, is_closed').eq('tenant_id', tenantId).order('weekday', { ascending: true }),
  ]);
  const falha = cfg.error ?? conversa.error ?? msgs.error ?? horas.error;
  if (falha) return { resultado: 'erro', chamouModelo: false, codigo: `ler:${erroDe(falha)}` };
  if (!cfg.data || !conversa.data) return { resultado: 'erro', chamouModelo: false, codigo: 'sem_configuracao_ou_conversa' };
  // A conversa pode ter mudado desde a leitura do sweeper: so com a equipe.
  if (conversa.data.status !== 'human') return { resultado: 'erro', chamouModelo: false, codigo: 'conversa_nao_esta_com_a_equipe' };

  const h = montarHistorico([...(msgs.data ?? [])].reverse());
  if (!h) return { resultado: 'sem_fala_do_cliente', chamouModelo: false };

  const settings = cfg.data;
  const contato = conversa.data.contact ?? {};
  const promptDaEmpresa = String(settings.system_prompt_override || getDefaultSystemPrompt());
  const regrasDoCanal = blocoRegrasDoCanal(horas.data ?? null, settings.timezone || 'America/Sao_Paulo', !!(contato.name || contato.call_name));
  const horasDesde = Math.max(1, Math.round((p.agora.getTime() - new Date(p.desde).getTime()) / 3_600_000));
  const system = processPromptTemplate(promptDaEmpresa, contato, settings) + regrasDoCanal +
    blocoDaSituacao({ falasDaVendedora: h.falasDaVendedora, horas: horasDesde, tentativa: p.tentativa });

  let bruto = '';
  try {
    const r = await fetch(p.anthropicApiUrl, {
      method: 'POST',
      headers: { 'x-api-key': p.anthropicApiKey, 'anthropic-version': ANTHROPIC_VERSION, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: ANTHROPIC_MODEL, max_tokens: 4000, system, messages: h.historico, output_config: { effort: 'medium' } }),
      signal: AbortSignal.timeout(TEMPO_DO_MODELO_MS),
    });
    if (!r.ok) { await r.body?.cancel(); return { resultado: 'erro', chamouModelo: true, codigo: `modelo_http_${r.status}` }; }
    const j = await r.json();
    if (j?.stop_reason === 'refusal') return { resultado: 'erro', chamouModelo: true, codigo: 'modelo_recusou' };
    // deno-lint-ignore no-explicit-any
    bruto = (Array.isArray(j?.content) ? j.content : []).filter((b: any) => b?.type === 'text').map((b: any) => b.text ?? '').join('');
  } catch (e) {
    return { resultado: 'erro', chamouModelo: true, codigo: (e as Error)?.name === 'TimeoutError' ? 'modelo_timeout' : 'modelo_falhou' };
  }
  const textoDoModelo = semCarinha(semTravessao(semCodigoDeRastreio(bruto))).trim();

  // A MESMA conferencia do v85. ehFollowup/pediuHandoff sao parametros: aqui ela RODA.
  const verificacao = await verificarRepeticao({
    anthropicApiUrl: p.anthropicApiUrl, anthropicApiKey: p.anthropicApiKey, modeloPrincipal: ANTHROPIC_MODEL,
    historico: h.historico, daIA: h.daIA, nova: textoDoModelo, ehFollowup: false, pediuHandoff: false,
    configuracao: promptDaEmpresa + regrasDoCanal,
  });
  const texto = verificacao.texto.trim();
  // Preco permitido = o que esta na configuracao ou ja foi dito na conversa (a vendedora pode ter mandado).
  const permitidos = new Set([...centavosCitados(promptDaEmpresa), ...centavosCitados(h.historico.map((m) => m.content).join('\n')),
    ...centavosCitados(h.falasDaVendedora.join('\n'))]);
  const travas = travasDoRascunho(texto, permitidos);
  const desfecho = `${travas.length ? `bloqueado:${travas.join('+')}` : 'ok'} verificador=${verificacao.desfecho}` +
    `${verificacao.motivo ? `/${verificacao.motivo}` : ''}`;

  const { error: erroGravar } = await supabase.from('followup_humano_rascunhos').insert({
    tenant_id: tenantId, conversation_id: conversationId, tentativa: p.tentativa,
    followup_humano_desde: p.desde, texto, desfecho,
  });
  if (erroGravar) {
    if (erroGravar.code === '23505') return { resultado: 'ja_existia', chamouModelo: false };
    return { resultado: 'erro', chamouModelo: true, codigo: `gravar:${erroDe(erroGravar)}` };
  }
  return { resultado: 'gravado', chamouModelo: true, desfecho };
}
