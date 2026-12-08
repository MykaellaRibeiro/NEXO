// O que a tela mostra como nome da empresa e nome da IA (useCompanySettings).
// Módulo sem import de propósito: o teste roda no Deno, fora do Vite.
//
// Sempre da empresa ABERTA (§8 127): nome lido de outra empresa (resposta que
// chegou depois de trocar de empresa) não vale. Vazio não vira texto inventado
// ("Sua Empresa"/"Agente", que o gerador de prompt chegava a gravar):
// - empresa: `company_name`; vazio -> o nome da empresa aberta em `tenants`, o
//   mesmo do seletor e o que a whatsapp-connect usa como nome da conexão quando
//   ela vem vazia; sem empresa aberta -> vazio.
// - IA: `sdr_name`; vazio -> vazio (o Atendimento mostra só "IA").
export function nomesParaTela(
  lido: { tenantId: string; companyName: string | null; sdrName: string | null } | null,
  aberta: { id: string; name?: string | null } | null,
): { companyName: string; sdrName: string } {
  if (!aberta) return { companyName: '', sdrName: '' };
  const daAberta = lido && lido.tenantId === aberta.id ? lido : null;
  return {
    companyName: daAberta?.companyName?.trim() || aberta.name?.trim() || '',
    sdrName: daAberta?.sdrName?.trim() || '',
  };
}
