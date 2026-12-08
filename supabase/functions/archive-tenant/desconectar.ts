// W05 · logout do WhatsApp da empresa que acabou de ser arquivada.
//
// - Evolution: `DELETE /instance/logout/<instância>`. Mesma regra de chave da
//   `whatsapp-connect` (`whatsapp-connect/index.ts:166`): no servidor da
//   plataforma, a chave global; fora dele, o token que o cliente colou.
// - Z-API: `GET /instances/<id>/token/<token>/disconnect` (+ `Client-Token` se houver).
//   Formato não medido numa conta real (§8).
// - Cloud API e stub: não têm logout; quem corta a entrada é o filtro dos webhooks.
//
// Nunca lança: falha vira `{ desconectado: false, aviso }` e o arquivamento fica.
// Resposta do provedor nunca é logada nem devolvida (traz token).
import { mesmoServidor } from '../_shared/evolution-connect.ts';

export type CanalDaEmpresa = {
  whatsapp_provider: string | null;
  evolution_base_url: string | null;
  evolution_instance_name: string | null;
  evolution_api_key: string | null;
  zapi_instance_id: string | null;
  zapi_token: string | null;
  zapi_client_token: string | null;
};

export type Desconexao = {
  provider: string | null;
  desconectado: boolean;
  /** Por que não desconectou (ou por que não precisava). */
  aviso?: 'sem_logout_no_provedor' | 'sem_instancia' | 'provedor_fora' | 'provedor_recusou' | 'sem_credencial_da_plataforma' | 'falha_interna';
  http?: number;
};

const TEMPO_MS = 15_000;

export async function desconectarCanal(
  s: CanalDaEmpresa | null,
  plataforma: { base: string; chaveGlobal: string },
  f: typeof fetch = fetch,
): Promise<Desconexao> {
  const provider = s?.whatsapp_provider ?? null;
  const chamar = async (url: string, init: RequestInit): Promise<Desconexao> => {
    let res: Response;
    try {
      res = await f(url, { ...init, signal: AbortSignal.timeout(TEMPO_MS) });
    } catch {
      return { provider, desconectado: false, aviso: 'provedor_fora' };
    }
    await res.body?.cancel().catch(() => {});
    // 404: a instância já não existe / já está fora — nada mais a desconectar.
    if (res.ok || res.status === 404) return { provider, desconectado: true, http: res.status };
    if (res.status >= 500) return { provider, desconectado: false, aviso: 'provedor_fora', http: res.status };
    return { provider, desconectado: false, aviso: 'provedor_recusou', http: res.status };
  };

  if (provider === 'evolution') {
    const base = (s?.evolution_base_url ?? '').replace(/\/+$/, '');
    const instancia = s?.evolution_instance_name ?? '';
    if (!base || !instancia) return { provider, desconectado: false, aviso: 'sem_instancia' };
    const naPlataforma = mesmoServidor(base, plataforma.base);
    const chave = naPlataforma ? plataforma.chaveGlobal : (s?.evolution_api_key ?? '');
    if (!chave) return { provider, desconectado: false, aviso: naPlataforma ? 'sem_credencial_da_plataforma' : 'sem_instancia' };
    return await chamar(`${base}/instance/logout/${encodeURIComponent(instancia)}`, {
      method: 'DELETE',
      headers: { apikey: chave },
    });
  }

  if (provider === 'zapi') {
    const id = s?.zapi_instance_id ?? '';
    const token = s?.zapi_token ?? '';
    if (!id || !token) return { provider, desconectado: false, aviso: 'sem_instancia' };
    const headers: Record<string, string> = {};
    if (s?.zapi_client_token) headers['Client-Token'] = s.zapi_client_token;
    return await chamar(`https://api.z-api.io/instances/${encodeURIComponent(id)}/token/${encodeURIComponent(token)}/disconnect`, {
      method: 'GET',
      headers,
    });
  }

  return { provider, desconectado: false, aviso: 'sem_logout_no_provedor' };
}
