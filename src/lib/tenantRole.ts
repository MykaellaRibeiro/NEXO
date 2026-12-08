// TEMP D04 · substituir por api.fetchMyTenantRole · apagar na D16
//
// Lê o papel real do enum `tenant_role` (owner, admin, agent, viewer; D04d) e passa
// por `papelDoBanco` (src/lib/acesso.ts). Lê
// `tenant_members` pelo client porque api.ts ainda não expõe o papel; o papel de
// `team_members` (api.ts:1494) não serve: é outra tabela e sai no F-14.
// O que este papel esconde no front (Configurações) não é a permissão: quem
// recusa é a RLS (`has_tenant_role`).
import { carregarSupabase } from './carregarSupabase.ts';
import { getActiveTenantId, setActiveTenantId } from './activeTenant.ts';
import { papelDoBanco, type Papel } from './acesso.ts';

export type { Papel };

export interface MeuTenant {
  tenantId: string;
  tenantName: string;
  // Papel real (owner | admin | agent | viewer), D04d.
  role: Papel;
  /** Seletor de empresa (S2): todas as empresas válidas da pessoa, com o papel em cada uma. */
  empresas: EmpresaDaPessoa[];
}

export interface EmpresaDaPessoa {
  tenantId: string;
  nome: string;
  papel: Papel;
}

// Escolhe o tenant ativo entre os do próprio usuário (filtro por user_id: a RLS
// de tenant_members devolve também os colegas do mesmo tenant) e o registra em
// activeTenant, que é de onde api.ts lê. Sem tenant salvo válido vale o primeiro
// por (created_at, id): ordem estável, a mesma em todo F5.
export async function getMyTenantRole(userId: string): Promise<MeuTenant | null> {
  const supabase = await carregarSupabase();
  const { data, error } = await supabase
    .from('tenant_members')
    .select('role, tenant_id, tenants:tenant_id(name)')
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true });
  if (error) throw error;
  const linha = vinculoAtivo((data ?? []) as unknown as Vinculo[], getActiveTenantId());
  if (!linha) {
    setActiveTenantId(null);
    return null;
  }
  setActiveTenantId(linha.tenant_id);
  return {
    tenantId: linha.tenant_id,
    tenantName: linha.tenants?.name ?? '',
    role: papelDoBanco(linha.role),
    empresas: empresasValidas((data ?? []) as unknown as Vinculo[]),
  };
}

/** As empresas da pessoa para o seletor: só os vínculos válidos (com a empresa no join). */
export function empresasValidas(linhas: Vinculo[]): EmpresaDaPessoa[] {
  return linhas.filter((m) => m.tenants).map((m) => ({ tenantId: m.tenant_id, nome: m.tenants?.name ?? '', papel: papelDoBanco(m.role) }));
}

export interface Vinculo {
  role: string;
  tenant_id: string;
  tenants: { name: string } | null;
}

// Regra da main (useTenant.tsx, W02): vínculo cuja empresa não vem no join não conta;
// sem nenhum vínculo válido, a conta é "sem empresa" (null).
export function vinculoAtivo(linhas: Vinculo[], ativo: string | null): Vinculo | null {
  const validas = linhas.filter((m) => m.tenants);
  return validas.find((m) => m.tenant_id === ativo) ?? validas[0] ?? null;
}
