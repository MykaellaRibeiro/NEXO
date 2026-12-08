// PLANO §8 item 51 (H07): a `validate-setup` roda com service_role e lia
// `nina_settings` com `select('*')`, ou seja, toda credencial do tenant, de todo
// provedor. Agora lê em dois passos: primeiro as colunas sem segredo (com o
// `whatsapp_provider`), depois só as credenciais do provedor ativo, porque a
// conferência de status manda o token inteiro ao provedor (Z-API, Evolution,
// Graph). Nunca entram: `elevenlabs_api_key`, `evolution_webhook_secret`,
// `whatsapp_verify_token`, nem as credenciais dos outros provedores.

export const COLUNAS_SEM_SEGREDO =
  'company_name, sdr_name, whatsapp_provider, system_prompt_override, business_hours_start, business_hours_end';

/** Igual ao encadeamento do handler: o que não é `zapi` nem `evolution` cai no ramo da Cloud API (inclusive `stub`). */
export function colunasDoProvedor(provider: string | null | undefined): string {
  if (provider === 'zapi') return 'zapi_instance_id, zapi_token, zapi_client_token';
  if (provider === 'evolution') return 'evolution_base_url, evolution_instance_name, evolution_api_key';
  return 'whatsapp_phone_number_id, whatsapp_access_token';
}

export const COLUNAS_DO_PERFIL = 'full_name';
