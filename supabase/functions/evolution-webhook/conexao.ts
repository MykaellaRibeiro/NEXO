// W03 · `connection.update` da Evolution -> `nina_settings.whatsapp_connection_status`.
//
// Conta pura: recebe o `data` do evento e o que está gravado, devolve o que gravar
// (ou nada) e o motivo. Quem chama grava com o tenant e o segredo da instância.
//
// FORMATO NÃO MEDIDO no nosso servidor (a D10 parou antes do pareamento): segue o
// documentado da Evolution v2 — `data.state` ('open' | 'connecting' | 'close') e,
// no 'open', o JID do número em `data.wuid` (aceita `data.ownerJid`). Fica para o
// teste de celular conferir.
//
// Regras (decisões de 09/11/2026):
// - close      -> disconnected;
// - connecting -> connecting, mas NUNCA por cima de connected;
// - open       -> connected SÓ se o número do evento for o `whatsapp_number` já
//                 gravado (a trava `number_in_use` é da `whatsapp-connect`; número
//                 novo ou ausente fica para a tela). O webhook nunca grava número;
// - qualquer outro estado -> não grava;
// - igual ao gravado -> não grava (o trigger de aviso só olha passagem).
import { numeroDoJid } from '../_shared/evolution-connect.ts';

export type StatusConexao = 'disconnected' | 'connecting' | 'connected';
export type DecisaoConexao = { gravar: StatusConexao | null; motivo: string };

export function ehConnectionUpdate(evento: unknown): boolean {
  return typeof evento === 'string' && evento.toLowerCase().replace(/_/g, '.') === 'connection.update';
}

export function decidirEstadoDaConexao(
  data: unknown,
  gravado: { status: string | null; numero: string | null },
): DecisaoConexao {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const estado = d.state;
  let novo: StatusConexao;
  if (estado === 'close') novo = 'disconnected';
  else if (estado === 'connecting') novo = 'connecting';
  else if (estado === 'open') novo = 'connected';
  else return { gravar: null, motivo: 'estado_desconhecido' };

  if (novo === 'connecting' && gravado.status === 'connected') {
    return { gravar: null, motivo: 'connecting_sobre_connected' };
  }
  if (novo === 'connected') {
    const numero = numeroDoJid(d.wuid ?? d.ownerJid);
    if (!numero) return { gravar: null, motivo: 'open_sem_numero' };
    if (!gravado.numero || numero !== gravado.numero) return { gravar: null, motivo: 'open_numero_diferente' };
  }
  if (gravado.status === novo) return { gravar: null, motivo: 'sem_mudanca' };
  return { gravar: novo, motivo: estado };
}
