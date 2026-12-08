// O selo do sino (F105) · a parte que fica na LATERAL, que toda rota baixa: o que é novo numa
// leitura, o selo e o título da aba. O resto das regras (rótulos, destinos) está em
// lib/notificacoes.ts, que só o painel (sob demanda) usa. Sem imports: o teste roda no Deno.

interface ComId {
  id: string;
  read_at: string | null;
}

/** Os que chegaram AGORA (não lidos e nunca vistos nesta sessão); na primeira leitura, nenhum
 *  (useNotifications.tsx:135-144 da main). `vistos` é atualizado com toda a lista. */
export function novosDaLeitura<T extends ComId>(lista: T[], vistos: Set<string>, primeira: boolean): T[] {
  const novos = lista.filter((n) => !vistos.has(n.id) && !n.read_at);
  for (const n of lista) vistos.add(n.id);
  return primeira ? [] : novos;
}

/** "(3) Pipeline · Nexo" — o selo no título da aba; sem não lidas, o título como está. */
export function tituloComContagem(titulo: string, naoLidas: number): string {
  const base = titulo.replace(/^\(\d+\+?\) /, '');
  return naoLidas > 0 ? `(${naoLidas > 99 ? '99+' : naoLidas}) ${base}` : base;
}

/** "99+" no selo. */
export const selo = (n: number): string => (n > 99 ? '99+' : String(n));
