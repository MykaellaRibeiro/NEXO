import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { assumirComIaDesligada, type ConversaDaFila } from "../message-grouper/ia-desligada.ts";
import { resolveTenantContext } from "../_shared/auth.ts";
import { codigoDe, nomeDoErro } from "../_shared/log-entrada.ts";
import { TEMPO_LIMITE } from "../_shared/tempo-limite.ts";

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

/**
 * DISPARO DO SENDER PARA A MENSAGEM DIGITADA POR UM HUMANO.
 *
 * POR QUE ESTA FUNCTION EXISTE. Depois do handoff, o front gravava a mensagem em
 * `messages` + `send_queue` e chamava o `whatsapp-sender` direto
 * (`api.ts:1401`). O `whatsapp-sender` exige a service role key
 * (`whatsapp-sender/index.ts:28-30` -> `_shared/auth.ts:168-177`) e o front so
 * tem o JWT do usuario: a chamada voltava 401 ANTES de o codigo do sender
 * rodar. Ninguem lia esse erro, entao a mensagem aparecia na tela como enviada e
 * ficava para sempre em `processing`, com o item da fila em `pending` — o lead
 * nunca recebia. O envio da Nina funcionava porque quem dispara lá é o
 * orquestrador, com a service key (`nina-orchestrator/index.ts:1476-1482`).
 *
 * O front nunca vai ter a service key — credencial de servidor nao desce para o
 * browser. Entao o disparo precisa de um lado servidor que autentique o USUARIO
 * e use a service key por ele. E so isso que esta function faz.
 *
 * ELA NAO ENVIA NADA. Nao le `nina_settings`, nao fala com Z-API nem com a Meta,
 * nao grava em `messages`. A fila e o envio continuam sendo os mesmos do caminho
 * da Nina — um unico escritor final, o `whatsapp-sender`. Duplicar envio aqui
 * seria o segundo escritor divergente que este projeto ja pagou caro.
 *
 * `service_role` BYPASSA RLS a partir da linha do `admin` client: dali para
 * baixo nenhuma policy protege nada. A unica tranca de tenant deste arquivo e o
 * `.eq('tenant_id', ctx.tenantId)` explicito na conferencia da conversa, feito
 * ANTES do disparo. Sem ele, um membro do tenant A mandaria um `conversation_id`
 * do tenant B no corpo e faria a fila do vizinho ser drenada em nome dele.
 *
 * RESPOSTA RAPIDA (item 4 da medicao de lentidao, 12/11): a resposta sai assim que
 * as checagens passam (202) e o sender roda em segundo plano (`waitUntil`). A
 * mensagem e o item da fila ja foram gravados pelo front ANTES desta chamada
 * (`api.ts`, `sendMessage`). O resultado do envio chega a tela pelo realtime de
 * `messages`: o sender grava `sent` ou `failed` + `metadata.erro_envio`
 * (whatsapp-sender/index.ts). Se o disparo em segundo plano falhar (sender fora,
 * 401, rede), o item fica `pending`: o `send-queue-sweeper` (cron de 2 min) chama o
 * sender de novo e, passadas 2 h, marca a mensagem `failed` com
 * `erro_envio: 'expirado'` — nada fica "enviando" para sempre.
 */
// `Deno.serve` (e nao o `serve` do std@0.168): o teste (index.test.ts) troca
// `Deno.serve` para pegar o handler, como no whatsapp-connect.
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const json = (payload: Record<string, unknown>, status: number) =>
    new Response(JSON.stringify(payload), {
      status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    // Corpo lido UMA vez e passado como valor para o helper: `req.json()` consome
    // o stream (`_shared/auth.ts:53-59`). Aqui o corpo e obrigatorio — diferente
    // do `validate-setup`, que e invocado sem nada.
    const body = await req.json().catch(() => null);

    const { ctx, response } = await resolveTenantContext(req, body, corsHeaders, '[send-human-message]');
    if (!ctx) return response;

    const conversationId = (body as { conversation_id?: unknown } | null)?.conversation_id;
    if (typeof conversationId !== 'string' || conversationId.trim() === '') {
      console.warn('[send-human-message] corpo sem conversation_id');
      return json({ error: 'conversation_id_required' }, 400);
    }

    // Daqui para baixo BYPASSA RLS.
    const admin = createClient(supabaseUrl, supabaseServiceKey);

    // A CONVERSA E DESTE TENANT? Filtro explicito, e nao confianca no
    // `conversation_id` que veio do browser.
    const { data: conversation, error: convError } = await admin
      .from('conversations')
      .select('id, tenant_id, contact_id, status, assigned_user_id')
      .eq('id', conversationId.trim())
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();

    if (convError) {
      // Codex R7: so operacao + codigo; nunca o objeto do PostgREST (message/details ecoam valores).
      console.error(`[send-human-message] op=ler_conversa code=${codigoDe(convError)}`);
      return json({ error: 'conversation_lookup_failed' }, 500);
    }
    if (!conversation) {
      // 404 generico de proposito: "existe mas e de outro tenant" e "nao existe"
      // sao a mesma resposta, senao este endpoint responde se um id e de alguem.
      console.warn(
        `[send-human-message] conversation=${conversationId} nao pertence ao tenant=${ctx.tenantId} (ou nao existe)`
      );
      return json({ error: 'conversation_not_found' }, 404);
    }

    // e88: mensagem da EQUIPE numa conversa com a IA → humano ANTES do disparo. Falha aqui nao
    // derruba o envio (a mensagem e o item da fila ja estao gravados): fica so o codigo no log.
    if (conversation.status === 'nina') {
      const comoUsuario = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: req.headers.get('authorization')! } },
        auth: { persistSession: false },
      });
      const handoff = await passarParaHumano(admin, comoUsuario, ctx, conversation as ConversaDaFila);
      console.log(`[send-human-message] tenant=${ctx.tenantId} conversation=${conversation.id} handoff=${handoff}`);
    }

    // Disparo em SEGUNDO PLANO (mesmo padrao do nina-orchestrator): a resposta nao
    // espera o laco do sender (ate 25 s; p50 776 ms / p95 4 s medidos nesta function).
    console.log(`[send-human-message] tenant=${ctx.tenantId} conversation=${conversationId} -> whatsapp-sender (segundo plano)`);
    EdgeRuntime.waitUntil(dispararSender(supabaseUrl, supabaseServiceKey, ctx.tenantId));
    return json({ ok: true, disparo: 'segundo_plano' }, 202);

  } catch (error) {
    // Codex R7: so o nome e o codigo no log; resposta fixa, sem Error.message.
    console.error(`[send-human-message] op=inesperado erro=${nomeDoErro(error)} code=${codigoDe(error)}`);
    return json({ error: 'unexpected' }, 500);
  }
});

/**
 * e88 (24/11): a equipe respondeu pela tela numa conversa que ainda estava com a IA (status
 * 'nina') sem clicar em "Assumir conversa" → a conversa passa para humano aqui, e a IA nao roda
 * mais nem manda mensagem de passagem (nina-orchestrator sai por `status !== 'nina'`).
 *
 * O handoff e o MESMO UPDATE do orquestrador, do celular e da IA desligada: so `status`, com
 * id + tenant_id + status='nina'; o gatilho `mark_conversation_handoff` carimba `handoff_at` e
 * poe a origem 'human' ("uma pessoa assumiu"). Responsavel:
 *  - membro ATIVO desta empresa que NAO e da equipe Wolf → quem enviou, pela RPC
 *    `transfer_conversation` (escritor unico: conversa + negocios + historico) chamada com o JWT
 *    DELE — a RPC prova papel e visibilidade pelo auth.uid(), como no "Assumir conversa";
 *  - equipe Wolf (platform_admins, e94) ou sem membro ativo → `assumirComIaDesligada`: o
 *    responsavel atual fica, e conversa sem ninguem vai para o vendedor da vez.
 *
 * `admin` e service_role (BYPASSA RLS): toda leitura e escrita leva o tenant de `ctx`, que
 * `resolveTenantContext` ja provou ser do usuario. Nunca lanca; devolve um codigo para o log.
 */
export async function passarParaHumano(
  admin: SupabaseClient,
  comoUsuario: SupabaseClient,
  ctx: { userId: string; tenantId: string },
  conversa: ConversaDaFila,
): Promise<string> {
  try {
    const [wolf, membro] = await Promise.all([
      admin.from('platform_admins').select('user_id').eq('user_id', ctx.userId).maybeSingle(),
      admin.from('team_members').select('id')
        .eq('tenant_id', ctx.tenantId).eq('user_id', ctx.userId).eq('status', 'active')
        .limit(1).maybeSingle(),
    ]);
    if (wolf.error) return `erro_wolf_${codigoDe(wolf.error)}`;
    if (membro.error) return `erro_membro_${codigoDe(membro.error)}`;

    if (wolf.data || !membro.data) {
      const origem = await assumirComIaDesligada(admin, { ...conversa, tenant_id: ctx.tenantId });
      return `${wolf.data ? 'wolf' : 'sem_membro_ativo'}_${origem}`;
    }

    const { data: mudou, error } = await admin.from('conversations')
      .update({ status: 'human' })
      .eq('id', conversa.id)
      .eq('tenant_id', ctx.tenantId)
      .eq('status', 'nina')
      .select('id');
    if (error) return `erro_status_${codigoDe(error)}`;
    if (!mudou?.length) return 'ja_nao_era_nina';
    if (conversa.assigned_user_id === membro.data.id) return 'quem_enviou_ja_era_responsavel';

    const { error: erroT } = await comoUsuario.rpc('transfer_conversation', {
      p_tenant_id: ctx.tenantId, p_conversation_id: conversa.id, p_to_member_id: membro.data.id,
    });
    if (!erroT) return 'responsavel_quem_enviou';
    // e88 correcao (24/11): a transferencia para quem enviou falhou. Conversa que ja tem
    // responsavel fica com ele; conversa SEM ninguem nao pode ficar humana e orfa → vendedor da
    // vez, a mesma regra do ramo da equipe Wolf acima (status ja e 'human', so o rodizio roda).
    if (conversa.assigned_user_id) return `erro_responsavel_${codigoDe(erroT)}`;
    const origem = await assumirComIaDesligada(admin, { ...conversa, tenant_id: ctx.tenantId, status: 'human' });
    return `erro_responsavel_${codigoDe(erroT)}_vez_${origem}`;
  } catch (e) {
    return `erro_${codigoDe(e) !== 'sem_codigo' ? codigoDe(e) : nomeDoErro(e)}`;
  }
}

/** Codigos que o whatsapp-sender devolve por conta propria (401 e 400); o 500 nao entra. */
const CODIGOS_DO_SENDER = new Set(['Unauthorized', 'tenant_id_invalido', 'erro_interno']);
export function codigoDoSender(erro: unknown): string {
  return typeof erro === 'string' && CODIGOS_DO_SENDER.has(erro) ? erro : 'erro_do_sender';
}

/**
 * Chama o whatsapp-sender so com a fila do tenant de quem enviou
 * (whatsapp-sender/filtro.ts). Nunca rejeita: roda depois da resposta, e a falha
 * fica no log (status e codigo, sem corpo) e o item na fila para o varredor.
 */
async function dispararSender(supabaseUrl: string, serviceKey: string, tenantId: string): Promise<void> {
  try {
    const r = await fetch(`${supabaseUrl}/functions/v1/whatsapp-sender`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${serviceKey}` },
      body: JSON.stringify({ triggered_by: 'send-human-message', tenant_id: tenantId }),
      signal: AbortSignal.timeout(TEMPO_LIMITE.edgeMs), // 17/11, _shared/tempo-limite.ts
    });
    const corpo = await r.json().catch(() => null) as { error?: unknown; sent?: unknown } | null;
    if (!r.ok) {
      // Codex R6 item 6: o 500 do sender traz `error: Error.message` (pode ecoar dado do lead).
      // No log so um codigo da lista fixa; o resto vira `erro_do_sender`.
      const codigo = codigoDoSender(corpo?.error);
      console.error(`[send-human-message] disparo falhou: whatsapp-sender ${r.status} ${codigo} tenant=${tenantId} (item segue na fila para o send-queue-sweeper)`);
      return;
    }
    console.log(`[send-human-message] sender ok tenant=${tenantId} enviados=${typeof corpo?.sent === 'number' ? corpo.sent : '?'}`);
  } catch (e) {
    console.error(`[send-human-message] disparo falhou: rede ${e instanceof Error ? e.name : 'erro'} tenant=${tenantId} (item segue na fila para o send-queue-sweeper)`);
  }
}
