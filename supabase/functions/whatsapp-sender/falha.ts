// Desfecho de um item da send_queue que falhou: volta para `pending` com espera
// crescente enquanto houver tentativa e a falha for transitoria; senao `failed`.
//
// `mensagemFalhou`: quando o item termina em `failed`, a `messages` ligada a ele
// (a do humano, criada em `processing` por api.sendMessage) vai para `failed`
// tambem. Antes ficava em `processing` para sempre e a tela nao tinha como
// mostrar a falha.

export function desfechoDaFalha(retryCount: number | null | undefined, semRetentar: boolean, agora: number) {
  const tentativas = (retryCount || 0) + 1;
  const retentar = !semRetentar && tentativas < 3;
  return {
    fila: {
      status: retentar ? 'pending' : 'failed',
      retry_count: tentativas,
      scheduled_at: retentar ? new Date(agora + tentativas * 60000).toISOString() : null,
    },
    mensagemFalhou: !retentar,
  };
}

// O que vai para `send_queue.error_message` e `messages.metadata.erro_envio` quando o envio
// falha (tech lead, 13/11, depois do Codex R7): SO um codigo desta lista fixa, nunca a
// `.message` do storage, do PostgREST ou do provedor (a Evolution e a Z-API ecoam numero e
// texto do lead; o PostgREST traz valor de coluna). A tela traduz os codigos
// (src/lib/chatMedia.ts `motivoDaFalha`); o que ela nao conhece cai no texto generico.
// Erro da Meta (`MetaApiError`, com o `code` dela): o motivo do codigo (131047 ->
// 'fora_da_janela_24h') ou `meta_<codigo>`, o mesmo do status `failed` do webhook.
export const CODIGOS_DE_FALHA = new Set([
  'conversa_sem_tenant', 'conversa_nao_encontrada', 'fila_inconsistente', 'sem_configuracao',
  'contato_nao_encontrado', 'contato_apagado',
  'midia_de_outro_tenant', 'midia_acima_do_limite', 'midia_nao_encontrada', 'midia_url_falhou',
  'template_so_na_api_oficial', 'template_nao_aprovado', 'template_nao_suportado', 'template_variaveis',
]);
export const FALHA_GENERICA = 'envio_falhou';

export function codigoDaFalha(error: unknown, motivoDoCodigoMeta: (c: string) => string | null): string {
  if (error instanceof Error && error.name === 'MetaApiError') {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && /^\d+$/.test(code)) return motivoDoCodigoMeta(code) ?? `meta_${code}`;
    return FALHA_GENERICA;
  }
  if (error instanceof Error && CODIGOS_DE_FALHA.has(error.message)) return error.message;
  return FALHA_GENERICA;
}
