// REV1.2 · `reseller-invite` — a marca convida a revendedora (email ou link).
// Contrato: nexo-joias docs/05-BACKEND.md › REV › Edge Function.
//
// POST {tenant_id, reseller_id} com o JWT de quem convida (owner/admin; verify_jwt ligado).
//   1. `reseller_issue_invite` com o JWT DE QUEM CHAMA: é a RPC que decide se pode (papel,
//      empresa joias com revendedoras, revendedora 'invited') e devolve token novo + email.
//      Erro da RPC → status pelo código e `{error: <hint>}`; nada mais acontece.
//   2. `auth.admin.inviteUserByEmail(email, {redirectTo: JOIAS_SITE_URL/convite-revenda/<token>})`.
//      - enviado → 200 {sent_via:'email', link}
//      - o email já tem conta → não manda email → 200 {sent_via:'link_only', link}
//      - outra falha (SMTP, limite, rede/10 s) → 502 {error:'email_failed', link}; o token
//        continua valendo
//   A conta criada pelo convite não ganha empresa (handle_new_user, W02); ela vira revendedora
//   no `reseller_accept_invite`.
//
// SERVICE_ROLE (BYPASSA RLS) só no passo 2, e só para o Auth: nenhuma tabela é lida ou gravada
// com ele. Chave de serviço como Bearer é recusada (401).
// Erros: 401 unauthorized; 403/404/409/422 com o HINT da RPC; 422 entrada_invalida;
// 500 site_nao_configurado (secret JOIAS_SITE_URL ausente) / unexpected; 502 email_failed;
// 504 tempo_esgotado (a RPC não respondeu). Cada chamada de rede corta em 10 s.
// Log: só tenant, ms e resultado. Nunca email, nome, token ou link.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIMITE_MS = 10_000;
const STATUS_DO_CODIGO: Record<string, number> = { '42501': 403, 'P0002': 404, '23505': 409, '22023': 422 };

// Toda chamada (PostgREST e Auth) com o mesmo limite.
const comLimite: typeof fetch = (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(LIMITE_MS) });

Deno.serve(async (req) => {
  const inicio = Date.now();
  let tenantLog: string | null = null;
  const json = (payload: Record<string, unknown>, status: number, outcome: string) => {
    console.log(JSON.stringify({ fn: 'reseller-invite', tenant_id: tenantLog, ms: Date.now() - inicio, outcome }));
    return new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  };

  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, 'method_not_allowed');

  const url = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const bearer = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim() ?? '';
  if (!bearer || bearer === serviceKey) return json({ error: 'unauthorized' }, 401, 'unauthorized');

  const body = await req.json().catch(() => null) as { tenant_id?: unknown; reseller_id?: unknown } | null;
  const tenantId = typeof body?.tenant_id === 'string' ? body.tenant_id.trim() : '';
  const resellerId = typeof body?.reseller_id === 'string' ? body.reseller_id.trim() : '';
  if (!UUID.test(tenantId) || !UUID.test(resellerId)) return json({ error: 'entrada_invalida' }, 422, 'entrada_invalida');
  tenantLog = tenantId;

  // Antes de emitir token: sem o endereço do site, o link não serve para nada.
  const site = (Deno.env.get('JOIAS_SITE_URL') ?? '').trim().replace(/\/+$/, '');
  if (!site) return json({ error: 'site_nao_configurado' }, 500, 'site_nao_configurado');

  try {
    // 1. A RPC com o JWT de quem chama.
    const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: `Bearer ${bearer}` }, fetch: comLimite },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await userClient.rpc('reseller_issue_invite', { p_tenant_id: tenantId, p_reseller_id: resellerId });
    if (error) {
      const status = STATUS_DO_CODIGO[error.code ?? ''];
      if (status && error.hint) return json({ error: error.hint }, status, error.hint);
      // postgrest-js devolve a falha de rede como erro sem código: "TimeoutError: ...".
      if (/^(TimeoutError|AbortError)\b/.test(error.message ?? '')) return json({ error: 'tempo_esgotado' }, 504, 'tempo_esgotado');
      console.error(`[reseller-invite] reseller_issue_invite falhou codigo=${error.code ?? '?'}`);
      return json({ error: 'unexpected' }, 500, 'rpc_failed');
    }
    const linha = (Array.isArray(data) ? data[0] : data) as { token?: string; email?: string } | null;
    if (!linha?.token || !linha.email) return json({ error: 'unexpected' }, 500, 'rpc_sem_token');
    const link = `${site}/convite-revenda/${linha.token}`;

    // 2. Email pelo Auth (service_role só aqui).
    const admin = createClient(url, serviceKey, {
      global: { fetch: comLimite },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error: authErr } = await admin.auth.admin.inviteUserByEmail(linha.email, { redirectTo: link });
    if (authErr) {
      const code = (authErr as { code?: string }).code;
      // Mesmo critério da invite-member (index.ts:158-159).
      const jaTemConta = code === 'email_exists'
        || (authErr.status === 422 && /already (been )?registered/i.test(authErr.message));
      if (jaTemConta) return json({ sent_via: 'link_only', link }, 200, 'link_only');
      // Sem authErr.message no log: o Auth às vezes cita o email nela.
      console.error(`[reseller-invite] inviteUserByEmail falhou status=${authErr.status ?? '?'} code=${code ?? '-'}`);
      return json({ error: 'email_failed', link }, 502, 'email_failed');
    }
    return json({ sent_via: 'email', link }, 200, 'email');
  } catch (e) {
    const nome = e instanceof Error ? e.name : 'erro';
    if (nome === 'TimeoutError' || nome === 'AbortError') return json({ error: 'tempo_esgotado' }, 504, 'tempo_esgotado');
    console.error(`[reseller-invite] excecao: ${nome}`);
    return json({ error: 'unexpected' }, 500, 'exception');
  }
});
