import { useCallback, useEffect, useState } from 'react';
import { erroDoFollowup, FOLLOWUP_PADRAO, type Followup, type ModoDaIa } from '@/lib/configuracoesDaIa';
import { textoDoErro } from '@/lib/textoDoErro';
import { fetchModoEFollowup, salvarModoEFollowup } from '@/services/api';
import type { Carga } from './useFormularioDaIa';

// docs/03-FLUXO.md §14 (D18.2a): modo da IA (Sua IA) e follow-up (Atendimento), lidos e
// gravados pelas cópias do antigo no `api.ts`. `parte`: o que esta página edita; só as
// colunas que mudaram vão no UPDATE (igual ao antigo).
export function useModoEFollowup(parte: 'modo' | 'followup') {
  const [carga, setCarga] = useState<Carga>({ estado: 'carregando' });
  const [tentativa, setTentativa] = useState(0);
  const [modo, setModo] = useState<ModoDaIa>('pro');
  const [followup, setFollowup] = useState<Followup>(FOLLOWUP_PADRAO);
  const [salvo, setSalvo] = useState<{ modo: ModoDaIa; followup: Followup } | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [erroAoSalvar, setErroAoSalvar] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    setCarga({ estado: 'carregando' });
    fetchModoEFollowup().then((r) => {
      if (!vivo) return;
      if ('error' in r) return setCarga({ estado: 'erro' });
      setModo(r.modo);
      setFollowup(r.followup);
      setSalvo({ modo: r.modo, followup: r.followup });
      setCarga({ estado: 'pronto' });
    });
    return () => {
      vivo = false;
    };
  }, [tentativa]);

  const mudarFollowup = useCallback((p: Partial<Followup>) => setFollowup((f) => ({ ...f, ...p })), []);

  const mudados: Partial<Followup> = {};
  if (salvo && parte === 'followup')
    for (const k of ['ligado', 'horas', 'tentativas'] as const) if (followup[k] !== salvo.followup[k]) Object.assign(mudados, { [k]: followup[k] });
  const modoMudou = !!salvo && parte === 'modo' && modo !== salvo.modo;
  // Uma alteração por parte, como nas outras partes da página.
  const alteracoes = modoMudou || Object.keys(mudados).length > 0 ? 1 : 0;
  const aviso = parte === 'followup' && alteracoes > 0 ? erroDoFollowup(followup) : null;

  /** Grava o que mudou. true = gravou (ou não havia o que gravar). */
  const salvar = async (): Promise<boolean> => {
    if (alteracoes === 0) return true;
    if (aviso) return false;
    setSalvando(true);
    setErroAoSalvar(null);
    const r = await salvarModoEFollowup(parte === 'modo' ? { modo } : { followup: mudados });
    setSalvando(false);
    if ('error' in r) {
      // 23514 vem com a frase do antigo; recusa da policy, "sem permissão" (FLUXO §16).
      setErroAoSalvar(textoDoErro(r));
      return false;
    }
    setSalvo({ modo, followup });
    return true;
  };

  const descartar = () => {
    if (salvo) {
      setModo(salvo.modo);
      setFollowup(salvo.followup);
    }
    setErroAoSalvar(null);
  };

  return {
    carga,
    tentarDeNovo: () => setTentativa((n) => n + 1),
    modo,
    setModo,
    followup,
    mudarFollowup,
    alteracoes,
    aviso,
    salvando,
    erroAoSalvar,
    salvar,
    descartar,
  };
}
