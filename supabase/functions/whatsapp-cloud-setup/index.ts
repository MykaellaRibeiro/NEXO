import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveTenantContext } from "../_shared/auth.ts";
import {
  assinarAppNaWaba, conferirToken, consultarNumero, ErroMeta, exigirTokenDeSistema, novoVerifyToken, validarCredenciais,
} from "../_shared/meta-credenciais.ts";

/**
 * API OFICIAL (Cloud API) DE UMA EMPRESA, PELA TELA (tech lead, 13/11; Cliente B).
 *
 * Quem: JWT do usuario (service_role recusada) + `has_tenant_role(owner, admin)` na empresa do
 * corpo. A equipe Wolf entra como `admin` nas empresas migradas.
 *
 * Corpo: { tenant_id, app_id, app_secret, phone_number_id, waba_id, access_token }.
 * Valida como o script de migracao (mesmo modulo, `_shared/meta-credenciais.ts`): /debug_token com
 * app_id|app_secret (confere o segredo), token de USUARIO DE SISTEMA que NAO expira e com acesso a
 * WABA, GET do phone_number_id com o token; recusa phone_number_id de outra empresa. Grava na
 * linha da empresa: provider cloud_api, as 5 credenciais, um verify token novo, status connected.
 * A IA (`is_active` / `auto_response_enabled`) NAO muda.
 *
 * Resposta: SO { ok, webhook_url, verify_token } — o verify token aparece UMA vez, aqui (vai no
 * webhook do app Meta). Nunca devolve nem loga token, segredo, ids, numero ou a mensagem da
 * Graph; o log leva tenant, codigo e HTTP.
 *
 * `service_role` BYPASSA RLS a partir do client `admin`. A tranca de tenant e o `ctx.tenantId`
 * provado pelo `resolveTenantContext` + `has_tenant_role`; o UPDATE filtra por ele.
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

/** Mensagens prontas para a tela, por codigo. */
export const MENSAGENS: Record<string, string> = {
  campos_invalidos: 'Confira os campos: os ids têm só números e o app secret tem 32 caracteres.',
  segredo_errado: 'O App ID ou o App Secret não conferem. Copie os dois de novo do app da Meta (Configurações do app → Básico).',
  token_invalido: 'O token de acesso não é válido. Gere um token novo do usuário de sistema.',
  token_de_outro_app: 'O token de acesso é de outro app da Meta. Gere o token no mesmo app do App ID informado.',
  token_de_usuario: 'Este é um token de usuário: ele vence e cai quando a senha muda. Gere um token de usuário de sistema (Business Manager → Usuários do sistema).',
  token_desconhecido: 'O token não é de usuário de sistema. Gere um token de usuário de sistema (Business Manager → Usuários do sistema).',
  token_expira: 'O token de sistema tem validade. Gere um token de usuário de sistema com validade "Nunca".',
  waba_sem_acesso: 'O token não tem acesso a esta conta do WhatsApp Business (WABA). Dê a permissão ao usuário de sistema e gere o token de novo.',
  numero_nao_encontrado: 'O Phone Number ID não foi encontrado para este token. Confira o número no WhatsApp Manager.',
  numero_fora_da_waba: 'O número não está nesta conta do WhatsApp Business. Use o ID da conta onde o número aparece (Gerenciador do WhatsApp → Contas).',
  numero_de_outra_empresa: 'Este número já está ligado a outra empresa no Nexo.',
  graph_indisponivel: 'A Meta não respondeu agora. Tente de novo em alguns minutos.',
  assinatura_recusada: 'A Meta não deixou ligar o Nexo para receber as mensagens desta conta do WhatsApp Business (WABA). Confira se o usuário de sistema pode gerenciar a conta e tente de novo.',
  sem_configuracao: 'Esta empresa ainda não tem a configuração inicial. Fale com o suporte.',
};

const STATUS: Record<string, number> = {
  campos_invalidos: 400, segredo_errado: 400, token_invalido: 400, token_de_outro_app: 400, token_de_usuario: 400,
  token_desconhecido: 400, token_expira: 400, waba_sem_acesso: 400, numero_nao_encontrado: 400, numero_fora_da_waba: 400, assinatura_recusada: 400,
  numero_de_outra_empresa: 409, graph_indisponivel: 502, sem_configuracao: 500,
};

class Recusa extends Error {
  constructor(readonly codigo: string) { super(codigo); }
}

// `Deno.serve` (e nao o `serve` do std@0.168): o teste (index.test.ts) troca `Deno.serve` para
// pegar o handler, como no whatsapp-connect.
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  const json = (payload: Record<string, unknown>, status: number) =>
    new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  const recusar = (codigo: string) => json({ error: codigo, message: MENSAGENS[codigo] }, STATUS[codigo] ?? 400);

  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  try {
    const body = await req.json().catch(() => null);
    const { ctx, response } = await resolveTenantContext(req, body, corsHeaders, '[whatsapp-cloud-setup]');
    if (!ctx) return response;

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    // Daqui para baixo BYPASSA RLS.
    const admin = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    const { data: pode, error: papelErr } = await admin.rpc('has_tenant_role', {
      _tenant_id: ctx.tenantId, _roles: ['owner', 'admin'], _user_id: ctx.userId,
    });
    if (papelErr || pode !== true) {
      console.warn(`[whatsapp-cloud-setup] tenant=${ctx.tenantId} recusado: sem papel owner/admin`);
      return json({ error: 'forbidden' }, 403);
    }

    try {
      const { tenant_id: _t, ...campos } = (body ?? {}) as Record<string, unknown>;
      const cred = validarCredenciais(campos, 'no pedido');

      // Graph: numero existe para o token; token valido, deste app (confere o segredo), de sistema,
      // sem validade, com acesso a WABA.
      await consultarNumero(fetch, cred.phone_number_id, cred.access_token);
      const tok = await conferirToken(fetch, cred);
      exigirTokenDeSistema(tok); // recusa usuario, validade (token_expira) e WABA sem acesso provado

      // Numero de OUTRA empresa: recusa antes de gravar (o indice unico tambem recusaria).
      const { count: outros, error: outrosErr } = await admin.from('nina_settings')
        .select('tenant_id', { count: 'exact', head: true })
        .eq('whatsapp_phone_number_id', cred.phone_number_id).neq('tenant_id', ctx.tenantId);
      if (outrosErr) throw outrosErr;
      if ((outros ?? 0) > 0) throw new Recusa('numero_de_outra_empresa');

      // A empresa tem de ter a linha em nina_settings ANTES do POST na Meta: sem ela o UPDATE la
      // embaixo grava 0 linhas, e o app ficaria ligado a WABA sem nada gravado (revisao do PR #14).
      const { count: linha, error: linhaErr } = await admin.from('nina_settings')
        .select('tenant_id', { count: 'exact', head: true })
        .eq('tenant_id', ctx.tenantId);
      if (linhaErr) throw linhaErr;
      if ((linha ?? 0) !== 1) throw new Recusa('sem_configuracao');

      // e104: liga o app a WABA (o webhook so recebe as mensagens dela com isto) ANTES de gravar:
      // recusa = nao grava (assinatura_recusada); Meta fora = graph_indisponivel.
      await assinarAppNaWaba(fetch, cred);

      // Verify token novo, so desta empresa (o handshake acha a empresa por ele).
      let verify = novoVerifyToken();
      for (let i = 0; i < 3; i++) {
        const { count, error } = await admin.from('nina_settings').select('tenant_id', { count: 'exact', head: true })
          .eq('whatsapp_verify_token', verify).neq('tenant_id', ctx.tenantId);
        if (error) throw error;
        if (!count) break;
        verify = novoVerifyToken();
      }

      const { data: gravadas, error: gravarErr } = await admin.from('nina_settings')
        .update({
          whatsapp_provider: 'cloud_api',
          whatsapp_phone_number_id: cred.phone_number_id,
          whatsapp_business_account_id: cred.waba_id,
          whatsapp_access_token: cred.access_token,
          whatsapp_app_secret: cred.app_secret,
          whatsapp_verify_token: verify,
          whatsapp_connection_status: 'connected',
          whatsapp_connected_at: new Date().toISOString(),
        })
        .eq('tenant_id', ctx.tenantId)
        .select('tenant_id');
      if (gravarErr) {
        if ((gravarErr as { code?: string }).code === '23505') throw new Recusa('numero_de_outra_empresa');
        throw gravarErr;
      }
      if ((gravadas ?? []).length !== 1) throw new Recusa('sem_configuracao');

      console.log(`[whatsapp-cloud-setup] tenant=${ctx.tenantId} gravado: cloud_api, credenciais conferidas, verify token novo`);
      return json({ ok: true, webhook_url: `${supabaseUrl}/functions/v1/whatsapp-webhook`, verify_token: verify }, 200);
    } catch (e) {
      const codigo = e instanceof ErroMeta || e instanceof Recusa ? e.codigo : null;
      if (codigo) {
        console.warn(`[whatsapp-cloud-setup] tenant=${ctx.tenantId} recusado: ${codigo}`);
        return recusar(codigo);
      }
      throw e;
    }
  } catch (e) {
    // So o nome e o codigo: a mensagem de um erro pode ecoar o corpo.
    const code = (e as { code?: unknown })?.code;
    console.error(`[whatsapp-cloud-setup] erro: ${e instanceof Error ? e.name : 'erro'}${typeof code === 'string' ? ` code=${code}` : ''}`);
    return json({ error: 'unexpected', message: 'Não foi possível salvar agora. Tente de novo.' }, 500);
  }
});
