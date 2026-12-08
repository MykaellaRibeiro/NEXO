// Módulo simples que expõe o tenant ativo para toda a camada de dados.
import { esquecerLeituras } from './leituraPorEmpresa';
// Espelhado no localStorage para sobreviver a reload.

const STORAGE_KEY = 'wolf.current_tenant_id';
const EVENT_NAME = 'wolf:active-tenant-changed';

let activeTenantId: string | null = null;

try {
  activeTenantId = typeof window !== 'undefined'
    ? window.localStorage.getItem(STORAGE_KEY)
    : null;
} catch {
  activeTenantId = null;
}

export function getActiveTenantId(): string | null {
  return activeTenantId;
}

export function setActiveTenantId(id: string | null): void {
  if (activeTenantId === id) return;
  activeTenantId = id;
  // Troca de empresa: nada lido da anterior fica guardado.
  esquecerLeituras();
  try {
    if (id) {
      window.localStorage.setItem(STORAGE_KEY, id);
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    /* ignore */
  }
  try {
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: id }));
  } catch {
    /* ignore */
  }
}

export function subscribeActiveTenant(cb: (id: string | null) => void): () => void {
  const handler = (e: Event) => cb((e as CustomEvent<string | null>).detail);
  window.addEventListener(EVENT_NAME, handler);
  return () => window.removeEventListener(EVENT_NAME, handler);
}

export function requireActiveTenantId(): string {
  const id = getActiveTenantId();
  if (!id) {
    throw new Error('Nenhum tenant ativo. Selecione uma empresa antes de continuar.');
  }
  return id;
}
