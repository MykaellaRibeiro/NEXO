// Preco de cada modelo que o NEXO chama (e93, 24/11/2026). Fonte UNICA do custo de IA:
// o `custo_usd` de `ai_usage` sai daqui (`_shared/uso-ia.ts`).
//
// Anthropic, US$ por MILHAO de tokens. Fonte: https://platform.claude.com/docs/en/about-claude/pricing
// (tabela "Model pricing"), lida em 24/11/2026:
//   Claude Opus 5      entrada $5    cache 5 min $6.25  cache 1 h $10  leitura de cache $0.50  saida $25
//   Claude Sonnet 5.5  entrada $2    cache 5 min $2.50  cache 1 h $4    leitura de cache $0.10  saida $10
// A pagina nomeia o modelo pelo nome de exibicao; o id da API (`claude-opus-5`...) e o que o
// codigo manda no `model`. Ferramenta web_fetch: "no additional cost", so os tokens.
//
// xAI, US$ por HORA de audio. Fonte: https://docs.x.ai/docs/models ("Voice Pricing":
// "Speech to Text | $0.10 / hr (REST)"), lida em 24/11/2026. Arredondamento e minimo
// cobrado: a pagina nao diz; a conta aqui e proporcional aos segundos.
//
// So entram os modelos com preco CONFERIDO na pagina. Modelo fora daqui: `custo_usd` null e
// log `modelo_sem_preco` (nunca chute). Preco mudou na pagina: muda aqui, com a data.
//
// FORA DESTE ARQUIVO, POR ENQUANTO: `insights-generate/insights.ts` (PRECO, Sonnet 5.5) ainda
// tem a propria constante; passa a ler daqui depois que o PR #5 entrar (§8).

export interface PrecoTokens {
  entrada: number;
  saida: number;
  cache_escrita_5m: number;
  cache_escrita_1h: number;
  cache_leitura: number;
}

export const PRECOS_ANTHROPIC: Readonly<Record<string, PrecoTokens>> = {
  'claude-opus-5': { entrada: 5, saida: 25, cache_escrita_5m: 6.25, cache_escrita_1h: 10, cache_leitura: 0.5 },
  'claude-sonnet-5-5': { entrada: 2, saida: 10, cache_escrita_5m: 2.5, cache_escrita_1h: 4, cache_leitura: 0.1 },
};

/** Id gravado em `ai_usage.modelo` para a transcricao (POST https://api.x.ai/v1/stt, REST). */
export const MODELO_STT = 'grok-stt';
export const PRECOS_AUDIO_POR_HORA: Readonly<Record<string, number>> = {
  [MODELO_STT]: 0.1,
};

/** O `usage` da resposta da Anthropic, so os numeros que entram na conta. */
export interface UsageAnthropic {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const arredonda = (v: number): number => Math.round(v * 1e6) / 1e6;

/**
 * Custo em US$ de uma resposta da Anthropic. `null` quando nao da para saber sem chutar:
 * modelo sem preco, ou cache escrito sem a divisao 5 min / 1 h (os precos sao diferentes).
 */
export function custoAnthropic(modelo: string, usage: UsageAnthropic | null | undefined): number | null {
  const p = PRECOS_ANTHROPIC[modelo];
  if (!p || !usage) return null;
  const escrita = n(usage.cache_creation_input_tokens);
  const e5m = n(usage.cache_creation?.ephemeral_5m_input_tokens);
  const e1h = n(usage.cache_creation?.ephemeral_1h_input_tokens);
  if (escrita > 0 && e5m + e1h !== escrita) return null;
  const total = n(usage.input_tokens) * p.entrada + n(usage.output_tokens) * p.saida
    + e5m * p.cache_escrita_5m + e1h * p.cache_escrita_1h + n(usage.cache_read_input_tokens) * p.cache_leitura;
  return arredonda(total / 1e6);
}

/** Custo em US$ de `segundos` de audio transcrito. `null` sem preco ou sem os segundos. */
export function custoAudio(modelo: string, segundos: number | null | undefined): number | null {
  const porHora = PRECOS_AUDIO_POR_HORA[modelo];
  if (porHora === undefined || typeof segundos !== 'number' || !Number.isFinite(segundos) || segundos < 0) return null;
  return arredonda((segundos / 3600) * porHora);
}
