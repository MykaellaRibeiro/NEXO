// F95 (13/11, decisão da tech lead): as funções da tela do seletor de empresa (lateral) saem do src/services/api.ts e
// ficam aqui, importadas só pela rota dela (o chunk do api.ts, que toda rota baixa, não as
// carrega mais). Mesmas regras do bloco "Front novo": marcador literal acima de cada export,
// corpo inteiro no try, { ok }, filtro de tenant, colunas explícitas, log só com o código.
// Os ajudantes comuns (codigoDoErro, rpcSemTipo, erroSimples, SEM_LINHA) ficam no api.ts.
import { codigoDoErro, rpcSemTipo, erroSimples, SEM_LINHA } from '@/services/api';

// --- Front novo · SELETOR ---
// Seletor de empresa (S2): o que o `TenantSwitcher` da origin/main (src/components/Sidebar.tsx,
// 5effd0c) faz além de trocar — saber se a pessoa é da equipe Wolf, criar empresa e as
// empresas arquivadas com "Restaurar". { ok }, nunca lançam, log só com o código. As três
// RPCs são DEFINER e trancam por `is_platform_admin()` (só a equipe Wolf); a tela só
// esconde o que o banco recusaria.

export interface EmpresaArquivada {
  id: string;
  nome: string;
  arquivadaEm: string;
  arquivadaPor: string | null;
  /** Até quando dá para restaurar. */
  excluirApos: string;
  prontaParaExcluir: boolean;
  dono: string | null;
}

/** Front novo · envelope de isPlatformAdmin (api.ts:2022-2026) da origin/main:
 *  `is_platform_admin()` lê só a linha do próprio usuário. Falha = não é. */
export async function souDaWolf(): Promise<boolean> {
  try {
    const { data, error } = await rpcSemTipo('is_platform_admin', {});
    if (error) throw error;
    return data === true;
  } catch (e) {
    console.error('[API] souDaWolf falhou:', { code: codigoDoErro(e) });
    return false;
  }
}

/** Front novo · igual a src/components/CreateTenantModal.tsx:21-38 da origin/main:
 *  `create_tenant(_name)` cria a empresa com quem chama como dono e devolve o id. */
export async function criarEmpresa(nome: string): Promise<{ ok: true; id: string } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    const { data, error } = await rpcSemTipo('create_tenant', { _name: nome.trim() });
    if (error) throw error;
    if (typeof data !== 'string' || !data) throw SEM_LINHA;
    return { ok: true, id: data };
  } catch (e) {
    console.error('[API] criarEmpresa falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}

/** Front novo · envelope de listArchivedTenants (api.ts:2086-2098) da origin/main. */
export async function lerEmpresasArquivadas(): Promise<{ ok: true; empresas: EmpresaArquivada[] } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    const { data, error } = await rpcSemTipo('list_archived_tenants', {});
    if (error) throw error;
    type Linha = { tenant_id: string; name: string; deleted_at: string; deleted_by_name: string | null; purge_after: string; pronta_para_excluir: boolean; dono: string | null };
    return {
      ok: true,
      empresas: ((data ?? []) as Linha[]).map((t) => ({
        id: t.tenant_id,
        nome: t.name,
        arquivadaEm: t.deleted_at,
        arquivadaPor: t.deleted_by_name || null,
        excluirApos: t.purge_after,
        prontaParaExcluir: t.pronta_para_excluir === true,
        dono: t.dono || null,
      })),
    };
  } catch (e) {
    console.error('[API] lerEmpresasArquivadas falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}

/** Front novo · envelope de restoreTenant (api.ts:2080-2084) da origin/main:
 *  `restore_tenant(p_tenant_id)`; a empresa volta com a IA desligada. */
export async function restaurarEmpresa(tenantId: string): Promise<{ ok: true } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    const { error } = await rpcSemTipo('restore_tenant', { p_tenant_id: tenantId });
    if (error) throw error;
    return { ok: true };
  } catch (e) {
    console.error('[API] restaurarEmpresa falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}
