// Seletor de empresa (S2): regras puras do `TenantSwitcher` da origin/main
// (src/components/Sidebar.tsx:57-140, 5effd0c). Arquivo sem alias `@/`: o teste em
// tests/unit importa direto.
import { ROTULO_DO_PAPEL, type Papel } from './acesso.ts';

/** Com 7 empresas ou mais aparece a busca (Sidebar.tsx:58). */
export const BUSCA_A_PARTIR_DE = 7;

const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** A atual primeiro; as outras por nome (pt-BR, sem acento e sem caixa), como Sidebar.tsx:98-104. */
export function ordenarEmpresas<E extends { tenantId: string; nome: string }>(lista: readonly E[], atual: string | null): E[] {
  const outras = lista.filter((e) => e.tenantId !== atual).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' }));
  return [...lista.filter((e) => e.tenantId === atual), ...outras];
}

/** A busca só vale com a lista grande; sem acento e sem caixa (Sidebar.tsx:108-109). */
export function filtrarEmpresas<E extends { nome: string }>(lista: readonly E[], busca: string): E[] {
  const termo = lista.length >= BUSCA_A_PARTIR_DE ? semAcento(busca.trim()) : '';
  return termo ? lista.filter((e) => semAcento(e.nome).includes(termo)) : [...lista];
}

/** W02 (Sidebar.tsx:111-112): nas empresas de cliente, quem é da Wolf aparece como admin com
 *  o rótulo "Equipe Wolf". */
export const rotuloNoSeletor = (papel: Papel, souDaWolf: boolean): string => (souDaWolf && papel === 'admin' ? 'Equipe Wolf' : ROTULO_DO_PAPEL[papel]);

/** Depois da troca, a pessoa fica na mesma seção; rota com o id de um registro (que é da
 *  empresa anterior) volta para a raiz da seção, e a query (ex.: `?deal=`) sai. */
export function rotaDepoisDaTroca(caminho: string): string {
  const [, secao, id] = caminho.split('/');
  return id ? `/${secao}` : caminho;
}
