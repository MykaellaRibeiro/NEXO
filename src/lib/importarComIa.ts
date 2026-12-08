// "Importar com IA" no Catálogo (Edge `catalog-ai-import`, contrato em
// docs/05-BACKEND.md e docs/provas/CATALOGO-IA.md). A Edge NÃO grava nada:
// devolve a planilha modelo em CSV (7 colunas + `conferir`) para a Wolf conferir
// e colar na planilha. Aqui fica só o que o api.ts usa; o que é só da tela está em
// importarComIaTela.ts (D31c). Módulo sem import de propósito: o teste roda no Deno.

/** Recusa HTTP da Edge: a `message` já vem pronta; sem ela, uma frase pelo código. */
export function mensagemDaImportacao(codigo: string | null, message?: string): string {
  if (message?.trim()) return message.trim();
  switch (codigo) {
    case 'forbidden': return 'Só o dono ou um admin da conta importa o catálogo.';
    case 'pdf_grande': return 'O PDF passa do limite (15 MB ou 30 páginas). Divida o arquivo.';
    case 'pdf_ilegivel': return 'Não foi possível ler esse PDF.';
    case 'sem_produtos': return 'Não encontramos produtos nesse material.';
    case 'limite': return 'Muitas importações seguidas. Tente de novo em alguns minutos.';
    case 'demorou': return 'A leitura demorou demais. Divida o PDF e tente de novo.';
    case 'ia_falhou': return 'A leitura com IA falhou agora. Tente de novo em instantes.';
    default: return 'Não foi possível importar agora. Tente de novo em instantes.';
  }
}
