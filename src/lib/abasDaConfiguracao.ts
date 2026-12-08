// F143 · as abas de Sua IA e de Atendimento (uma por item do hub, cada uma com a URL dela).
// Arquivo puro: o teste em tests/unit importa direto. O `?secao=` antigo fica em secaoAntiga.ts:
// aqui, o pedaço das rotas de Configurações iria para cada aba (F111).

export interface Aba {
  id: string;
  rotulo: string;
  para: string;
}

/** Sua IA: três abas da página. */
export const ABAS_DA_IA: Aba[] = [
  { id: 'identidade', rotulo: 'Identidade', para: '/configuracoes/ia/identidade' },
  { id: 'como-vende', rotulo: 'Como ela vende', para: '/configuracoes/ia/como-vende' },
  { id: 'como-fala', rotulo: 'Como ela fala', para: '/configuracoes/ia/como-fala' },
];

export const ABAS_DO_ATENDIMENTO: Aba[] = [
  { id: 'perguntas', rotulo: 'Perguntas', para: '/configuracoes/atendimento/perguntas' },
  { id: 'horario', rotulo: 'Horário', para: '/configuracoes/atendimento/horario' },
  { id: 'mensagens', rotulo: 'Mensagens', para: '/configuracoes/atendimento/mensagens' },
  { id: 'follow-up', rotulo: 'Follow-up', para: '/configuracoes/atendimento/follow-up' },
];

/** A aba de `id`, se existe na lista. */
export const abaValida = (abas: Aba[], id: string | undefined): Aba | null => abas.find((a) => a.id === id) ?? null;
