import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/hooks/useAuth';
import { guardarDaEmpresa, lerDaEmpresa, type DaEmpresa } from '@/lib/porEmpresa';
import { diaNoFuso, instanteNoFuso, somaDias, type TenantActivity, type TenantFeedItem } from '@/services/api';
import { concluirAtividade, DIAS_DA_JANELA, lerAtividades, lerMovimentacoes, reagendarAtividade } from '@/services/frente/atividades';

export type CargaDaAgenda = { st: 'carregando' } | { st: 'erro' } | { st: 'sem_fuso' } | { st: 'pronto'; atividades: TenantActivity[]; fuso: string };
export type CargaDoFeed = { st: 'carregando' } | { st: 'erro' } | { st: 'pronto'; itens: TenantFeedItem[] };

const NAO_GRAVOU = 'Você não tem permissão para isso, ou a atividade não existe mais.';

// Atividades (S2): o que src/pages/Activities.tsx da origin/main lê e grava — a agenda (as
// pendentes e as concluídas em 30 dias) no fuso da empresa e, à parte, as "Movimentações"
// dos mesmos 30 dias (falha delas não derruba a agenda). Concluir, reabrir e reagendar
// mudam a tela na hora e voltam ao que era se o banco recusar (Activities.tsx:110-150).
// Tudo marcado com a empresa de quem leu (padrão `porEmpresa`): na troca, nada da anterior
// aparece e resposta atrasada dela não entra. `reler` relê sem esconder a tela.
export function useAtividades() {
  const { tenant } = useAuth();
  const empresa = tenant?.tenantId ?? '';
  const ativa = useRef(empresa);
  ativa.current = empresa;
  const [agenda, setAgenda] = useState<DaEmpresa<CargaDaAgenda> | null>(null);
  const [feed, setFeed] = useState<DaEmpresa<CargaDoFeed> | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [recarga, setRecarga] = useState(0);
  const tentativaVista = useRef(-1);
  const agendaAgora = useRef(agenda);
  agendaAgora.current = agenda;

  useEffect(() => {
    const deQuem = empresa;
    let vivo = true;
    const guardar =
      <T,>(set: (f: (g: DaEmpresa<T> | null) => DaEmpresa<T> | null) => void) =>
      (valor: T) =>
        vivo && set((g) => guardarDaEmpresa(g, { empresa: deQuem, valor }, ativa.current));
    if (tentativaVista.current !== tentativa) {
      tentativaVista.current = tentativa;
      setAgenda({ empresa: deQuem, valor: { st: 'carregando' } });
      setFeed({ empresa: deQuem, valor: { st: 'carregando' } });
    }
    void lerAtividades().then((r) => {
      if ('error' in r) {
        guardar<CargaDaAgenda>(setAgenda)(r.error === 'sem_fuso' ? { st: 'sem_fuso' } : { st: 'erro' });
        guardar<CargaDoFeed>(setFeed)({ st: 'erro' });
        return;
      }
      guardar<CargaDaAgenda>(setAgenda)({ st: 'pronto', atividades: r.atividades, fuso: r.fuso });
      // N dias = hoje e os N-1 anteriores, desde a meia-noite no fuso (Activities.tsx:72-73).
      const desde = instanteNoFuso(somaDias(diaNoFuso(r.fuso), -(DIAS_DA_JANELA - 1)), '00:00', r.fuso);
      void lerMovimentacoes(desde).then((f) => guardar<CargaDoFeed>(setFeed)('error' in f ? { st: 'erro' } : { st: 'pronto', itens: f.itens }));
    });
    return () => {
      vivo = false;
    };
  }, [empresa, tentativa, recarga]);

  const tentarDeNovo = useCallback(() => setTentativa((t) => t + 1), []);
  const reler = useCallback(() => setRecarga((n) => n + 1), []);

  /** Muda a atividade na tela e grava; recusou, volta ao que era (só na empresa de quem pediu). */
  const mudar = useCallback(async (id: string, muda: (a: TenantActivity) => TenantActivity, gravar: () => Promise<{ ok: true } | { ok: false; error: string }>, erro: string) => {
    const deQuem = ativa.current;
    const g = agendaAgora.current;
    const antes = g && g.empresa === deQuem && g.valor.st === 'pronto' ? g.valor : null;
    if (antes) setAgenda({ empresa: deQuem, valor: { ...antes, atividades: antes.atividades.map((a) => (a.id === id ? muda(a) : a)) } });
    const r = await gravar();
    if (deQuem !== ativa.current) return false;
    if ('error' in r) {
      if (antes) setAgenda((atual) => (atual && atual.empresa === deQuem ? { empresa: deQuem, valor: antes } : atual));
      toast.error(r.error === 'forbidden' ? NAO_GRAVOU : erro);
      return false;
    }
    return true;
  }, []);

  return {
    empresa,
    agenda: lerDaEmpresa<CargaDaAgenda>(agenda, empresa, { st: 'carregando' }),
    feed: lerDaEmpresa<CargaDoFeed>(feed, empresa, { st: 'carregando' }),
    tentarDeNovo,
    reler,
    concluir: (id: string, feita: boolean) =>
      mudar(
        id,
        (a) => ({ ...a, isCompleted: feita, completedAt: feita ? new Date().toISOString() : undefined }),
        () => concluirAtividade(id, feita),
        feita ? 'Não deu para concluir a atividade. Tente de novo.' : 'Não deu para reabrir a atividade. Tente de novo.',
      ),
    reagendar: (id: string, quando: string) => mudar(id, (a) => ({ ...a, scheduledAt: quando }), () => reagendarAtividade(id, quando), 'Não deu para reagendar a atividade. Tente de novo.'),
  };
}
