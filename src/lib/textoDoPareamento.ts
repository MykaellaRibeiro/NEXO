// Frase acima do código de pareamento (janela "Conectar WhatsApp", aba "Código
// pelo número"). Módulo sem import de propósito: o teste roda no Deno.
//
// Sem o final do número: a resposta do `pairing_code` não traz mais
// `numero_final` (Codex R4, 5a4bdcb) — nenhum dígito de telefone na tela.
export const TEXTO_DO_PAREAMENTO =
  'Digite este código no WhatsApp do celular: Aparelhos conectados → Conectar com número de telefone';
