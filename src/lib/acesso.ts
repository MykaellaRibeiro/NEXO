// D04d: o papel real da pessoa na empresa e o que o front oferece a cada um. Arquivo
// puro (sem alias `@/`): o teste em tests/unit importa direto. Esconder no front não é
// a permissão: quem recusa o dado é a RLS e as RPCs (docs/03-FLUXO.md §1).

export type Papel = 'owner' | 'admin' | 'agent' | 'viewer';

const PAPEIS: readonly Papel[] = ['owner', 'admin', 'agent', 'viewer'];

/** Papel do banco (`tenant_members.role`, enum `tenant_role`) → papel do front. Valor
 *  desconhecido vira o mais restrito. */
export function papelDoBanco(role: string): Papel {
  return (PAPEIS as readonly string[]).includes(role) ? (role as Papel) : 'viewer';
}

/** Rodapé da lateral (docs/03-FLUXO.md §1). */
export const ROTULO_DO_PAPEL: Record<Papel, string> = {
  owner: 'Responsável pela conta',
  admin: 'Administrador',
  agent: 'Atendente',
  viewer: 'Visualizador',
};

/** Configurações (blocos e páginas): owner e admin. */
export const podeConfigurar = (p: Papel) => p === 'owner' || p === 'admin';
/** D18.3a · Configurações → WhatsApp e o link da lateral: owner, admin e o atendente (AT-1
 *  da main: todo agent conecta o WhatsApp e vê só essa seção; rota com `minRole agent`). O
 *  visualizador não abre Configurações, como na main. Desconectar é só owner e admin
 *  (`podeConfigurar`): a `whatsapp-connect` recusa o atendente com 403. */
export const podeConectarWhatsapp = (p: Papel) => p === 'owner' || p === 'admin' || p === 'agent';
/** Onboarding: owner e admin, como a main (`canManageSettings`, App.tsx:86 e useTenant.tsx:193
 *  da origin/main; F156): a equipe Wolf entra como admin e monta a empresa. */
export const fazOnboarding = (p: Papel) => p === 'owner' || p === 'admin';
/** Marketing (a ROTA): todos menos o Atendente (App.tsx:240-249 da origin/main, `blockRole`
 *  agent; decisão de produto; o viewer abre pelo link). */
export const veMarketing = (p: Papel) => p !== 'agent';
/** Marketing na LATERAL: só owner e admin (CX1511, igual à main: Sidebar.tsx:43, `minRole`
 *  agent + `hiddenFor` agent, então o viewer, abaixo do agent, também não vê o item). */
export const marketingNaLateral = (p: Papel) => p === 'owner' || p === 'admin';
/** F183 · Editar o negócio no painel do Pipeline: agent ou acima (na main, a rota /pipeline é
 *  `minRole` agent: App.tsx:221). Só esconde: quem tranca é o banco (o viewer só lê `deals`,
 *  20260927110000_b2_3a_viewer_le_e_filas_do_tenant.sql:37-39; o agent escreve só o negócio dele
 *  ou sem dono, 20260911150000_rls_por_papel.sql:143-147). */
export const podeEditarNegocio = (p: Papel) => p !== 'viewer';
/** Renomear coluna do Pipeline: owner e admin (policy de `pipeline_stages`). */
export const podeRenomearEtapa = (p: Papel) => p === 'owner' || p === 'admin';

/** Telas prontas que o papel abre: os atalhos do "Em construção". */
export function telasProntas(p: Papel): { rotulo: string; para: string }[] {
  const telas = [
    { rotulo: 'Dashboard', para: '/' },
    { rotulo: 'Atendimento', para: '/atendimento' },
    { rotulo: 'Pipeline', para: '/pipeline' },
    { rotulo: 'Contatos', para: '/contatos' },
  ];
  if (podeConfigurar(p)) telas.push({ rotulo: 'Catálogo', para: '/catalogo' });
  if (podeConectarWhatsapp(p)) telas.push({ rotulo: 'Configurações', para: podeConfigurar(p) ? '/configuracoes' : '/configuracoes/whatsapp' });
  return telas;
}
