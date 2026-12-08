// Mensagem enviada pelo PROPRIO celular da empresa (`fromMe`, Evolution) — 11/11.
//
// Antes era descartada: a equipe respondia pelo celular e o Nexo nao mostrava a resposta
// (Cliente A: 117 descartadas em 1 dia). Agora entra como mensagem HUMANA enviada
// (`from_type 'human'`, `status 'sent'`), SEM fila, SEM grouper, SEM IA.
//
// ECO DO PROPRIO NEXO: o que o Nexo envia tambem volta como `fromMe`.
//  - id ja gravado pelo sender → o INSERT cai no unico por empresa
//    `(tenant_id, whatsapp_message_id)` → 23505 → duplicata;
//  - CORRIDA com o whatsapp-sender (o eco chega antes de o sender gravar o id):
//    * mensagem da tela (humano) na mesma conversa, ultimos 30 s, mesmo texto (ou a
//      mesma midia) e SEM id → casa com ela: grava o id, nao insere;
//    * item da IA ainda na `send_queue` (processing/completed nos ultimos 30 s, sem
//      linha em messages, mesmo texto) → nao grava nada: o sender insere com este id.
// HANDOFF: mensagem REAL do celular numa conversa com a IA (`status 'nina'`) → a conversa
// vira humana pelo MESMO UPDATE do handoff do orquestrador (`status` + `handoff_origin`
// juntos; o gatilho `mark_conversation_handoff` carimba `handoff_at`).
//
// Roda com service_role: toda leitura e escrita leva o `tenant_id` da empresa do numero.

import { respostaDaMensagem } from './resposta.ts';
import { buscarBytesDaMidia } from '../_shared/midia-recebida.ts';
import { transcreverAudio } from '../_shared/transcricao.ts';
import { COLUNAS_DO_PROVEDOR, providerFromSettings } from '../_shared/whatsapp-provider.ts';
import { rawSemBase64 } from './midia-sem-base64.ts';
import { assumirComIaDesligada } from '../message-grouper/ia-desligada.ts';

export const JANELA_DO_ECO_MS = 30_000;
const MIDIAS = ['image', 'audio', 'video', 'document'];

export type DesfechoCelular = 'gravada' | 'casou_com_envio_do_nexo' | 'eco_da_ia' | 'duplicata' | 'erro';
type Mensagem = {
  externalMessageId: string; content: string; type: string; timestamp: number;
  mediaMimeType: string | null; raw: unknown;
};

const texto = (v: unknown) => String(v ?? '').trim();

// deno-lint-ignore no-explicit-any
export async function gravarDoCelular(sb: any, a: {
  m: Mensagem; tenantId: string; ownerId: string | null; conversationId: string; agora?: number;
}): Promise<{ desfecho: DesfechoCelular; codigo?: string; linha?: Record<string, unknown> }> {
  const desde = new Date((a.agora ?? Date.now()) - JANELA_DO_ECO_MS).toISOString();
  const midia = MIDIAS.includes(a.m.type) ? a.m.type : null;
  const mesmoConteudo = (conteudo: unknown, tipo: unknown) =>
    texto(conteudo) === texto(a.m.content) || (midia !== null && tipo === midia);

  // 1. Eco de mensagem da TELA (humano) que o sender ainda nao marcou com o id.
  const { data: daTela, error: e1 } = await sb.from('messages')
    .select('id, content, media_type')
    .eq('tenant_id', a.tenantId)
    .eq('conversation_id', a.conversationId)
    .in('from_type', ['human', 'nina'])
    .is('whatsapp_message_id', null)
    .gte('created_at', desde)
    .order('created_at', { ascending: false })
    .limit(5);
  if (e1) return { desfecho: 'erro', codigo: String(e1.code ?? 'leitura') };
  // deno-lint-ignore no-explicit-any
  const alvo = (daTela ?? []).find((c: any) => mesmoConteudo(c.content, c.media_type));
  if (alvo) {
    const { data: casou, error } = await sb.from('messages')
      .update({ whatsapp_message_id: a.m.externalMessageId })
      .eq('id', alvo.id)
      .eq('tenant_id', a.tenantId)
      .is('whatsapp_message_id', null)
      .select('id');
    if (error?.code === '23505') return { desfecho: 'duplicata' };
    if (error) return { desfecho: 'erro', codigo: String(error.code ?? 'casar') };
    if ((casou ?? []).length > 0) return { desfecho: 'casou_com_envio_do_nexo' };
  }

  // 2. Eco de mensagem da IA ainda na send_queue (o sender vai inserir com este id).
  const { data: fila, error: e2 } = await sb.from('send_queue')
    .select('id, content, message_type')
    .eq('tenant_id', a.tenantId)
    .eq('conversation_id', a.conversationId)
    .is('message_id', null)
    .in('status', ['processing', 'completed'])
    .gte('updated_at', desde)
    .limit(5);
  if (e2) return { desfecho: 'erro', codigo: String(e2.code ?? 'fila') };
  // deno-lint-ignore no-explicit-any
  if ((fila ?? []).some((f: any) => mesmoConteudo(f.content, f.message_type))) return { desfecho: 'eco_da_ia' };

  // 3. Mensagem REAL do celular: humana, enviada, sem fila nem IA. Marcada: a mesma
  // regra da mensagem do lead (`resposta.ts`); a busca falhar nao impede o INSERT.
  const resposta = await respostaDaMensagem(sb, a.tenantId, a.m.raw);
  const { data: linha, error: e3 } = await sb.from('messages').insert({
    conversation_id: a.conversationId,
    whatsapp_message_id: a.m.externalMessageId,
    content: a.m.content,
    type: a.m.type,
    from_type: 'human',
    status: 'sent',
    media_type: midia,
    user_id: a.ownerId,
    tenant_id: a.tenantId,
    sent_at: new Date(a.m.timestamp * 1000).toISOString(),
    ...(resposta?.replyToId ? { reply_to_id: resposta.replyToId } : {}),
    metadata: {
      // e63: sem o binario (`midia-sem-base64.ts`): video grande estourava o tempo do INSERT.
      provider: 'evolution', origem: 'celular', media_url: null, mime_type: a.m.mediaMimeType, raw: rawSemBase64(a.m.raw),
      ...(resposta?.respostaA ? { resposta_a: resposta.respostaA } : {}),
    },
  }).select().single();
  if (e3?.code === '23505') return { desfecho: 'duplicata' };
  if (e3 || !linha) return { desfecho: 'erro', codigo: String(e3?.code ?? 'insert') };

  // 4. Handoff: so a conversa que estava com a IA.
  const { error: e4 } = await sb.from('conversations')
    .update({ status: 'human', handoff_origin: 'human' })
    .eq('id', a.conversationId)
    .eq('tenant_id', a.tenantId)
    .eq('status', 'nina');
  if (e4) return { desfecho: 'gravada', codigo: `handoff_${e4.code ?? 'erro'}`, linha };

  // 5. e66 (19/11): conversa que a loja comeca pelo celular nasce sem responsavel e nunca passa
  // pela IA nem pelo grouper (nao ha mensagem do lead). Sem responsavel → a MESMA regra do
  // rodizio da IA desligada (`assumirComIaDesligada`: `atribuir_vendedor`, que tambem da dono ao
  // negocio sem dono). Conversa que ja tem responsavel nao muda. Falha aqui nao derruba a
  // mensagem, que ja esta gravada (como o handoff acima).
  try {
    const { data: conv, error: e5 } = await sb.from('conversations')
      .select('id, tenant_id, contact_id, status, assigned_user_id')
      .eq('id', a.conversationId)
      .eq('tenant_id', a.tenantId)
      .maybeSingle();
    if (e5) return { desfecho: 'gravada', codigo: `responsavel_${e5.code ?? 'erro'}`, linha };
    if (conv && !conv.assigned_user_id) await assumirComIaDesligada(sb, conv);
  } catch (erro) {
    return { desfecho: 'gravada', codigo: `responsavel_${(erro as { code?: string })?.code ?? 'erro'}`, linha };
  }
  return { desfecho: 'gravada', linha };
}

// ÁUDIO DO CELULAR (e35, 18/11): o áudio que a equipe manda pelo celular entrava com o texto de
// entrada "[áudio - processando transcrição...]" e ficava assim para sempre (Cliente A: 231 em
// 30 dias): a transcrição do áudio do CONTATO acontece no message-grouper, e esta mensagem não
// passa por ele (nem deve: o grouper junta com as mensagens do lead e aciona a IA). Aqui o áudio
// passa pela MESMA transcrição — os mesmos bytes (`buscarBytesDaMidia`) e o mesmo STT
// (`transcreverAudio`) —, grava o texto só na própria linha e NÃO toca fila, conversa nem IA.
// Só troca o texto de entrada (outra escrita no meio vence). Nunca lança; o log leva só códigos.
export const AUDIO_ENTRADA = '[áudio - processando transcrição...]';
export const AUDIO_EQUIPE_SEM_STT = '[áudio enviado pela equipe — transcrição de áudio não está configurada neste ambiente]';
export const AUDIO_EQUIPE_FALHA = '[áudio enviado pela equipe — falha ao transcrever; motivo no log do evolution-webhook]';
export type DesfechoAudio = 'nao_e_audio' | 'transcrito' | 'sem_bytes' | 'sem_secret' | 'falhou' | 'erro_ao_gravar';

// deno-lint-ignore no-explicit-any
export async function transcreverAudioDoCelular(sb: any, linha: any, messageData: unknown): Promise<DesfechoAudio> {
  if (linha?.type !== 'audio' || linha?.content !== AUDIO_ENTRADA) return 'nao_e_audio';
  const log = (etapa: string, detalhe?: string) =>
    console.log(`[evolution-webhook] audio_do_celular ${JSON.stringify({ tenant_id: linha.tenant_id, message_id: linha.id, etapa, detalhe: detalhe ?? null })}`);
  try {
    // Provider só se o base64 não vier no payload: das settings da EMPRESA DA LINHA.
    let provider: unknown = null;
    const obterProvider = async () => {
      if (provider) return provider;
      const { data: settings, error } = await sb.from('nina_settings').select(COLUNAS_DO_PROVEDOR).eq('tenant_id', linha.tenant_id).maybeSingle();
      if (error || !settings) return null;
      try { provider = providerFromSettings(settings); } catch { provider = null; }
      return provider;
    };
    const { bytes, origem } = await buscarBytesDaMidia(messageData, linha, obterProvider);
    let content: string;
    let desfecho: DesfechoAudio;
    if (!bytes || bytes.byteLength === 0) {
      content = AUDIO_EQUIPE_FALHA; desfecho = 'sem_bytes';
      log('sem_bytes', origem);
    } else {
      const r = await transcreverAudio(bytes, linha.metadata?.mime_type ?? null);
      if (r.texto !== null) { content = r.texto; desfecho = 'transcrito'; }
      else if (r.etapa === 'sem_secret') { content = AUDIO_EQUIPE_SEM_STT; desfecho = 'sem_secret'; }
      else { content = AUDIO_EQUIPE_FALHA; desfecho = 'falhou'; }
      log(desfecho, r.etapa ?? `caracteres ${r.texto?.length ?? 0}`);
    }
    const { error } = await sb.from('messages')
      .update({ content })
      .eq('id', linha.id)
      .eq('tenant_id', linha.tenant_id)
      .eq('content', AUDIO_ENTRADA);
    if (error) { log('erro_ao_gravar', String(error.code ?? 'update')); return 'erro_ao_gravar'; }
    return desfecho;
  } catch (e) {
    log('erro_ao_gravar', e instanceof Error ? e.name : 'erro');
    return 'erro_ao_gravar';
  }
}
