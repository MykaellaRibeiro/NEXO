// e100 (25/11) · REMETENTE SO POR LID: busca do numero real FORA da resposta do webhook.
//
// O webhook guarda o evento como `lid_sem_contato` (`aguardar`, com a proxima volta
// marcada) e responde na hora; esta busca roda em `EdgeRuntime.waitUntil`:
//   1. le a conexao da empresa (`COLUNAS_DO_PROVEDOR`, com o tenant da LINHA);
//   2. `EvolutionProvider.telefoneDoLid` (`/chat/findMessages`, 5 s de teto);
//   3. achou: grava no `corpo` o telefone em `key.remoteJidAlt` (o MESMO ramo do "LID com
//      telefone ao lado" do parser), agenda o cron para daqui a 2 min (rede de seguranca) e
//      manda o corpo de novo a este webhook, com o segredo da empresa (mesma porta da
//      Evolution). Do outro lado vale a regra da 1 h (`atrasada.ts`): ate 1 h da mensagem,
//      fluxo normal (cria contato, IA atende); depois, nunca cria contato (fica parada e a
//      equipe e avisada pelo cron `avisar_mensagens_paradas`).
//   4. nao achou: nada; o cron manda o evento de novo na hora marcada (`proximaBuscaDoLid`)
//      e a busca se repete, ate o corpo sumir em 15 dias. Em 24 h sem numero, aviso.
//
// Roda com service_role (bypassa RLS): toda leitura e escrita leva o `tenant_id`.
// Log so com codigo: nunca LID, telefone, nome ou texto.
import { COLUNAS_DO_PROVEDOR, EvolutionProvider, providerFromSettings } from '../_shared/whatsapp-provider.ts';
import { comTelefoneAoLado } from '../_shared/lid.ts';
import { TEMPO_LIMITE } from '../_shared/tempo-limite.ts';
import { ATRASO_MS } from './atrasada.ts';

/** Busca de novo em 10 min enquanto a mensagem tem ate 1 h; depois, de hora em hora. */
export function proximaBuscaDoLid(timestampSeg: number, agoraMs: number): string {
  const idade = agoraMs - timestampSeg * 1000;
  return new Date(agoraMs + (idade <= ATRASO_MS ? 10 : 60) * 60_000).toISOString();
}

export const ESPERA_DO_CRON_DEPOIS_DE_ACHAR_MS = 2 * 60_000;

export type ResultadoDaBusca = 'achou' | 'nao_achou' | 'sem_busca' | 'erro';

// deno-lint-ignore no-explicit-any
type Cliente = any;

export async function buscarNumeroDoLid(
  sb: Cliente,
  a: { tenantId: string; eventId: string; lid: string; corpo: unknown; urlDoWebhook: string; segredo: string },
): Promise<ResultadoDaBusca> {
  const log = (etapa: string, motivo: string) =>
    console.log(`[Evolution-Webhook] ${etapa}`, JSON.stringify({ tenant: a.tenantId, message_id: a.eventId, motivo }));
  try {
    const { data: settings, error } = await sb.from('nina_settings')
      .select(COLUNAS_DO_PROVEDOR)
      .eq('tenant_id', a.tenantId)
      .maybeSingle();
    if (error || !settings) {
      log('lid_busca', `conexao_nao_lida ${error?.code ?? 'sem_linha'}`);
      return 'erro';
    }
    let provider: unknown;
    try { provider = providerFromSettings(settings); } catch { provider = null; }
    // So a Evolution tem a busca (o stub do QA nao): o evento segue aguardando o cron.
    if (!(provider instanceof EvolutionProvider)) {
      log('lid_busca', 'sem_busca_no_provedor');
      return 'sem_busca';
    }
    const { telefone, erro } = await provider.telefoneDoLid(a.lid);
    if (erro) {
      log('lid_busca', `findMessages_falhou ${erro}`);
      return 'erro';
    }
    if (!telefone) {
      log('lid_busca', 'nao_achou');
      return 'nao_achou';
    }

    const corpo = comTelefoneAoLado(a.corpo, telefone);
    const { error: erroGravar } = await sb.from('webhook_events')
      .update({ corpo, proxima_tentativa: new Date(Date.now() + ESPERA_DO_CRON_DEPOIS_DE_ACHAR_MS).toISOString() })
      .eq('tenant_id', a.tenantId)
      .eq('provider', 'evolution')
      .eq('event_id', a.eventId)
      .is('processed_at', null);
    if (erroGravar) {
      log('lid_busca', `corpo_nao_gravado ${erroGravar.code ?? 'erro'}`);
      return 'erro';
    }
    log('lid_busca', 'achou');
    // Falhou o reenvio: o cron manda em 2 min (agendado acima).
    try {
      const res = await fetch(a.urlDoWebhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-nexo-secret': a.segredo },
        body: JSON.stringify(corpo),
        signal: AbortSignal.timeout(TEMPO_LIMITE.edgeMs),
      });
      await res.body?.cancel();
      if (!res.ok) log('lid_busca', `reenvio_http_${res.status}`);
    } catch (e) {
      log('lid_busca', `reenvio_falhou ${e instanceof Error ? e.name : 'erro'}`);
    }
    return 'achou';
  } catch (e) {
    log('lid_busca', `excecao ${e instanceof Error ? e.name : 'erro'}`);
    return 'erro';
  }
}
