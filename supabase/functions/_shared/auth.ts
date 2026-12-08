/**
 * REMOVIDO: `requireAuth`.
 *
 * Ele aceitava a service role key OU o JWT de qualquer usuario autenticado, e
 * devolvia `null` nos dois casos — ou seja, sabia quem estava batendo na porta e
 * jogava essa informacao fora. Toda function que o usasse ficava sem como
 * distinguir "o sistema me chamou" de "uma pessoa qualquer me chamou", e, como
 * essas functions seguem com `service_role` (que bypassa RLS), o resultado era
 * uma function sem nenhuma barreira operando com privilegio total.
 *
 * Foi assim que o `analyze-conversation` virou porta aberta: JWT de usuario do
 * tenant A + `contact_id` do tenant B no corpo = escrita no dado do vizinho.
 *
 * Ficou sem nenhum call site depois que aquela function passou a exigir
 * `requireServiceRole`. Apagado em vez de mantido: helper que aceita JWT de
 * usuario e descarta a distincao e arma carregada na gaveta para a proxima
 * function que precisar de "auth" e escolher o nome mais generico da lista.
 *
 * SE UMA FUNCTION PRECISAR MESMO ACEITAR CHAMADA DO FRONT, o que ela precisa nao
 * e este helper de volta: e (1) saber QUEM chamou, e (2) provar que essa pessoa
 * pertence ao tenant do dado que ela vai tocar — com `is_tenant_member`, e sobre
 * o tenant da linha ESCRITA, nao de outra linha qualquer que tenha vindo no mesmo
 * corpo. Ver o comentario no topo de `analyze-conversation/index.ts`.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { codigoNoLog } from './log-entrada.ts';

/**
 * RESOLUCAO DE TENANT PARA FUNCTION CHAMADA PELO FRONT.
 *
 * E a resposta concreta ao que o comentario de cima pede: saber QUEM chamou e
 * provar que essa pessoa pertence ao tenant do dado que vai ser lido. A forma e
 * copiada de `meta-list-adaccounts/index.ts:66-117`, que ja e a versao correta
 * disso na cadeia — este helper existe para as outras quatro functions do
 * dashboard nao reimplementarem cada uma a sua.
 *
 * NAO e abstracao de um caso so: sao seis call sites (evolution-setup-webhook,
 * get-webhook-url, health-check, send-human-message, simulate-audio-webhook,
 * validate-setup). Eram quatro quando isto foi escrito, e um deles era o
 * `test-elevenlabs-tts`, apagado em 09/09/2026 com a saida do ElevenLabs — o
 * helper nao muda por isso, so a lista.
 *
 * TRES DEGRAUS, NESTA ORDEM:
 *   1. `tenant_id` veio no corpo  -> validado com `is_tenant_member`, e ponto.
 *   2. nao veio, usuario em 1 tenant -> deriva de `tenant_members`.
 *   3. nao veio, usuario em 2+      -> 400 `tenant_id_required`.
 * O degrau 3 e o ponto todo: escolher um tenant no lugar do chamador e como
 * nasce o bug de "vi o dado do cliente errado e nao percebi". Erro explicito e
 * pior de ver e melhor de ter.
 *
 * `_user_id` VAI EXPLICITO na RPC. Sob service_role o `auth.uid()` que
 * `is_tenant_member` usa por default e nulo, e a checagem passaria a ser sobre
 * ninguem — a armadilha anotada em `analyze-conversation/index.ts:39-40`.
 *
 * O CORPO VEM PARSEADO DE FORA, de proposito: `req.json()` consome o stream e
 * so pode ser lido UMA vez. Quem chama quase sempre precisa do corpo para
 * outras coisas (o `text` do TTS, o `audio_base64` do simulador), entao quem
 * parseia e o call site e o corpo entra aqui como valor. Corpo ausente e
 * legitimo — as invocacoes de `validate-setup` e `health-check` no front nao
 * mandam nada (SystemHealthCard.tsx:71, StepVerification.tsx:87) — por isso o
 * call site parseia com `.catch(() => null)` e passa `null` sem medo.
 */
export interface TenantContext {
  userId: string;
  tenantId: string;
}

export type TenantResolution =
  | { ctx: TenantContext; response: null }
  | { ctx: null; response: Response };

export async function resolveTenantContext(
  req: Request,
  body: unknown,
  corsHeaders: Record<string, string>,
  logPrefix: string,
): Promise<TenantResolution> {
  const fail = (payload: Record<string, unknown>, status: number): TenantResolution => ({
    ctx: null,
    response: new Response(JSON.stringify(payload), {
      status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    }),
  });

  const authHeader = req.headers.get('authorization');
  const bearer = authHeader?.replace('Bearer ', '').trim();
  if (!bearer) {
    console.warn(`${logPrefix} sem Authorization`);
    return fail({ error: 'unauthorized' }, 401);
  }

  // Recusa explicita da service key: o gate `verify_jwt` da plataforma a aceita
  // como JWT valido, e estas quatro functions sao do usuario logado. Sem isto,
  // uma chamada server-to-server escolheria qualquer `tenant_id`.
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  if (bearer === serviceKey) {
    console.warn(`${logPrefix} chamada com service_role — recusada, esta function e do usuario logado`);
    return fail({ error: 'unauthorized' }, 401);
  }

  // QUEM E. Client anon: o unico papel dele e validar o JWT do chamador.
  const anonClient = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
  );
  const { data: authData, error: authErr } = await anonClient.auth.getUser(bearer);
  const userId = authData?.user?.id;
  if (authErr || !userId) {
    console.warn(`${logPrefix} JWT invalido ou sem usuario`);
    return fail({ error: 'unauthorized' }, 401);
  }

  // Daqui para baixo o client BYPASSA RLS. A tranca nao e a RLS: e o
  // `is_tenant_member` / a derivacao abaixo, antes de qualquer leitura de dado.
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey);

  const bodyTenantId = (body as { tenant_id?: unknown } | null)?.tenant_id;
  if (typeof bodyTenantId === 'string' && bodyTenantId.trim() !== '') {
    const tenantId = bodyTenantId.trim();
    const { data: isMember, error: memberErr } = await admin.rpc('is_tenant_member', {
      _tenant_id: tenantId,
      _user_id: userId,
    });
    if (memberErr) {
      // D30: so o codigo — nunca message/details do PostgREST.
      console.error(`${logPrefix} erro em is_tenant_member: ${codigoNoLog(memberErr)}`);
      return fail({ error: 'forbidden' }, 403);
    }
    if (isMember !== true) {
      console.warn(`${logPrefix} user=${userId} NAO e membro de tenant=${tenantId}`);
      return fail({ error: 'forbidden' }, 403);
    }
    console.log(`${logPrefix} tenant=${tenantId} (do corpo) user=${userId}`);
    return { ctx: { userId, tenantId }, response: null };
  }

  // Sem `limit`: a lista e de UM usuario, tem tamanho de dedo da mao. Com
  // `limit(2)` um usuario com duas linhas do mesmo tenant esconderia o terceiro.
  // W05: `user_tenant_ids` e o filtro central do banco — so empresas NAO
  // arquivadas (`tenants.deleted_at is null`). Devolve uuid[] (texto).
  const { data: rows, error: rowsErr } = await admin.rpc('user_tenant_ids', { _user_id: userId });

  if (rowsErr) {
    console.error(`${logPrefix} erro em user_tenant_ids: ${codigoNoLog(rowsErr)}`);
    return fail({ error: 'tenant_lookup_failed' }, 500);
  }

  const tenantIds = [...new Set(((rows ?? []) as unknown[]).filter((t): t is string => typeof t === 'string' && t !== ''))];

  if (tenantIds.length === 0) {
    console.warn(`${logPrefix} user=${userId} nao pertence a nenhum tenant`);
    return fail({ error: 'no_tenant' }, 403);
  }
  if (tenantIds.length > 1) {
    console.warn(`${logPrefix} user=${userId} pertence a ${tenantIds.length} tenants e o corpo nao trouxe tenant_id`);
    return fail({
      error: 'tenant_id_required',
      detail: 'usuario pertence a mais de uma empresa — envie tenant_id no corpo',
      tenants: tenantIds,
    }, 400);
  }

  console.log(`${logPrefix} tenant=${tenantIds[0]} (derivado) user=${userId}`);
  return { ctx: { userId, tenantId: tenantIds[0] }, response: null };
}

/**
 * Require the service role key (for internal/server-to-server endpoints).
 */
export function requireServiceRole(req: Request, corsHeaders: Record<string, string>): Response | null {
  const authHeader = req.headers.get('authorization');
  const token = authHeader?.replace('Bearer ', '').trim();
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!token || !serviceKey || token !== serviceKey) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
  return null;
}
/**
 * Comparacao de tempo constante para segredo de cron (`x-cron-secret`).
 *
 * `!==` sai no primeiro byte diferente, e essa diferenca e mensuravel pela rede
 * com repeticao suficiente. Aqui so o TAMANHO vaza, nao o conteudo.
 *
 * Usada so pela `catalog-sync` (D29). `meta-ads-sync`, `followup-sweeper` e
 * `send-queue-sweeper` tem copias locais iguais a esta; unificar esta na §8 do
 * PLANO, nao neste passo.
 */
export function segredoConfere(recebido: string, esperado: string): boolean {
  const enc = new TextEncoder();
  const a = enc.encode(recebido);
  const b = enc.encode(esperado);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
