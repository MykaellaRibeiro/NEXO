// e87 (25/11) · MENSAGEM ATRASADA na Evolution.
//
// Atrasada = a hora da mensagem (`messageTimestamp`) tem mais de 1 h antes de agora,
// a hora em que ela e processada (na chegada ou na nova tentativa do cron). Regras da
// Pessoa A, obrigatorias:
//   - atrasada NUNCA cria contato: o contato e procurado em todas as formas do mesmo
//     telefone (com/sem 55, +, nono digito); nao achou (ou achou mais de um) -> parada;
//   - atrasada nao mexe no contato (nome, origem, ultima atividade);
//   - atrasada de conversa encerrada (negocio mais recente Ganho/Perdido, ou contato sem
//     conversa ativa) so entra no historico: sem IA, sem fila, sem subir a conversa;
//   - atrasada nunca cria conversa.
// "Recuperacao" (script da Cliente A, busca do LID) e sempre atrasada — PRs seguintes.
//
// Roda com service_role (bypassa RLS): toda leitura leva o `tenant_id` da empresa.
import { formasDoTelefoneBR } from '../_shared/telefone.ts';
import { lerConversaAtiva } from '../_shared/conversa-ativa.ts';
import { bytesDoBase64, LIMITE_RESERVA_BASE64_BYTES, rawSemBase64 } from './midia-sem-base64.ts';

export const ATRASO_MS = 60 * 60 * 1000;

/** `timestampSeg` e o `messageTimestamp` da Evolution (segundos). */
export function ehAtrasada(timestampSeg: number, agoraMs: number): boolean {
  return agoraMs - timestampSeg * 1000 > ATRASO_MS;
}

/**
 * O que vai para `webhook_events.corpo`: o corpo sem a `apikey` (token da instancia) e,
 * como na e63, sem o binario acima de 2 MB (o arquivo fica na Evolution pelo key.id).
 */
// deno-lint-ignore no-explicit-any
export function corpoParaGuardar(body: any): unknown {
  const { apikey: _apikey, ...resto } = body ?? {};
  const data = resto.data;
  const b64 = typeof data?.message?.base64 === 'string' ? data.message.base64
    : typeof data?.base64 === 'string' ? data.base64 : '';
  if (b64 && bytesDoBase64(b64) > LIMITE_RESERVA_BASE64_BYTES) return { ...resto, data: rawSemBase64(data) };
  return resto;
}

// deno-lint-ignore no-explicit-any
type Cliente = any;
// deno-lint-ignore no-explicit-any
type Linha = any;

export type ContatoDaAtrasada = { contato: Linha } | { parado: 'atrasada_sem_contato' | 'atrasada_contato_ambiguo' } | { erro: string };

/** Contato DESTA empresa pelo telefone em qualquer forma; a forma canonica ganha. Nunca cria. */
export async function contatoDaAtrasada(sb: Cliente, tenantId: string, telefone: string): Promise<ContatoDaAtrasada> {
  const { data, error } = await sb.from('contacts')
    .select('*')
    .eq('tenant_id', tenantId)
    .in('phone_number', formasDoTelefoneBR(telefone))
    .is('deleted_at', null);
  if (error) return { erro: String(error.code ?? 'erro') };
  const linhas: Linha[] = Array.isArray(data) ? data : [];
  const exato = linhas.find((c) => c.phone_number === telefone);
  if (exato) return { contato: exato };
  if (linhas.length === 1) return { contato: linhas[0] };
  return { parado: linhas.length === 0 ? 'atrasada_sem_contato' : 'atrasada_contato_ambiguo' };
}

export type DestinoDaAtrasada =
  | { conversa: Linha; soHistorico: boolean }
  | { parado: 'atrasada_sem_conversa' }
  | { erro: string };

/**
 * Conversa ativa com o negocio mais recente aberto (ou sem negocio): fluxo normal.
 * Ativa com negocio Ganho/Perdido, ou sem conversa ativa (a mais recente): so historico.
 * Negocio mais recente = a regra da `estado_dos_negocios_dos_contatos` (20261122140000).
 */
export async function destinoDaAtrasada(sb: Cliente, tenantId: string, contactId: string): Promise<DestinoDaAtrasada> {
  const ativa = await lerConversaAtiva(sb, tenantId, contactId);
  if (ativa.codigo) return { erro: ativa.codigo };
  if (ativa.conversa) {
    const { data, error } = await sb.from('deals')
      .select('won_at, lost_at')
      .eq('tenant_id', tenantId)
      .eq('contact_id', contactId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(1);
    if (error) return { erro: String(error.code ?? 'erro') };
    const negocio = Array.isArray(data) ? data[0] : null;
    return { conversa: ativa.conversa, soHistorico: Boolean(negocio?.won_at || negocio?.lost_at) };
  }
  const { data, error } = await sb.from('conversations')
    .select('*')
    .eq('tenant_id', tenantId)
    .eq('contact_id', contactId)
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) return { erro: String(error.code ?? 'erro') };
  const ultima = Array.isArray(data) ? data[0] : null;
  return ultima ? { conversa: ultima, soHistorico: true } : { parado: 'atrasada_sem_conversa' };
}
