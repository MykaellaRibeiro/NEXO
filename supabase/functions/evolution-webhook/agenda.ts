// e25 (25/11): o NOME DA AGENDA do celular, pelo evento CONTACTS_UPSERT da Evolution.
//
// Conferido no código da Evolution 2.3.7 (whatsapp.baileys.service.ts): o nome salvo na agenda chega
// com `data` em LISTA (array; :809-819, contactAction.fullName / history sync). O mesmo evento com
// `data` em OBJETO ÚNICO (a cada mensagem, :1544) traz o nome do PERFIL: não serve e é descartado
// antes de qualquer leitura do banco.
//
// Cada item: { remoteJid, pushName, ... }. Vale o item com pushName que seja um nome (não vazio e não
// só número) e remoteJid @s.whatsapp.net → {telefone, nome}; ou @lid COM o número real ao lado
// (`remoteJidAlt`/`jid` @s.whatsapp.net) → {telefone, nome}; ou @lid SEM o número (a Evolution descarta
// o pnJid) → {lid, nome}, na forma canônica `dígitos@lid` de contacts.whatsapp_lid (_shared/lid.ts). Grava pela RPC `gravar_nomes_da_agenda` (service_role, filtro por
// tenant_id, nunca cria contato, nunca toca em name/call_name), em lotes de LOTE_DA_AGENDA.
// Log: só contagens — nunca nome, telefone ou jid.

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { lidCanonico } from "../_shared/lid.ts";

export type ItemDaAgenda = { telefone: string; nome: string } | { lid: string; nome: string };

export const LOTE_DA_AGENDA = 500;

/** `contacts.upsert` (Evolution v2) ou `CONTACTS_UPSERT`. */
export function ehContactsUpsert(evento: unknown): boolean {
  return typeof evento === 'string' && evento.toLowerCase().replace(/_/g, '.') === 'contacts.upsert';
}

const JID_TELEFONE = /^(\d{10,13})@s\.whatsapp\.net$/;

/** O número (só dígitos) do item, ou null: @s.whatsapp.net direto, ou @lid com o número real ao lado. */
function numeroDoItem(item: Record<string, unknown>): string | null {
  const direto = typeof item.remoteJid === 'string' ? item.remoteJid.match(JID_TELEFONE) : null;
  if (direto) return direto[1];
  if (typeof item.remoteJid === 'string' && item.remoteJid.endsWith('@lid')) {
    for (const alt of [item.remoteJidAlt, item.jid]) {
      const m = typeof alt === 'string' ? alt.match(JID_TELEFONE) : null;
      if (m) return m[1];
    }
  }
  return null;
}

/** Nome de verdade: não vazio e não só número (com ou sem +, espaço, traço, ponto ou parênteses). */
function nomeDaAgenda(pushName: unknown): string | null {
  if (typeof pushName !== 'string') return null;
  const nome = pushName.trim();
  if (!nome) return null;
  if (/^[\d\s+\-().]+$/.test(nome)) return null;
  return nome.slice(0, 200);
}

/** Os itens que valem da LISTA do evento; `descartados` = o resto (só a contagem). */
export function itensDaAgenda(data: unknown): { itens: ItemDaAgenda[]; descartados: number } {
  const lista = Array.isArray(data) ? data : [];
  const itens: ItemDaAgenda[] = [];
  for (const bruto of lista) {
    const item = (bruto && typeof bruto === 'object' ? bruto : {}) as Record<string, unknown>;
    const nome = nomeDaAgenda(item.pushName);
    if (!nome) continue;
    const telefone = numeroDoItem(item);
    if (telefone) { itens.push({ telefone, nome }); continue; }
    const lid = lidCanonico(item.remoteJid);
    if (lid) itens.push({ lid, nome });
  }
  return { itens, descartados: lista.length - itens.length };
}

/**
 * Grava em lotes pela RPC. Roda com service_role: o tenant é o da instância (já provado pelo segredo
 * do webhook) e a RPC filtra toda linha por ele. Nunca lança: devolve contagens para o log.
 */
export async function gravarAgendaEmLotes(
  supabase: SupabaseClient, tenantId: string, itens: ItemDaAgenda[],
): Promise<{ gravados: number; lotes: number; falhas: number; codigos: string[] }> {
  let gravados = 0, falhas = 0, lotes = 0;
  const codigos: string[] = [];
  for (let i = 0; i < itens.length; i += LOTE_DA_AGENDA) {
    lotes++;
    try {
      const { data, error } = await supabase.rpc('gravar_nomes_da_agenda', {
        p_tenant_id: tenantId, p_itens: itens.slice(i, i + LOTE_DA_AGENDA),
      });
      if (error) { falhas++; codigos.push((error as { code?: string }).code ?? 'sem_codigo'); continue; }
      gravados += typeof data === 'number' ? data : 0;
    } catch (e) {
      falhas++;
      codigos.push(e instanceof Error ? e.name : 'erro');
    }
  }
  return { gravados, lotes, falhas, codigos };
}
