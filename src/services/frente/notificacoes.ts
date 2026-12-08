// Notificações (o sino da lateral, F105) · funções da tela (regra F95/F109: função de tela fica
// em src/services/frente/<tela>.ts). As três RPCs de src/hooks/useNotifications.tsx da origin/main
// são o contrato inteiro: a tabela `notifications` não é lida direto. As RPCs são da PESSOA, em
// todas as empresas dela (`auth.uid()` no banco; o `unread` é o total de todas): por isso não há
// filtro de empresa aqui — cada item traz o `tenant_id`, e a tela mostra o nome da empresa e troca
// para ela antes de abrir. { ok }, nunca lançam, log só com o código.
import { codigoDoErro, rpcSemTipo } from '@/services/api';

/** Um item de `get_my_notifications`, como a main o lê (useNotifications.tsx:38-50). */
export type ItemDoSino = {
  id: string;
  tenant_id: string | null;
  kind: string;
  title: string;
  body: string | null;
  deal_id: string | null;
  conversation_id: string | null;
  contact_id: string | null;
  meta?: { actor_user_id?: string | null; to_member_user_id?: string | null; [k: string]: unknown } | null;
  read_at: string | null;
  created_at: string;
};

const registro = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const numero = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Front novo · igual a src/hooks/useNotifications.tsx:120-150 da origin/main: as 30 mais novas
 *  (`get_my_notifications`, `p_only_unread: false`; a ordem vem do banco) e o total de não lidas.
 *  Nunca lança. */
export async function lerNotificacoes(): Promise<{ ok: true; itens: ItemDoSino[]; naoLidas: number | null } | { ok: false; error: 'unknown' }> {
  try {
    const { data, error } = await rpcSemTipo('get_my_notifications', { p_limit: 30, p_only_unread: false });
    if (error) throw error;
    const r = registro(data);
    return { ok: true, itens: Array.isArray(r.items) ? (r.items as ItemDoSino[]) : [], naoLidas: numero(r.unread) };
  } catch (e) {
    console.error('[API] lerNotificacoes falhou:', { code: codigoDoErro(e) ?? 'lançou' });
    return { ok: false, error: 'unknown' };
  }
}

/** Front novo · igual a src/hooks/useNotifications.tsx:104-118 da origin/main:
 *  `get_my_pending_counts` (a RPC mais pesada; só ao abrir o painel): não lidas, tarefas vencidas
 *  e de hoje — as duas se sobrepõem de propósito e nunca se somam. Nunca lança. */
export async function lerPendencias(): Promise<{ ok: true; naoLidas: number | null; vencidas: number | null; hoje: number | null } | { ok: false; error: 'unknown' }> {
  try {
    const { data, error } = await rpcSemTipo('get_my_pending_counts', {});
    if (error) throw error;
    const r = registro(data);
    return { ok: true, naoLidas: numero(r.unread_notifications), vencidas: numero(r.overdue_tasks), hoje: numero(r.today_tasks) };
  } catch (e) {
    console.error('[API] lerPendencias falhou:', { code: codigoDoErro(e) ?? 'lançou' });
    return { ok: false, error: 'unknown' };
  }
}

/** Front novo · igual a src/hooks/useNotifications.tsx:152-170 da origin/main:
 *  `mark_notifications_read` com os ids (ou sem, para todas); devolve o total de não lidas.
 *  Nunca lança. */
export async function marcarComoLidas(ids?: string[]): Promise<{ ok: true; naoLidas: number | null } | { ok: false; error: 'unknown' }> {
  try {
    const { data, error } = await rpcSemTipo('mark_notifications_read', ids && ids.length > 0 ? { p_ids: ids } : {});
    if (error) throw error;
    return { ok: true, naoLidas: numero(registro(data).unread) };
  } catch (e) {
    console.error('[API] marcarComoLidas falhou:', { code: codigoDoErro(e) ?? 'lançou' });
    return { ok: false, error: 'unknown' };
  }
}
