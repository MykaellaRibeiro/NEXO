// Varredor da send_queue, chamado pelo cron `send-queue-sweeper` (a cada 2 min).
//
// POR QUE EXISTE (27/10/2026): o sender so relia a fila quando alguem o
// invocava. Item que falhava (DNS da Evolution, credencial recusada) e voltava
// para `pending` ficava parado ate o proximo envio do mesmo tenant — ou ate a
// invocacao de OUTRO tenant drena-lo, que era o defeito que o filtro de tenant
// fechou. Aqui: itens com mais de 2 h expiram; para cada tenant com item
// vencido, o sender e invocado com o `tenant_id` dele (ver `plano.ts`).
//
// A PORTA e a do followup-sweeper: `x-cron-secret` conferido contra
// SEND_QUEUE_CRON_SECRET (o gateway exige a chave publicavel no Authorization,
// que nao autoriza nada aqui).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { ehFollowup, planoDaFilaDaIA, planoDaVarredura, type ItemDaIA } from "./plano.ts";
import { assumirComIaDesligada } from "../message-grouper/ia-desligada.ts";
import { TEMPO_LIMITE } from "../_shared/tempo-limite.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
};
const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

// Comparacao em tempo constante — copia da de followup-sweeper/index.ts:54.
function segredoConfere(recebido: string, esperado: string): boolean {
  const enc = new TextEncoder();
  const a = enc.encode(recebido);
  const b = enc.encode(esperado);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const cronHeader = req.headers.get('x-cron-secret');
  if (cronHeader === null) return json({ error: 'Unauthorized' }, 401);
  const esperado = Deno.env.get('SEND_QUEUE_CRON_SECRET')?.trim();
  if (!esperado) {
    console.error('[SendQueueSweeper] chamada sem SEND_QUEUE_CRON_SECRET configurado');
    return json({ error: 'cron_secret_nao_configurado' }, 503);
  }
  if (!segredoConfere(cronHeader.trim(), esperado)) return json({ error: 'Unauthorized' }, 401);

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  // DAQUI PARA BAIXO RODA COM service_role (bypassa RLS). Toda escrita filtra
  // pelo id do item lido E pelo tenant_id dele; nenhuma escrita sem os dois.
  const { data: pendentes, error } = await supabase
    .from('send_queue')
    .select('id, tenant_id, created_at, scheduled_at, retry_count, message_id, tenants!inner(deleted_at)')
    .eq('status', 'pending')
    .not('tenant_id', 'is', null)
    // W05: empresa arquivada fica fora da varredura (nem expira, nem reenvia).
    .is('tenants.deleted_at', null)
    .limit(1000);
  if (error) {
    console.error('[SendQueueSweeper] erro lendo a fila:', error.message);
    return json({ error: 'leitura_da_fila' }, 500);
  }

  const plano = planoDaVarredura(pendentes ?? [], Date.now());

  let expirados = 0;
  for (const id of plano.expirar) {
    const item = pendentes!.find((p) => p.id === id)!;
    const { data: mudou } = await supabase
      .from('send_queue')
      .update({ status: 'failed', error_message: 'expirado', scheduled_at: null })
      .eq('id', item.id)
      .eq('tenant_id', item.tenant_id)
      .eq('status', 'pending')
      .select('id');
    if (!mudou?.length) continue; // outra invocacao ja pegou o item
    expirados++;
    if (item.message_id) {
      const { data: msg } = await supabase.from('messages').select('metadata')
        .eq('id', item.message_id).eq('tenant_id', item.tenant_id).maybeSingle();
      if (msg) {
        await supabase.from('messages')
          .update({ status: 'failed', metadata: { ...(msg.metadata ?? {}), erro_envio: 'expirado' } })
          .eq('id', item.message_id).eq('tenant_id', item.tenant_id);
      }
    }
  }

  // Um sender por tenant, em paralelo: cada um so reivindica a fila do seu tenant.
  const invocacoes = await Promise.all(plano.tenants.map(async (tenant) => {
    try {
      const r = await fetch(`${supabaseUrl}/functions/v1/whatsapp-sender`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${supabaseServiceKey}` },
        body: JSON.stringify({ triggered_by: 'send-queue-sweeper', tenant_id: tenant }),
        signal: AbortSignal.timeout(TEMPO_LIMITE.edgeMs), // 17/11, _shared/tempo-limite.ts
      });
      const corpo = await r.json().catch(() => null);
      return { tenant: tenant.slice(0, 8), status: r.status, enviados: corpo?.sent ?? null };
    } catch (e) {
      return { tenant: tenant.slice(0, 8), status: 'rede', erro: e instanceof Error ? e.message.slice(0, 80) : 'erro' };
    }
  }));

  const filaIA = await varrerFilaDaIA(supabase, supabaseUrl, supabaseServiceKey);

  const resumo = { pendentes: pendentes?.length ?? 0, expirados, invocacoes, fila_ia: filaIA };
  console.log(`[SendQueueSweeper] ${JSON.stringify(resumo)}`);
  return json(resumo);
});

// 17/11 (auditoria da D, passo 2; regra em plano.ts `planoDaFilaDaIA`): retoma a
// fila da IA. RODA COM service_role (bypassa RLS): a leitura e de todas as empresas
// (como a da send_queue acima, sem as arquivadas); toda escrita leva o id E o
// tenant_id do item, e a conversa e lida com o tenant do item. Falha aqui nao
// derruba a varredura da send_queue: so o codigo vai ao log.
async function varrerFilaDaIA(supabase: any, supabaseUrl: string, serviceKey: string) {
  const resumo = { lidos: 0, expirados: 0, para_equipe: 0, acordou: false, erro: null as string | null };
  try {
    const { data: itens, error } = await supabase
      .from('nina_processing_queue')
      .select('id, tenant_id, conversation_id, message_id, status, created_at, scheduled_for, claimed_at, context_data, tenants!inner(deleted_at)')
      .in('status', ['pending', 'processing'])
      .not('tenant_id', 'is', null)
      .is('tenants.deleted_at', null)
      .limit(1000);
    if (error) throw error;
    resumo.lidos = itens?.length ?? 0;
    const plano = planoDaFilaDaIA((itens ?? []) as ItemDaIA[], Date.now());

    for (const item of plano.expirar) {
      const followup = ehFollowup(item);
      const motivo = followup ? 'followup_expirado' : 'expirado_passou_para_equipe';
      // So fecha se o item AINDA esta como foi lido (mesmo status e, em processing,
      // a mesma lease): se o claim do orquestrador o pegou nesse meio-tempo, nada muda
      // aqui e a IA segue com ele — nunca os dois.
      let q = supabase.from('nina_processing_queue')
        .update({ status: 'failed', processed_at: new Date().toISOString(), error_message: motivo })
        .eq('id', item.id)
        .eq('tenant_id', item.tenant_id)
        .eq('status', item.status);
      if (item.status === 'processing') q = q.eq('claimed_at', item.claimed_at);
      const { data: fechado, error: erroFechar } = await q.select('id');
      if (erroFechar) {
        console.error(`[SendQueueSweeper] fila_ia: nao fechou o item ${item.id} codigo=${erroFechar.code ?? 'erro'}`);
        continue;
      }
      if (!fechado?.length) continue;
      resumo.expirados++;
      let origem = '-';
      if (!followup && item.conversation_id) {
        try {
          const { data: conversa, error: erroConversa } = await supabase.from('conversations')
            .select('id, tenant_id, contact_id, status, assigned_user_id')
            .eq('id', item.conversation_id)
            .eq('tenant_id', item.tenant_id)
            .maybeSingle();
          if (erroConversa) throw erroConversa;
          if (conversa) {
            origem = await assumirComIaDesligada(supabase, conversa);
            resumo.para_equipe++;
          }
        } catch (e) {
          origem = `erro:${(e as { code?: string })?.code ?? 'excecao'}`;
        }
      }
      console.log(JSON.stringify({ event: 'fila_ia_expirada', queue_id: item.id, tenant_id: item.tenant_id, motivo, origem }));
    }

    if (plano.acordar) {
      resumo.acordou = true;
      // UMA chamada: o orquestrador varre a fila sozinho (claim global). Sem esperar a
      // resposta (a rodada da IA passa do tempo do cron); o claim e a lease cuidam do resto.
      const acordar = fetch(`${supabaseUrl}/functions/v1/nina-orchestrator`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}` },
        body: JSON.stringify({ triggered_by: 'send-queue-sweeper' }),
        signal: AbortSignal.timeout(TEMPO_LIMITE.edgeMs), // 17/11, _shared/tempo-limite.ts
      }).then(() => {}).catch((e) => console.error(`[SendQueueSweeper] fila_ia: falha ao acordar o orquestrador ${e instanceof Error ? e.name : 'erro'}`));
      const runtime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
      if (runtime?.waitUntil) runtime.waitUntil(acordar);
      else await acordar;
    }
  } catch (e) {
    resumo.erro = (e as { code?: string })?.code ?? 'excecao';
    console.error(`[SendQueueSweeper] fila_ia: erro na varredura codigo=${resumo.erro}`);
  }
  return resumo;
}
