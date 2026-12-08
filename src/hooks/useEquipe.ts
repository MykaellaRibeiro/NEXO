import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { guardarDaEmpresa, lerDaEmpresa, type DaEmpresa } from '@/lib/porEmpresa';
import { api } from '@/services/api';
import { alterarFuncao, alterarTime, assinarEquipe, cancelarConvite, convidarMembro, criarFuncao, criarTime, definirRoteamento, desativarFuncao, desativarTime, entregarEmpresa, lerConvitesPendentes, lerFuncoes, lerMembrosDaEquipe, lerMetaDoMes, lerRoteamento, lerTimes, removerMembro, trocarPapel, type ConviteDaEquipe, type FuncaoDaEquipe, type LinhaDeRoteamento, type MembroDaEquipe, type PapelNaEmpresa, type TimeDaEquipe } from '@/services/frente/equipe';

export type Carga<T> = { st: 'carregando' } | { st: 'erro' } | { st: 'pronto'; valor: T };
export interface Organizacao {
  linhas: LinhaDeRoteamento[];
  times: TimeDaEquipe[];
  funcoes: FuncaoDaEquipe[];
}
export interface MetaDoMes {
  receitaMes: number;
  meta: number | null;
}

// docs/03-FLUXO.md §13 (D19a, D19b): o que src/components/Team.tsx da origin/main lê —
// membros (com nome, e-mail e o selo Wolf), convites pendentes (só owner e admin, como o
// antigo, Team.tsx:148), o roteamento (`team_members`), os times e as funções ativos — mais
// a meta do mês (`dashboard_resumo`) e o fuso da empresa para as datas (nunca o do
// navegador). Cada leitura fica marcada com a empresa de quem leu (padrão `porEmpresa`): na
// troca de empresa, nada da anterior aparece, e resposta atrasada dela não entra. O canal de
// `team_members` (`assinarEquipe`) só pede uma releitura e sai na troca de empresa e ao
// sair da tela. Cada ação relê sem esconder a tela (`recarga`).
export function useEquipe() {
  const { tenant } = useAuth();
  const empresa = tenant?.tenantId ?? '';
  const gerencia = tenant?.role === 'owner' || tenant?.role === 'admin';
  const ativa = useRef(empresa);
  ativa.current = empresa;
  const [membros, setMembros] = useState<DaEmpresa<Carga<MembroDaEquipe[]>> | null>(null);
  const [convites, setConvites] = useState<DaEmpresa<Carga<ConviteDaEquipe[]>> | null>(null);
  const [organizacao, setOrganizacao] = useState<DaEmpresa<Carga<Organizacao>> | null>(null);
  const [meta, setMeta] = useState<DaEmpresa<Carga<MetaDoMes>> | null>(null);
  const [fuso, setFuso] = useState<DaEmpresa<string | null> | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [recarga, setRecarga] = useState(0);
  const tentativaVista = useRef(-1);

  useEffect(() => {
    const deQuem = empresa;
    let vivo = true;
    const guardar =
      <T,>(set: (f: (g: DaEmpresa<T> | null) => DaEmpresa<T> | null) => void) =>
      (valor: T) =>
        vivo && set((g) => guardarDaEmpresa(g, { empresa: deQuem, valor }, ativa.current));
    // Tentar de novo (ou a primeira leitura) mostra o carregando; a releitura não.
    if (tentativaVista.current !== tentativa) {
      tentativaVista.current = tentativa;
      for (const set of [setMembros, setConvites, setOrganizacao, setMeta] as ((v: DaEmpresa<Carga<never>>) => void)[]) set({ empresa: deQuem, valor: { st: 'carregando' } });
    }
    void lerMembrosDaEquipe().then((r) => guardar<Carga<MembroDaEquipe[]>>(setMembros)(r.ok ? { st: 'pronto', valor: r.membros } : { st: 'erro' }));
    if (gerencia) void lerConvitesPendentes().then((r) => guardar<Carga<ConviteDaEquipe[]>>(setConvites)(r.ok ? { st: 'pronto', valor: r.convites } : { st: 'erro' }));
    else guardar<Carga<ConviteDaEquipe[]>>(setConvites)({ st: 'pronto', valor: [] });
    void Promise.all([lerRoteamento(), lerTimes(), lerFuncoes()]).then(([l, t, f]) =>
      guardar<Carga<Organizacao>>(setOrganizacao)(l.ok && t.ok && f.ok ? { st: 'pronto', valor: { linhas: l.linhas, times: t.times, funcoes: f.funcoes } } : { st: 'erro' }),
    );
    void lerMetaDoMes().then((r) => guardar<Carga<MetaDoMes>>(setMeta)(r.ok ? { st: 'pronto', valor: { receitaMes: r.receitaMes, meta: r.meta } } : { st: 'erro' }));
    api.fetchMarketingSettings().then(
      (s) => guardar<string | null>(setFuso)(s.timezone || null),
      () => guardar<string | null>(setFuso)(null),
    );
    return () => {
      vivo = false;
    };
  }, [empresa, gerencia, tentativa, recarga]);

  // Tempo real (Team.tsx:193-197): só da empresa ativa; sai na troca e ao desmontar.
  useEffect(() => {
    if (!empresa) return;
    const r = assinarEquipe(() => setRecarga((n) => n + 1));
    return r.ok ? r.cancelar : undefined;
  }, [empresa]);

  const tentarDeNovo = useCallback(() => setTentativa((t) => t + 1), []);
  const reler = useCallback(() => setRecarga((n) => n + 1), []);

  /** Ação da empresa de quem pediu: se a empresa mudou no meio, a resposta é ignorada. */
  const daEmpresa = useCallback(
    async <T,>(f: () => Promise<T>): Promise<T | null> => {
      const deQuem = ativa.current;
      const r = await f();
      if (deQuem !== ativa.current) return null;
      reler();
      return r;
    },
    [reler],
  );

  return {
    empresa,
    gerencia,
    membros: lerDaEmpresa<Carga<MembroDaEquipe[]>>(membros, empresa, { st: 'carregando' }),
    convites: lerDaEmpresa<Carga<ConviteDaEquipe[]>>(convites, empresa, { st: 'carregando' }),
    organizacao: lerDaEmpresa<Carga<Organizacao>>(organizacao, empresa, { st: 'carregando' }),
    meta: lerDaEmpresa<Carga<MetaDoMes>>(meta, empresa, { st: 'carregando' }),
    fuso: lerDaEmpresa<string | null>(fuso, empresa, null),
    /** F114: o fuso desta empresa já foi lido (null depois de lido = a empresa não tem fuso). */
    fusoLido: fuso !== null && fuso.empresa === empresa,
    tentarDeNovo,
    convidar: (email: string, papel: PapelNaEmpresa) => daEmpresa(() => convidarMembro(email, papel)),
    cancelar: (id: string) => daEmpresa(() => cancelarConvite(id)),
    trocarPapel: (userId: string, papel: PapelNaEmpresa) => daEmpresa(() => trocarPapel(userId, papel)),
    remover: (userId: string) => daEmpresa(() => removerMembro(userId)),
    entregar: () => daEmpresa(() => entregarEmpresa()),
    // D19b
    definirRoteamento: (linhaId: string, mudou: { timeId: string | null } | { funcaoId: string | null }) => daEmpresa(() => definirRoteamento(linhaId, mudou)),
    criarTime: (t: { nome: string; descricao: string | null; cor: string }) => daEmpresa(() => criarTime(t)),
    alterarTime: (id: string, mudou: { nome?: string; descricao?: string | null; cor?: string }) => daEmpresa(() => alterarTime(id, mudou)),
    desativarTime: (id: string) => daEmpresa(() => desativarTime(id)),
    criarFuncao: (f: { nome: string; descricao: string | null }) => daEmpresa(() => criarFuncao(f)),
    alterarFuncao: (id: string, mudou: { nome?: string; descricao?: string | null }) => daEmpresa(() => alterarFuncao(id, mudou)),
    desativarFuncao: (id: string) => daEmpresa(() => desativarFuncao(id)),
    /** A mesma gravação do Dashboard (`saveTenantGoal`); lança, quem chama traduz. */
    salvarMeta: (valor: number) => daEmpresa(() => api.saveTenantGoal(valor)),
  };
}
