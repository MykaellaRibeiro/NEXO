// Limites de tempo das chamadas de rede que seguravam a fila (auditoria da D, 17/11).
// Valores aprovados pelo tech lead em 17/11. Um objeto so, para os testes poderem
// encurtar (servidor que nunca responde) sem esperar o valor real.
//
// - envioMs: envio ao provedor (Meta, Z-API, Evolution). Estourou = resultado
//   ambiguo (o provedor pode ter entregue): NAO entra na retentativa imediata
//   (whatsapp-sender/rede.ts, so DNS/conexao); o item volta para a fila do sender
//   (whatsapp-sender/falha.ts).
// - iaMs: cada chamada a Anthropic na rodada (rodada-ia.ts). Estourou = o item volta
//   para a fila da IA (nina-orchestrator, catch do item); nada foi enviado ainda.
// - midiaMs: download de midia RECEBIDA (Meta: info e binario; Z-API e Evolution por URL
//   direta; §8 188). Estourou = devolve null, sem lancar: a mensagem continua gravada e so a
//   midia fica sem (`sem_bytes`; no audio, o marcador de "sem transcricao"). Cada fetch tem o
//   seu limite. O `getBase64FromMediaMessage` da Evolution segue com os 10 s dele.
// - edgeMs: chamada entre Edges (`/functions/v1/...`). O mesmo do idle timeout do
//   gateway: so corta conexao realmente travada.
export const TEMPO_LIMITE = {
  envioMs: 30_000,
  iaMs: 90_000,
  midiaMs: 20_000,
  edgeMs: 150_000,
};
