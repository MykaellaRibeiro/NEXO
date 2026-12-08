// Tela sob demanda (React.lazy, 61b9fae) depois de uma publicação: a aba aberta
// ANTES do Publish ainda roda o JS antigo, que pede o arquivo da tela pelo nome
// antigo; o servidor responde 404 e o import falha ("Failed to fetch dynamically
// imported module") — tela de erro no lugar da tela. Urgente, Cliente A, 12/11.
//
// Mesmo padrão da recarga do script de entrada (index.html, `nexo.recarga-entrada`):
// UMA recarga automática, marcada no sessionStorage da aba. A tela que carrega
// limpa a marca (a próxima publicação pode recarregar de novo). Falhou de novo
// depois da recarga: o erro segue para o ErrorBoundary ("Recarregar"), sem laço.
// SEM handler de `vite:preloadError`: com `preventDefault` o Vite RESOLVE o
// import com `undefined` (não falha), o que apagava a marca e recarregava em
// laço. A falha de preload chega aqui mesmo, pela rejeição do import.
// Módulo sem import de propósito: o teste roda no Deno.
export const MARCA_DA_RECARGA = 'nexo.recarga-tela';

export type Navegador = { ler: () => string | null; gravar: (v: string) => void; limpar: () => void; recarregar: () => void };

/** Erro de arquivo de tela que não veio (Chrome, Safari e Firefox escrevem diferente). */
export function ehFalhaDeArquivoDeTela(erro: unknown): boolean {
  const msg = String((erro as { message?: unknown })?.message ?? erro ?? '');
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(msg);
}

/** Recarrega a página uma vez por aba; `false` se já recarregou (ou sem storage). */
export function recarregarUmaVez(nav: Navegador): boolean {
  try {
    if (nav.ler() === '1') return false;
    nav.gravar('1');
  } catch {
    return false; // sem storage não há como saber se já recarregou: não recarrega
  }
  nav.recarregar();
  return true;
}

/** Envolve o import de uma tela: falha de arquivo recarrega uma vez; sucesso limpa a marca. */
export function comRecarga<T>(importar: () => Promise<T>, nav: () => Navegador): () => Promise<T> {
  return () => importar().then(
    (modulo) => {
      // Só módulo de verdade limpa a marca (import resolvido vazio não é tela carregada).
      if (modulo) { try { nav().limpar(); } catch { /* sem storage */ } }
      return modulo;
    },
    (erro) => {
      // Recarregando: a promessa fica pendente (o Suspense segue mostrando "carregando").
      if (ehFalhaDeArquivoDeTela(erro) && recarregarUmaVez(nav())) return new Promise<T>(() => {});
      throw erro;
    },
  );
}

/** O navegador de verdade (sessionStorage da aba). */
export const navegadorDaAba = (): Navegador => ({
  ler: () => window.sessionStorage.getItem(MARCA_DA_RECARGA),
  gravar: (v) => window.sessionStorage.setItem(MARCA_DA_RECARGA, v),
  limpar: () => window.sessionStorage.removeItem(MARCA_DA_RECARGA),
  recarregar: () => window.location.reload(),
});
