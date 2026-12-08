// Nomes que o gerador de prompt (PromptGeneratorSheet) traz prontos. Módulo sem
// import de propósito: o teste roda no Deno, fora do Vite.
//
// Traz o que houver, cada nome por si: com só um dos dois salvo, ele vem e o
// outro fica como está (antes, faltando um, nenhum vinha). Os nomes chegam de
// quem abre o gerador (Configurações -> Agente, wizard), lidos do tenant aberto.
export function comNomesDaEmpresa<T extends { company_name: string; sdr_name: string }>(
  form: T,
  nomes: { empresa?: string | null; agente?: string | null },
): T {
  const empresa = nomes.empresa?.trim() ?? '';
  const agente = nomes.agente?.trim() ?? '';
  if (!empresa && !agente) return form;
  return { ...form, ...(empresa ? { company_name: empresa } : {}), ...(agente ? { sdr_name: agente } : {}) };
}
