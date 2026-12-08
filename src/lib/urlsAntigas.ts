// URLs do front antigo (rotas do src/App.tsx da origin/main) → as do front novo. Favorito
// e link copiado abrem a tela certa, e os parâmetros passam adiante
// (/settings?secao=whatsapp → /configuracoes?secao=whatsapp; /team?meta=nova →
// /equipe?meta=nova). `/chat?contact=<id>` abre a conversa do contato (quem resolve é a
// rota, que lê o banco). `/auth` vai para o /login nas rotas públicas (App.tsx).
// Arquivo puro: o teste em tests/unit importa direto.

export const URLS_ANTIGAS: Readonly<Record<string, string>> = {
  '/dashboard': '/',
  '/chat': '/atendimento',
  '/contacts': '/contatos',
  '/activities': '/atividades',
  // Agendamentos saiu do front novo em 16/11 (decisão da usuária): a URL antiga e a da tela
  // removida levam ao Dashboard.
  '/scheduling': '/',
  '/agendamentos': '/',
  '/reports': '/relatorios',
  '/insights': '/relatorios',
  '/team': '/equipe',
  '/settings/team': '/equipe',
  '/settings': '/configuracoes',
};

/** Para onde vai uma URL antiga, com a busca (`?…`) intacta; null se não é antiga. */
export function destinoDaUrlAntiga(caminho: string, busca: string): string | null {
  const novo = URLS_ANTIGAS[caminho.replace(/\/+$/, '') || '/'];
  return novo === undefined ? null : `${novo}${busca}`;
}

/** O contato de `/chat?contact=<id>` (o card e os Contatos do antigo abriam assim). */
export function contatoDoChatAntigo(busca: string): string | null {
  const id = new URLSearchParams(busca).get('contact')?.trim();
  return id ? id : null;
}
