// Funções do front novo só das rotas de Configurações (regra da tech lead de 13/11,
// PLANO-FRONT F109): importadas só por elas, para não pesar no `api.ts` que todas as rotas
// baixam. As mesmas exigências do bloco "Front novo" do api.ts: marcador literal, try no
// corpo inteiro, `{ ok }`, filtro de tenant, colunas explícitas e log só com o código.
// Nenhuma credencial passa por aqui (D18.3a): a conexão é só estado e ação na Edge.
import { supabase } from '@/integrations/supabase/client';

/** O `error` do corpo de uma Edge que respondeu fora de 2xx (o supabase-js guarda a
 *  resposta em `context`); nunca o texto cru. */
async function codigoDaEdge(error: unknown): Promise<string | null> {
  try {
    const context = (error as { context?: unknown } | null)?.context;
    if (!(context instanceof Response)) return null;
    const corpo = (await context.json().catch(() => null)) as { error?: unknown } | null;
    return typeof corpo?.error === 'string' ? corpo.error : null;
  } catch {
    return null;
  }
}

/** Código do erro do PostgREST, sem o objeto (o log nunca leva o erro cru). */
const codigoDoErro = (e: unknown): string | null =>
  e && typeof e === 'object' && 'code' in e ? String((e as { code?: unknown }).code) : null;

/** Aviso do webhook da instância (QR-3), por `webhook_alerta` da `whatsapp-connect`. */
const AVISO_DO_WEBHOOK: Record<string, string> = {
  outro_destino: 'O webhook desta instância aponta para outro lugar. Fale com o suporte da Wolf.',
  sem_segredo: 'O recebimento de mensagens desta instância não está configurado. Abra Configuração avançada e clique em Salvar e reconfigurar webhook.',
};

export interface ConexaoDoWhatsapp {
  conectado: boolean;
  /** Os 4 últimos dígitos do número conectado (`phone_final`); nunca o número inteiro. */
  final: string | null;
  /** Texto do aviso do webhook da instância, quando a Edge manda um. */
  alertaDoWebhook: string | null;
}

/** D18.3a: o estado ao vivo da conexão (Evolution), sem QR e sem recriar a instância
 *  (`action: 'status'`, `com_qr: false`), com o tenant no corpo; a Edge confere o papel.
 *  Nunca lança. */
// Front novo · igual a src/components/settings/WhatsAppConexao.tsx:66-77
export async function lerConexaoDoWhatsapp(tenantId: string): Promise<{ ok: true; conexao: ConexaoDoWhatsapp } | { ok: false; error: string }> {
  try {
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { data, error } = await supabase.functions.invoke<Record<string, unknown>>('whatsapp-connect', {
      body: { tenant_id: tenantId, action: 'status', com_qr: false },
    });
    if (error) {
      const codigo = await codigoDaEdge(error);
      console.error('[API] lerConexaoDoWhatsapp falhou:', { codigo });
      return { ok: false, error: codigo ?? 'unknown' };
    }
    if (!data || typeof data !== 'object' || data.error) {
      console.error('[API] lerConexaoDoWhatsapp falhou:', { codigo: typeof data?.error === 'string' ? data.error : null });
      return { ok: false, error: 'unknown' };
    }
    const final = typeof data.phone_final === 'string' && data.phone_final ? data.phone_final : null;
    const alerta = typeof data.webhook_alerta === 'string' ? (AVISO_DO_WEBHOOK[data.webhook_alerta] ?? null) : null;
    return { ok: true, conexao: { conectado: data.status === 'connected', final, alertaDoWebhook: alerta } };
  } catch {
    console.error('[API] lerConexaoDoWhatsapp falhou:', { codigo: 'lançou' });
    return { ok: false, error: 'unknown' };
  }
}

/** D18.3a: desconectar o WhatsApp da empresa (`action: 'disconnect'`). Só owner e admin:
 *  a Edge recusa o atendente com 403 (AT-1); a tela só esconde o botão. Nunca lança. */
// Front novo · igual a src/components/settings/WhatsAppConexao.tsx:84-92
export async function desconectarWhatsapp(tenantId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { error } = await supabase.functions.invoke('whatsapp-connect', { body: { tenant_id: tenantId, action: 'disconnect' } });
    if (error) {
      const codigo = await codigoDaEdge(error);
      console.error('[API] desconectarWhatsapp falhou:', { codigo });
      return { ok: false, error: codigo ?? 'unknown' };
    }
    return { ok: true };
  } catch {
    console.error('[API] desconectarWhatsapp falhou:', { codigo: 'lançou' });
    return { ok: false, error: 'unknown' };
  }
}

// ---------- D18.3b · configuração avançada (owner/admin; o atendente só lê) ----------

/** O que a configuração avançada mostra. Credencial nunca: só PRESENÇA (`tem_*`), como a
 *  main (ApiSettings.tsx:47-62). Os campos de credencial da tela abrem sempre vazios. */
export interface ConfiguracaoDoWhatsapp {
  /** `whatsapp_provider` como está gravado (zapi, evolution, cloud_api, stub ou null). */
  provedor: string | null;
  zapiInstanceId: string | null;
  evolutionBaseUrl: string | null;
  evolutionInstanceName: string | null;
  presenca: { zapiToken: boolean; zapiClientToken: boolean; evolutionApiKey: boolean };
  /** API oficial: presença do token, do segredo do app e do phone_number_id, e o final
   *  mascarado no servidor. `null` = o atendente (a view não traz o segredo). */
  apiOficial: { temToken: boolean | null; temAppSecret: boolean | null; temPhoneNumberId: boolean | null; numeroFinal: string | null; conectadoNaView: boolean | null };
}

/** D18.3b: lê a configuração do WhatsApp da empresa. Owner/admin pela tabela
 *  `nina_settings` (colunas explícitas e as presenças `tem_*`, filtradas: zero byte de
 *  credencial na resposta); o atendente pela view `nina_settings_public` (H06). Sem
 *  linha = `null`. Nunca lança. */
// Front novo · igual a src/components/settings/ApiSettings.tsx:263-404
export async function lerConfiguracaoDoWhatsapp(
  tenantId: string,
  comoAtendente: boolean,
): Promise<{ ok: true; config: ConfiguracaoDoWhatsapp | null } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    if (!tenantId) return { ok: false, error: 'unknown' };
    if (comoAtendente) {
      const { data, error } = await supabase
        .from('nina_settings_public')
        .select('id, whatsapp_provider, zapi_instance_id, evolution_base_url, evolution_instance_name, whatsapp_conectado')
        .eq('tenant_id', tenantId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return { ok: true, config: null };
      const linha = data as Record<string, unknown>;
      const conectado = linha.whatsapp_conectado === true;
      return {
        ok: true,
        config: {
          provedor: (linha.whatsapp_provider as string | null) ?? null,
          zapiInstanceId: (linha.zapi_instance_id as string | null) ?? null,
          evolutionBaseUrl: (linha.evolution_base_url as string | null) ?? null,
          evolutionInstanceName: (linha.evolution_instance_name as string | null) ?? null,
          presenca: { zapiToken: conectado && linha.whatsapp_provider === 'zapi', zapiClientToken: conectado && linha.whatsapp_provider === 'zapi', evolutionApiKey: conectado && linha.whatsapp_provider === 'evolution' },
          apiOficial: { temToken: null, temAppSecret: null, temPhoneNumberId: null, numeroFinal: null, conectadoNaView: conectado },
        },
      };
    }
    // `string` de propósito: as colunas `tem_*` ainda não estão todas nos tipos gerados.
    const COLUNAS_API_OFICIAL: string = 'tem_whatsapp_access_token, tem_whatsapp_app_secret, tem_whatsapp_phone_number_id, whatsapp_numero_final';
    const presente = (coluna: string) => supabase.from('nina_settings').select('id').eq('tenant_id', tenantId).eq(coluna as 'tem_zapi_token', true).maybeSingle();
    const [principal, zapiToken, zapiClientToken, evolutionKey, apiOficial] = await Promise.all([
      supabase.from('nina_settings').select('id, whatsapp_provider, zapi_instance_id, evolution_base_url, evolution_instance_name').eq('tenant_id', tenantId).maybeSingle(),
      presente('tem_zapi_token'),
      presente('tem_zapi_client_token'),
      presente('tem_evolution_api_key'),
      supabase.from('nina_settings').select(COLUNAS_API_OFICIAL).eq('tenant_id', tenantId).maybeSingle(),
    ]);
    const erro = principal.error ?? zapiToken.error ?? zapiClientToken.error ?? evolutionKey.error ?? apiOficial.error;
    if (erro) throw erro;
    if (!principal.data) return { ok: true, config: null };
    const linha = principal.data as Record<string, unknown>;
    const ao = (apiOficial.data ?? {}) as Record<string, unknown>;
    return {
      ok: true,
      config: {
        provedor: (linha.whatsapp_provider as string | null) ?? null,
        zapiInstanceId: (linha.zapi_instance_id as string | null) ?? null,
        evolutionBaseUrl: (linha.evolution_base_url as string | null) ?? null,
        evolutionInstanceName: (linha.evolution_instance_name as string | null) ?? null,
        presenca: { zapiToken: Boolean(zapiToken.data), zapiClientToken: Boolean(zapiClientToken.data), evolutionApiKey: Boolean(evolutionKey.data) },
        apiOficial: {
          temToken: ao.tem_whatsapp_access_token === true,
          temAppSecret: ao.tem_whatsapp_app_secret === true,
          temPhoneNumberId: ao.tem_whatsapp_phone_number_id === true,
          numeroFinal: typeof ao.whatsapp_numero_final === 'string' ? ao.whatsapp_numero_final : null,
          conectadoNaView: null,
        },
      },
    };
  } catch (e) {
    const code = codigoDoErro(e);
    console.error('[API] lerConfiguracaoDoWhatsapp falhou:', { code });
    return { ok: false, error: code === '42501' ? 'forbidden' : 'unknown' };
  }
}

/** O que a tela manda salvar. Credencial só quando foi DIGITADA nesta visita (vazio =
 *  manter a gravada). `provedor: null` = provedor que a tela não edita (cloud_api, stub):
 *  só o `updated_at`, sem tocar no canal. */
export interface ConfiguracaoParaSalvar {
  provedor: 'zapi' | 'evolution' | null;
  zapiInstanceId?: string | null;
  zapiToken?: string;
  zapiClientToken?: string;
  evolutionBaseUrl?: string | null;
  evolutionInstanceName?: string | null;
  evolutionApiKey?: string;
}

/** D18.3b: grava a configuração do WhatsApp (owner/admin; a RLS de `nina_settings` recusa
 *  os outros). O `zapi_webhook_url` não vem da tela: um UPDATE que omite a coluna não a
 *  zera (a main relia e regravava igual). `.select('id')` para saber que gravou. Nunca
 *  lança; o log nunca leva o corpo (que pode ter credencial). */
// Front novo · igual a src/components/settings/ApiSettings.tsx:410-528
export async function salvarConfiguracaoDoWhatsapp(tenantId: string, c: ConfiguracaoParaSalvar): Promise<{ ok: true } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    if (!tenantId) return { ok: false, error: 'unknown' };
    const agora = new Date().toISOString();
    const payload: Record<string, unknown> =
      c.provedor === 'evolution'
        ? {
            whatsapp_provider: 'evolution',
            evolution_base_url: c.evolutionBaseUrl ?? null,
            evolution_instance_name: c.evolutionInstanceName ?? null,
            ...(c.evolutionApiKey ? { evolution_api_key: c.evolutionApiKey } : {}),
            updated_at: agora,
          }
        : c.provedor === 'zapi'
          ? {
              whatsapp_provider: 'zapi',
              zapi_instance_id: c.zapiInstanceId ?? null,
              ...(c.zapiToken ? { zapi_token: c.zapiToken } : {}),
              ...(c.zapiClientToken ? { zapi_client_token: c.zapiClientToken } : {}),
              updated_at: agora,
            }
          : { updated_at: agora };
    const { data, error } = await supabase.from('nina_settings').update(payload as never).eq('tenant_id', tenantId).select('id').maybeSingle();
    if (error) throw error;
    // A RLS esconde a linha de quem não pode: sem linha = não gravou.
    if (!data) return { ok: false, error: 'forbidden' };
    return { ok: true };
  } catch (e) {
    const code = codigoDoErro(e);
    console.error('[API] salvarConfiguracaoDoWhatsapp falhou:', { code });
    return { ok: false, error: code === '42501' ? 'forbidden' : 'unknown' };
  }
}

const MOTIVO_DO_WEBHOOK: Record<string, string> = {
  sem_empresa_ativa: 'A empresa ativa ainda não foi carregada — recarregue a página.',
  settings_not_found: 'Esta empresa ainda não tem configuração gravada.',
  settings_lookup_failed: 'Não foi possível ler a configuração desta empresa.',
};

/** D18.3b: a URL do webhook, montada NO SERVIDOR (`get-webhook-url`). Sem URL, o motivo
 *  dela como texto (na Evolution, "registrado automaticamente"). Nunca lança. */
// Front novo · igual a src/components/settings/ApiSettings.tsx:198-245
export async function lerUrlDoWebhook(tenantId: string): Promise<{ url: string | null; motivo: string | null }> {
  try {
    if (!tenantId) return { url: null, motivo: null };
    const { data, error } = await supabase.functions.invoke<Record<string, unknown>>('get-webhook-url', { body: { tenant_id: tenantId } });
    const codigo = typeof data?.error === 'string' ? data.error : error ? await codigoDaEdge(error) : null;
    if (codigo || error) {
      console.error('[API] lerUrlDoWebhook falhou:', { codigo });
      return { url: null, motivo: (codigo && MOTIVO_DO_WEBHOOK[codigo]) || 'Não foi possível carregar a URL do webhook agora.' };
    }
    return { url: typeof data?.webhook_url === 'string' ? data.webhook_url : null, motivo: typeof data?.motivo === 'string' ? data.motivo : null };
  } catch {
    console.error('[API] lerUrlDoWebhook falhou:', { codigo: 'lançou' });
    return { url: null, motivo: 'Não foi possível carregar a URL do webhook agora.' };
  }
}

const FRASE_DO_REGISTRO: Record<string, string> = {
  evolution_not_configured: 'Webhook não registrado: a configuração da Evolution chegou incompleta ao servidor.',
  evolution_unauthorized: 'Webhook não registrado: o servidor Evolution recusou a API Key (401/403).',
  instance_not_found: 'Webhook não registrado: instância não encontrada no servidor Evolution. Confira o Nome da Instância: ele diferencia maiúsculas e pode conter espaços.',
  webhook_set_failed: 'Webhook não registrado: o servidor Evolution não confirmou a gravação. As credenciais foram salvas; salve de novo para re-registrar.',
};

/** D18.3b: registra o webhook na instância Evolution (`evolution-setup-webhook`), depois de
 *  salvar. Recusa = a frase da tela pelo código. Nunca lança. */
// Front novo · igual a src/components/settings/ApiSettings.tsx:565-619
export async function registrarWebhookDaEvolution(tenantId: string): Promise<{ ok: true; segredoGerado: boolean } | { ok: false; mensagem: string }> {
  try {
    if (!tenantId) return { ok: false, mensagem: 'Configurações salvas, mas o webhook não foi registrado na Evolution.' };
    const { data, error } = await supabase.functions.invoke<Record<string, unknown>>('evolution-setup-webhook', { body: { tenant_id: tenantId } });
    if (data?.ok === true) return { ok: true, segredoGerado: data.secret_gerado === true };
    const codigo = typeof data?.error === 'string' ? data.error : error ? await codigoDaEdge(error) : null;
    console.error('[API] registrarWebhookDaEvolution falhou:', { codigo });
    return { ok: false, mensagem: (codigo && FRASE_DO_REGISTRO[codigo]) || 'Configurações salvas, mas o webhook não foi registrado na Evolution. Tente salvar de novo.' };
  } catch {
    console.error('[API] registrarWebhookDaEvolution falhou:', { codigo: 'lançou' });
    return { ok: false, mensagem: 'Configurações salvas, mas o webhook não foi registrado na Evolution.' };
  }
}

/** Código do log do teste de envio, de uma lista FIXA pelo status HTTP da resposta. O `error` da
 *  `test-whatsapp-message` é texto livre (ecoa o provedor e a mensagem do banco), então nunca é
 *  usado como código. */
const CODIGO_DO_TESTE: Record<number, string> = { 400: 'recusado', 401: 'sem_sessao', 403: 'sem_permissao', 500: 'falha_no_servidor' };
const codigoDoTeste = (error: unknown): string => {
  const context = (error as { context?: unknown } | null)?.context;
  return (context instanceof Response && CODIGO_DO_TESTE[context.status]) || 'sem_resposta';
};

/** D18.3b: manda uma mensagem de teste pelo canal configurado (`test-whatsapp-message`).
 *  A recusa vira frase fixa na tela. O `error` da Edge é texto livre (pode ecoar dado do
 *  provedor e do banco): não vai para a tela nem para o log; o log leva só um código da lista
 *  fixa `CODIGO_DO_TESTE` (pelo status HTTP), `sem_sucesso` ou `lançou`. Nunca lança. */
// Front novo · igual a src/components/settings/ApiSettings.tsx:687-718
export async function testarEnvioDoWhatsapp(tenantId: string, telefone: string, mensagem: string): Promise<{ ok: true } | { ok: false }> {
  try {
    if (!tenantId) return { ok: false };
    const { data, error } = await supabase.functions.invoke<Record<string, unknown>>('test-whatsapp-message', {
      body: { tenant_id: tenantId, phone_number: telefone, message: mensagem },
    });
    if (error || data?.success !== true) {
      console.error('[API] testarEnvioDoWhatsapp falhou:', { codigo: error ? codigoDoTeste(error) : 'sem_sucesso' });
      return { ok: false };
    }
    return { ok: true };
  } catch {
    console.error('[API] testarEnvioDoWhatsapp falhou:', { codigo: 'lançou' });
    return { ok: false };
  }
}
