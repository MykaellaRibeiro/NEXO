// WhatsApp pela API oficial da Meta (`whatsapp_provider = 'cloud_api'`): o que o
// bloco de conexão mostra. Módulo sem import de propósito: o teste roda no Deno.
//
// `cloud_api` é o PADRÃO da coluna (20260714152224:11): empresa que nunca
// configurou o WhatsApp também está nele. Por isso (tech lead, 11/11, urgente):
// - Só com credencial COMPLETA (`tem_whatsapp_access_token`,
//   `tem_whatsapp_app_secret` e `phone_number_id`) a tela diz "Conectado pela
//   API oficial" e esconde o QR.
// - Sem credencial completa: `null` = o fluxo de QR/código de uma empresa nova
//   (o `start` da whatsapp-connect troca o provedor para evolution).
// - Atendente lê a view `nina_settings_public`, que não traz o segredo do app:
//   com `whatsapp_conectado` (phone_number_id + token) a tela diz que a empresa
//   usa a API oficial, sem afirmar estado (`sem_acesso`) e sem QR; sem ele, o
//   fluxo de QR (AT-1: o atendente conecta).
// A tela só LÊ presença (`tem_*`) e o final já mascarado no servidor
// (`whatsapp_numero_final`, 20261112010000) — nunca token, segredo, número
// completo nem phone_number_id (Codex R5 item 14).
//
// `final` (4 últimos dígitos do número): EXCEÇÃO PERMITIDA pelo tech lead
// (Codex R4 item 11). É o número DA PRÓPRIA EMPRESA, não dado de lead, e a tela
// só o mostra a owner/admin no estado `conectado` (nunca o número inteiro).
export type EstadoApiOficial = { estado: 'conectado' | 'sem_acesso'; final: string | null };

export function estadoDaApiOficial(s: {
  provider: string | null;
  temToken: boolean | null;
  temAppSecret: boolean | null;
  /** `tem_whatsapp_phone_number_id`. */
  temPhoneNumberId: boolean | null;
  /** `whatsapp_numero_final`: os 4 últimos dígitos, mascarado no servidor (só owner/admin). */
  numeroFinal: string | null;
  /** Só do atendente: `nina_settings_public.whatsapp_conectado`. */
  conectadoNaView?: boolean | null;
}): EstadoApiOficial | null {
  if (s.provider !== 'cloud_api') return null;
  const final = s.numeroFinal?.trim() || null;
  // Atendente: presença do segredo desconhecida (`null`); nunca o final do número.
  if (s.temToken === null || s.temAppSecret === null) {
    return s.conectadoNaView === true ? { estado: 'sem_acesso', final: null } : null;
  }
  const completa = s.temToken && s.temAppSecret && s.temPhoneNumberId === true;
  return completa ? { estado: 'conectado', final } : null;
}
