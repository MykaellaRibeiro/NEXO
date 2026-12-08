import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { datasDoPeriodo, SEM_NEGOCIO, termoDaBusca, TODOS, type OrdemDosContatos, type PeriodoDosContatos } from '@/lib/contatos';
import { guardarDaEmpresa, lerDaEmpresa, type DaEmpresa } from '@/lib/porEmpresa';
import {
  api,
  buscarIdsDosContatos,
  diaNoFuso,
  lerComplementoDaPagina,
  lerPaginaDosContatos,
  lerResumoDosContatos,
  somaDias,
  type ContatoDaLista,
  type OrdemNoBanco,
  type RecorteDosContatos,
  type ResumoDosContatos,
} from '@/services/api';
import type { KanbanColumn } from '@/types';

/** O que a tela pede: a busca como foi digitada, a aba, o período, a ordem e a página (1…). */
export interface PedidoDosContatos {
  busca: string;
  aba: string;
  periodo: PeriodoDosContatos;
  ordem: OrdemDosContatos;
  pagina: number;
  /** #35 (PORT-A2, e89): campanha/anúncio escolhido (opaco), ou `null` = "Todos". */
  anuncio: string | null;
}

export type ListaDosContatos =
  | { st: 'carregando' }
  | { st: 'erro'; de: 'busca' | 'lista' }
  | { st: 'pronto'; contatos: ContatoDaLista[]; resumo: ResumoDosContatos; teto: boolean };

/** O `search_contacts` devolve até 200 ids (o limite do contrato). */
export const TETO_DA_BUSCA = 200;
const NO_BANCO: Record<OrdemDosContatos, OrdemNoBanco> = { recentes: 'recent', antigos: 'oldest', nome: 'name' };

// docs/03-FLUXO.md §8 (D25.1, D25.2): as etapas das abas (`fetchPipelineStages`,
// Contacts.tsx:55 da origin/main) e o fuso da empresa (`fetchTenantTimezone` desde a R1,
// Contacts.tsx:64), cada um falhando por si; e a lista no banco, como o antigo em b180b86:
// a busca (`search_contacts`, 300 ms depois da última tecla, mínimo 2 caracteres ou 3
// dígitos) dá os ids; as abas vêm do `contatos_resumo` e a página de 50 do
// `contatos_lista`, os dois com os ids e o período; a página se completa com o lote dos ids
// dela (origem, campanha, responsável, tipo da etapa).
// Cada resposta fica marcada com a chave de quem pediu — empresa + tentativa + termo, e
// para a página também período, aba, ordem e número (o `porEmpresa` da CX1112-D26, com a
// chave no lugar da empresa): resposta de uma chave que já não é a da tela não entra, e na
// troca de empresa nada da anterior aparece nem por um render.
export function useContatos(pedido: PedidoDosContatos) {
  const { tenant } = useAuth();
  const empresa = tenant?.tenantId ?? '';
  const [etapas, setEtapas] = useState<DaEmpresa<KanbanColumn[]> | null>(null);
  const [fuso, setFuso] = useState<DaEmpresa<{ tz: string | null; falhou: boolean }> | null>(null);
  const [busca, setBusca] = useState<DaEmpresa<{ ids: string[] } | 'erro'> | null>(null);
  const [resumo, setResumo] = useState<DaEmpresa<ResumoDosContatos | 'erro'> | null>(null);
  const [pagina, setPagina] = useState<DaEmpresa<ContatoDaLista[] | 'erro'> | null>(null);
  const [tentativa, setTentativa] = useState(0);
  // Depois de editar ou apagar: relê a página e as abas sem trocar a chave (a tela não pisca).
  const [releitura, setReleitura] = useState(0);
  const atual = useRef({ empresa, busca: '', recorte: '', pagina: '' });
  atual.current.empresa = empresa;

  useEffect(() => {
    const deQuem = empresa;
    let vivo = true;
    const guardar =
      <T,>(set: (f: (g: DaEmpresa<T> | null) => DaEmpresa<T> | null) => void) =>
      (valor: T) =>
        vivo && set((g) => guardarDaEmpresa(g, { empresa: deQuem, valor }, atual.current.empresa));
    api.fetchPipelineStages().then(guardar<KanbanColumn[]>(setEtapas), () => guardar<KanbanColumn[]>(setEtapas)([]));
    api.fetchTenantTimezone(empresa).then(
      (tz) => guardar<{ tz: string | null; falhou: boolean }>(setFuso)({ tz, falhou: false }),
      () => guardar<{ tz: string | null; falhou: boolean }>(setFuso)({ tz: null, falhou: true }),
    );
    return () => {
      vivo = false;
    };
  }, [empresa, tentativa]);

  const doFuso = lerDaEmpresa(fuso, empresa, null as { tz: string | null; falhou: boolean } | null);
  const tz = doFuso && !doFuso.falhou ? doFuso.tz : null;
  // Sem o fuso da empresa, nada de período (CX1112-D26 P2): "Tudo".
  const datas = tz ? datasDoPeriodo(pedido.periodo, diaNoFuso(tz), (d, n) => somaDias(d, -n)) : { de: null, ate: null };

  // Busca.
  const termo = termoDaBusca(pedido.busca);
  const chaveDaBusca = `${empresa}|${tentativa}|${termo ?? ''}`;
  atual.current.busca = chaveDaBusca;
  useEffect(() => {
    if (!termo) return;
    let vivo = true;
    const t = setTimeout(() => {
      void buscarIdsDosContatos(termo, TETO_DA_BUSCA).then(
        (r) => vivo && setBusca((g) => guardarDaEmpresa(g, { empresa: chaveDaBusca, valor: r.ok ? { ids: r.ids } : 'erro' }, atual.current.busca)),
      );
    }, 300);
    return () => {
      vivo = false;
      clearTimeout(t);
    };
    // `termo` está dentro da chave.
  }, [chaveDaBusca]);
  const lidaBusca = termo ? lerDaEmpresa(busca, chaveDaBusca, null) : null;

  // Recorte (busca + período + anúncio): o que as abas contam e a página filtra.
  const recorte: RecorteDosContatos | null = !termo
    ? { ids: null, ...datas, anuncio: pedido.anuncio }
    : lidaBusca && lidaBusca !== 'erro'
      ? { ids: lidaBusca.ids, ...datas, anuncio: pedido.anuncio }
      : null;
  const chaveDoRecorte = recorte ? `${chaveDaBusca}|${datas.de}|${datas.ate}|${pedido.anuncio ?? ''}` : '';
  const chaveDaPagina = recorte ? `${chaveDoRecorte}|${pedido.aba}|${pedido.ordem}|${pedido.pagina}` : '';
  atual.current.recorte = chaveDoRecorte;
  atual.current.pagina = chaveDaPagina;

  // Abas: uma leitura por recorte (trocar de aba, ordem ou página não relê).
  useEffect(() => {
    if (!recorte) return;
    let vivo = true;
    void lerResumoDosContatos(recorte).then(
      (r) => vivo && setResumo((g) => guardarDaEmpresa(g, { empresa: chaveDoRecorte, valor: r.ok ? r.resumo : 'erro' }, atual.current.recorte)),
    );
    return () => {
      vivo = false;
    };
    // O recorte é o da chave.
  }, [chaveDoRecorte, releitura]);

  // Página: as 50 linhas e o lote dos ids dela.
  useEffect(() => {
    if (!recorte) return;
    let vivo = true;
    const guardar = (valor: ContatoDaLista[] | 'erro') => vivo && setPagina((g) => guardarDaEmpresa(g, { empresa: chaveDaPagina, valor }, atual.current.pagina));
    void (async () => {
      const etapaId = pedido.aba !== TODOS && pedido.aba !== SEM_NEGOCIO ? pedido.aba : null;
      const p = await lerPaginaDosContatos({ ...recorte, etapaId, semEtapa: pedido.aba === SEM_NEGOCIO, ordem: NO_BANCO[pedido.ordem], pagina: pedido.pagina });
      if (!vivo) return;
      if (!p.ok) return guardar('erro');
      const etapaIds = [...new Set(p.linhas.flatMap((l) => (l.etapaId ? [l.etapaId] : [])))];
      const c = await lerComplementoDaPagina(
        p.linhas.map((l) => l.id),
        etapaIds,
      );
      if (!c.ok) return guardar('erro');
      guardar(
        p.linhas.map((l) => {
          const mais = c.complemento.porContato[l.id];
          return {
            ...l,
            origem: mais?.origem ?? null,
            campanha: mais?.campanha ?? null,
            responsavel: mais?.responsavel ?? null,
            etapaTipo: l.etapaId ? (c.complemento.tipoDaEtapa[l.etapaId] ?? 'open') : null,
          };
        }),
      );
    })();
    return () => {
      vivo = false;
    };
    // Recorte, aba, ordem e página estão na chave.
  }, [chaveDaPagina, releitura]);

  const tentarDeNovo = useCallback(() => setTentativa((t) => t + 1), []);

  /** Depois de editar: nome e e-mail que o banco devolveu (só na empresa de quem editou); depois, relê. */
  const atualizar = useCallback((deQuem: string, id: string, mudou: { nome: string; email: string | null }) => {
    setPagina((a) => (a && a.empresa.startsWith(`${deQuem}|`) && a.valor !== 'erro' ? { ...a, valor: a.valor.map((x) => (x.id === id ? { ...x, ...mudou } : x)) } : a));
    setReleitura((r) => r + 1);
  }, []);
  /** Depois de apagar: sai da página (só na empresa de quem apagou); depois, relê página e abas. */
  const tirar = useCallback((deQuem: string, id: string) => {
    setPagina((a) => (a && a.empresa.startsWith(`${deQuem}|`) && a.valor !== 'erro' ? { ...a, valor: a.valor.filter((x) => x.id !== id) } : a));
    setReleitura((r) => r + 1);
  }, []);

  const lidoResumo = lerDaEmpresa(resumo, chaveDoRecorte, null);
  const lidaPagina = lerDaEmpresa(pagina, chaveDaPagina, null);
  const lista: ListaDosContatos =
    lidaBusca === 'erro'
      ? { st: 'erro', de: 'busca' }
      : lidoResumo === 'erro' || lidaPagina === 'erro'
        ? { st: 'erro', de: 'lista' }
        : lidoResumo && lidaPagina
          ? { st: 'pronto', contatos: lidaPagina, resumo: lidoResumo, teto: !!lidaBusca && lidaBusca.ids.length >= TETO_DA_BUSCA }
          : { st: 'carregando' };

  const lidas = lerDaEmpresa(etapas, empresa, [] as KanbanColumn[]);
  return {
    empresa,
    /** #35 (PORT-A2, e89): o mesmo período do recorte, para o `FiltroDeAnuncio`. */
    datas,
    lista,
    /** As abas do recorte, assim que chegam (antes da página, e sem piscar ao trocar de aba). */
    resumo: lidoResumo && lidoResumo !== 'erro' ? lidoResumo : null,
    etapas: [...lidas].sort((a, b) => a.position - b.position),
    /** `undefined` = ainda lendo; `null` = a empresa não tem fuso configurado. */
    fuso: doFuso && !doFuso.falhou ? doFuso.tz : undefined,
    /** A leitura do fuso falhou (erro, não "sem fuso"). */
    fusoFalhou: doFuso?.falhou ?? false,
    tentarDeNovo,
    atualizar,
    tirar,
  };
}
