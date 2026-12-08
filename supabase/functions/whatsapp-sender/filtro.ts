// Filtro de tenant da invocacao do sender. Sem `tenant_id` no corpo: reivindica
// a fila de todos os tenants, como sempre. Com `tenant_id`: so os itens dele.
//
// POR QUE EXISTE (27/10/2026): rodadas e2e no tenant QA invocavam o sender
// (direto ou pelo send-human-message) e ele reivindicava a fila de TODOS os
// tenants — as retentativas pendentes do cliente id-22 foram gastas pelos
// testes e terminaram em failed. Quem chama em nome de um tenant passa o tenant.
//
// `tenant_id` presente e invalido e recusado: cair em "todos" seria o pior
// fallback possivel para um filtro de isolamento.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function argumentosDoClaim(body: unknown):
  | { ok: true; args: { p_limit: number; p_tenant_id: string | null } }
  | { ok: false } {
  const tenant = (body as { tenant_id?: unknown } | null)?.tenant_id;
  if (tenant === undefined || tenant === null) return { ok: true, args: { p_limit: 10, p_tenant_id: null } };
  if (typeof tenant !== 'string' || !UUID.test(tenant)) return { ok: false };
  return { ok: true, args: { p_limit: 10, p_tenant_id: tenant } };
}
