// Janela de agrupamento de mensagens do lead — fonte unica.
//
// POR QUE ESTE ARQUIVO EXISTE
// O numero morava em DOIS escritores (`zapi-webhook:12` e `whatsapp-webhook:13`,
// os dois com a constante `GROUPING_DELAY_MS = 10000`) e num terceiro lugar que
// divergia: o DEFAULT da coluna `message_grouping_queue.process_after`, em 20s
// (20251209210741:3). Tres copias do mesmo conceito, uma delas errada — o padrao
// de "dois escritores divergentes" que este projeto ja tem historico de pagar.
//
// Agora a janela e configuracao POR TENANT (`nina_settings.grouping_delay_seconds`,
// default 25) e o que sobra aqui e so o que NAO pode vir do banco: o fallback de
// quando a coluna nao responde, o teto da janela deslizante, e os limites do clamp.
//
// Dois call sites (os dois webhooks), em `_shared/` que ja tem `auth.ts` e
// `whatsapp-provider.ts`: e o padrao que o projeto usa, nao abstracao nova.

/**
 * Fallback quando `nina_settings.grouping_delay_seconds` nao chega utilizavel.
 *
 * Tem que ser IGUAL ao DEFAULT da coluna em `nina_settings` e ao DEFAULT de
 * `message_grouping_queue.process_after`. Se mudar aqui, mude na migration.
 */
export const GROUPING_DELAY_DEFAULT_SECONDS = 25;

/**
 * Limites do clamp. Espelham o CHECK da coluna
 * (`grouping_delay_seconds BETWEEN 1 AND 60`).
 *
 * O clamp no codigo NAO e redundante com o CHECK: o banco de construcao foi
 * montado pelo script, nao pela cadeia de migrations, entao a coluna pode existir
 * la sem o CHECK. E o limite de baixo importa mais do que parece — com 0 o
 * `process_after` nasce no passado, o grouper pega cada fragmento na hora e a Nina
 * responde 3x a uma mensagem picada em 3, que e exatamente o bug que a janela
 * existe para matar.
 */
export const GROUPING_DELAY_MIN_SECONDS = 1;
export const GROUPING_DELAY_MAX_SECONDS = 60;

/**
 * Teto absoluto da janela deslizante, contado desde a criacao da linha na fila.
 *
 * POR QUE UM TETO E OBRIGATORIO
 * Cada mensagem nova empurra o `process_after` de todas as linhas nao processadas
 * daquele telefone. Sem teto, um lead que manda algo a cada 20s estica a janela
 * indefinidamente: a Nina NUNCA responde. E pior que "nunca responde" — essa linha
 * fica invisivel para as duas camadas, porque o varredor de fila procura
 * `process_after` no PASSADO e o dessa linha esta sempre no futuro.
 *
 * Constante e nao coluna de propósito: e valvula de seguranca, nao botao de
 * produto. Por tenant seria mais uma coisa para o cliente configurar errado.
 */
export const GROUPING_MAX_WINDOW_MS = 120_000;

/**
 * Quanto esperar antes de fechar o grupo, em ms, para o tenant desta mensagem.
 *
 * Aceita a linha inteira de `nina_settings` (o que os webhooks ja tem em maos) e
 * cai no default a qualquer coisa que nao seja numero finito — coluna ausente,
 * NULL, string, settings nula.
 */
export function resolveGroupingDelayMs(settings: unknown): number {
  const raw = (settings as { grouping_delay_seconds?: unknown } | null | undefined)
    ?.grouping_delay_seconds;

  const seconds = typeof raw === 'number' && Number.isFinite(raw)
    ? Math.round(raw)
    : GROUPING_DELAY_DEFAULT_SECONDS;

  const clamped = Math.min(
    Math.max(seconds, GROUPING_DELAY_MIN_SECONDS),
    GROUPING_DELAY_MAX_SECONDS,
  );

  return clamped * 1000;
}

/**
 * Teto efetivo, em ms.
 *
 * O `Math.max` contra `delayMs * 2` impede o teto de disparar ANTES de a janela
 * vencer, caso o limite do clamp suba acima de 60s algum dia. Teto menor que a
 * janela faria cada mensagem ser respondida sozinha.
 */
export function groupingCapMs(delayMs: number): number {
  return Math.max(GROUPING_MAX_WINDOW_MS, delayMs * 2);
}

/**
 * O grupo aberto deste telefone ja passou do teto?
 *
 * Recebe o `created_at` da linha NAO PROCESSADA mais velha do telefone — a
 * primeira mensagem do grupo. Quando isso e verdade, o webhook descarrega o grupo
 * INTEIRO (poe `process_after` no passado em todas as linhas abertas) e a mensagem
 * que acabou de chegar abre grupo novo.
 *
 * POR QUE O GRUPO INTEIRO, E NAO SO A LINHA VELHA
 * A primeira versao deste teto filtrava o empurrao por linha
 * (`.gt('created_at', corte)`), deixando de adiar so a linha que passou do teto.
 * Com mensagem a cada 20s isso solta UMA linha por vez: a mais velha vence
 * sozinha, depois a seguinte, depois a seguinte. O lead que escreve um monologo
 * recebia uma resposta por fragmento — exatamente o bug que a janela existe para
 * matar, so que agora disparado pelo proprio teto. Derivado da linha do tempo
 * antes de rodar: 9 disparos davam 4 grupos, tres deles com uma mensagem.
 *
 * Descarregar o grupo inteiro da o comportamento pretendido: uma resposta cobrindo
 * tudo o que chegou ate o teto, e uma segunda para o resto. Duas respostas para um
 * monologo de tres minutos e o certo; zero respostas, ou uma por fragmento, e o bug.
 */
export function isGroupPastCap(
  oldestCreatedAt: string | null | undefined,
  delayMs: number,
): boolean {
  if (!oldestCreatedAt) return false;
  const opened = new Date(oldestCreatedAt).getTime();
  if (!Number.isFinite(opened)) return false;
  return Date.now() - opened >= groupingCapMs(delayMs);
}

/**
 * `process_after` que descarrega: no passado, para o `message-grouper` que o
 * webhook dispara no fim da invocacao pegar o grupo na primeira varredura.
 * 1s e folga contra relogio do banco x relogio do isolate.
 */
export function groupingFlushIso(): string {
  return new Date(Date.now() - 1000).toISOString();
}
