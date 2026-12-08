// D33 · `tracking-redirect` — o link curto. PÚBLICA, sem JWT (`verify_jwt = false`).
//
// GET /functions/v1/tracking-redirect/<code>:
//   - link ativo (`active` e `archived_at is null`) → 302 para
//     `https://wa.me/<destination_phone>?text=<message_text [NX-<code>]>`, sem cache;
//   - código inexistente, fora do formato, arquivado ou de empresa arquivada (W05) → 404 "Este link não está mais ativo."
//     (texto único: não diz se o código existe).
//
// O CLIQUE é gravado DEPOIS de responder (`EdgeRuntime.waitUntil`), para o 302 caber
// em 300 ms. HEAD e robô de prévia de link respondem igual e NÃO contam clique.
// §8 88: quem grava é a RPC `registrar_clique_link` (só service_role): clique ÚNICO por
// link + `ip_hash` + `ua_hash` em 10 min e teto de 300 gravados por minuto por link. O
// 302 é SEMPRE o mesmo; clique não contado vira só uma linha de log (motivo, sem IP/UA).
//
// SERVICE_ROLE (BYPASSA RLS): é a única forma de um visitante sem conta ler o link.
// Por isso: lê só pelo `code` (único global) e a RPC grava o clique com o `tenant_id`
// DA LINHA DO LINK — nada da requisição decide o tenant. O IP e o user-agent nunca são
// gravados: só `ip_hash` = sha256(IP | TRACKING_IP_SALT | dia) e `ua_hash` (16 hex, mesmo
// sal e dia). Log sem telefone, IP nem user-agent.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { codigoDoCaminho, corta, ehRoboDePrevia, hashDoIp, hashDoNavegador, ipDaRequisicao, TEXTO_INATIVO, urlDoWhatsApp } from "./logica.ts";

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

const SEM_CACHE = { 'Cache-Control': 'no-store' };
const texto = (corpo: string, status: number) =>
  new Response(corpo, { status, headers: { ...SEM_CACHE, 'Content-Type': 'text/plain; charset=utf-8' } });

Deno.serve(async (req) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return texto('Método não permitido.', 405);

  const code = codigoDoCaminho(new URL(req.url).pathname);
  if (!code) return texto(TEXTO_INATIVO, 404);

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });
  const { data: link, error } = await db
    .from('tracking_links')
    .select('id, tenant_id, destination_phone, message_text, tenants!inner(deleted_at)')
    .eq('code', code)
    .eq('active', true)
    .is('archived_at', null)
    // W05: link de empresa arquivada (`tenants.deleted_at`) = o mesmo 404 de link inativo.
    .is('tenants.deleted_at', null)
    .maybeSingle();
  if (error) {
    console.error(`[tracking-redirect] erro lendo o link code=${code}: ${error.code ?? 'sem_codigo'}`);
    return texto('Não foi possível abrir o link agora. Tente de novo.', 503);
  }
  if (!link) return texto(TEXTO_INATIVO, 404);

  const conta = req.method === 'GET' && !ehRoboDePrevia(req.headers.get('user-agent'));
  if (conta) {
    const gravar = (async () => {
      const sal = Deno.env.get('TRACKING_IP_SALT') ?? null;
      const agora = new Date();
      const [ipHash, uaHash] = await Promise.all([
        hashDoIp(ipDaRequisicao(req.headers), sal, agora),
        hashDoNavegador(req.headers.get('user-agent'), sal, agora),
      ]);
      // O tenant NÃO vai no pedido: a RPC lê da linha do link.
      const { data: r, error: e } = await db.rpc('registrar_clique_link', {
        p_link_id: link.id,
        p_ip_hash: ipHash,
        p_ua_hash: uaHash,
        p_referer: corta(req.headers.get('referer')),
      });
      if (e) console.error(`[tracking-redirect] clique nao gravado code=${code}: ${e.code ?? 'sem_codigo'}`);
      else if (r !== 'gravado') console.log(`[tracking-redirect] clique nao contado code=${code} motivo=${r}`);
    })();
    if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(gravar);
    else await gravar;
  }

  return new Response(null, {
    status: 302,
    headers: { ...SEM_CACHE, Location: urlDoWhatsApp(link.destination_phone, link.message_text, code) },
  });
});
