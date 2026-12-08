// F143 · o `?secao=` das URLs antigas de Configurações. Módulo próprio, importado só pela
// RotasDaConfiguracao: no urlsAntigas.ts iria para toda rota; junto das abas, as abas baixariam o
// pedaço das rotas (F111). Arquivo puro: o teste em tests/unit importa direto.
/** `?secao=` das URLs antigas (`/settings?secao=…` da main) → o lugar de cada seção. */
const DESTINO_DA_SECAO: Record<string, string> = {
  agente: '/configuracoes/ia/identidade',
  conhecimento: '/configuracoes/ia/como-vende',
  whatsapp: '/configuracoes/whatsapp',
  catalogo: '/catalogo',
  motivos: '/configuracoes/conta#motivos',
  risco: '/configuracoes/conta#risco',
};
export const destinoDaSecao = (secao: string | null): string | null => (secao ? (DESTINO_DA_SECAO[secao] ?? null) : null);
