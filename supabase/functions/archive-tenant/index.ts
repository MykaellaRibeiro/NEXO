// W05 (parte B) · `archive-tenant` — arquivar empresa e derrubar o WhatsApp dela.
// Contrato: docs/05-BACKEND.md §4.6 (`archive_tenant`).
//
// POST {tenant_id, confirm_name} com o JWT de quem arquiva (só equipe Wolf).
//   1. `archive_tenant` com o JWT DE QUEM CHAMA (a RPC confere `is_platform_admin`,
//      o nome, grava `deleted_at`/`deleted_by`, desliga a IA e loga em
//      `platform_admin_access_log`). Erro da RPC → nada mais acontece.
//   2. Logout do canal (Evolution ou Z-API; Cloud API e stub não têm) e, se saiu,
//      `whatsapp_connection_status = 'disconnected'`.
//   3. 200 com o retorno da RPC + `whatsapp: {provider, desconectado, aviso?, http?}`.
//      FALHA NO LOGOUT NÃO DESFAZ O ARQUIVAMENTO: volta como `aviso`.
//
// SERVICE_ROLE (BYPASSA RLS) só no passo 2: lê as credenciais do canal e grava o
// status, as duas com `.eq('tenant_id', <id devolvido pela RPC>)` — o id só chega
// aqui depois que a RPC aceitou quem chamou. Depois do arquivamento a empresa some
// até para a Wolf (`is_tenant_member`), por isso não dá para chamar a
// `whatsapp-connect`. Chave de serviço como Bearer é recusada (401).
//
// Erros: 400 `invalid_input` / `nome_nao_confere` / `ja_arquivada` / `empresa_inexistente`;
// 401 `unauthorized`; 403 `papel_negado`; 500 `unexpected`.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { desconectarCanal, type CanalDaEmpresa, type Desconexao } from './desconectar.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Erro da RPC → resposta. Só o código e o prefixo da mensagem (sem eco do corpo). */
function erroDaRpc(e: { code?: string; message?: string }): Response {
  const msg = e.message ?? '';
  if (e.code === '42501') return json({ error: 'papel_negado' }, 403);
  if (e.code === '22023') {
    if (msg.startsWith('nome_nao_confere')) return json({ error: 'nome_nao_confere' }, 400);
    if (msg.includes('ja arquivada')) return json({ error: 'ja_arquivada' }, 400);
    if (msg.includes('inexistente')) return json({ error: 'empresa_inexistente' }, 400);
    return json({ error: 'invalid_input' }, 400);
  }
  console.error(`[archive-tenant] archive_tenant falhou codigo=${e.code ?? '?'}`);
  return json({ error: 'unexpected' }, 500);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const url = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const bearer = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim() ?? '';
  if (!bearer || bearer === serviceKey) return json({ error: 'unauthorized' }, 401);

  const body = await req.json().catch(() => null) as { tenant_id?: unknown; confirm_name?: unknown } | null;
  const tenantId = typeof body?.tenant_id === 'string' ? body.tenant_id.trim() : '';
  const nome = typeof body?.confirm_name === 'string' ? body.confirm_name : '';
  if (!UUID.test(tenantId) || !nome.trim()) return json({ error: 'invalid_input' }, 400);

  // 1. A RPC com o JWT de quem chama: é ela que decide se pode.
  let arquivada: Record<string, unknown>;
  try {
    const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: `Bearer ${bearer}` } },
      auth: { persistSession: false },
    });
    const { data, error } = await userClient.rpc('archive_tenant', { p_tenant_id: tenantId, p_confirm_name: nome });
    if (error) return erroDaRpc(error);
    arquivada = (data ?? {}) as Record<string, unknown>;
  } catch (e) {
    console.error(`[archive-tenant] excecao antes de arquivar: ${e instanceof Error ? e.name : 'erro'}`);
    return json({ error: 'unexpected' }, 500);
  }
  const idArquivado = typeof arquivada.tenant_id === 'string' ? arquivada.tenant_id : tenantId;
  console.log(`[archive-tenant] arquivada tenant=${idArquivado}`);

  // 2. Logout (service_role, só desta empresa). Daqui para baixo a empresa JÁ está
  //    arquivada: qualquer falha vira aviso e a resposta é 200.
  let whatsapp: Desconexao;
  try {
    const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
    const { data: canal, error: canalErr } = await admin
      .from('nina_settings')
      .select('whatsapp_provider, evolution_base_url, evolution_instance_name, evolution_api_key, zapi_instance_id, zapi_token, zapi_client_token')
      .eq('tenant_id', idArquivado)
      .maybeSingle();
    if (canalErr) {
      console.error(`[archive-tenant] leitura do canal falhou tenant=${idArquivado} codigo=${canalErr.code ?? '?'}`);
      whatsapp = { provider: (arquivada.whatsapp_provider as string | null) ?? null, desconectado: false, aviso: 'falha_interna' };
    } else {
      whatsapp = await desconectarCanal(canal as CanalDaEmpresa | null, {
        base: (Deno.env.get('EVOLUTION_BASE_URL') ?? '').replace(/\/+$/, ''),
        chaveGlobal: Deno.env.get('EVOLUTION_GLOBAL_API_KEY') ?? '',
      });
      if (whatsapp.desconectado) {
        const { error: stErr } = await admin.from('nina_settings')
          .update({ whatsapp_connection_status: 'disconnected' })
          .eq('tenant_id', idArquivado);
        if (stErr) console.error(`[archive-tenant] status disconnected NAO gravado tenant=${idArquivado} codigo=${stErr.code ?? '?'}`);
      }
    }
  } catch (e) {
    console.error(`[archive-tenant] excecao no logout tenant=${idArquivado}: ${e instanceof Error ? e.name : 'erro'}`);
    whatsapp = { provider: (arquivada.whatsapp_provider as string | null) ?? null, desconectado: false, aviso: 'falha_interna' };
  }
  console.log(`[archive-tenant] whatsapp tenant=${idArquivado} provider=${whatsapp.provider} desconectado=${whatsapp.desconectado} aviso=${whatsapp.aviso ?? '-'}`);

  return json({ ...arquivada, whatsapp });
});
