import { useCallback, useEffect, useState } from 'react';
import { horarioPadrao, horarioUniforme, FUSO_PADRAO, type DiaDoHorario } from '@/components/onboarding/HorarioDaEquipe';
import { textoPadrao } from '@/lib/mensagensDoAtendimento';
import { textoDoErro } from '@/lib/textoDoErro';
import { api } from '@/services/api';
import type { Carga } from './useFormularioDaIa';

export interface FormularioDoAtendimento {
  perguntas: string[];
  doPlaybook: boolean;
  dias: DiaDoHorario[];
  porDia: boolean;
  fuso: string;
  foraDoHorario: string;
  passarParaEquipe: string;
  nomeDaIa: string;
}

// Carga e gravação do Atendimento: o Passo 3 do onboarding (docs/03-FLUXO.md §4) e
// Configurações · Atendimento (§14) usam este hook; cada tela tem o próprio layout.
// `ativo`: só carrega quando a tela pode abrir. `perguntasDoPlaybook`: as que o
// Passo 2 leu nesta sessão (só o onboarding passa).
export function useFormularioDoAtendimento(ativo: boolean, perguntasDoPlaybook: string[] | null = null) {
  const [carga, setCarga] = useState<Carga>({ estado: 'carregando' });
  const [form, setForm] = useState<FormularioDoAtendimento | null>(null);
  // O que está gravado: base do "Descartar" e da contagem de alterações.
  const [salvo, setSalvo] = useState<FormularioDoAtendimento | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [salvando, setSalvando] = useState(false);
  const [erroAoSalvar, setErroAoSalvar] = useState<string | null>(null);

  useEffect(() => {
    if (!ativo) return;
    let vivo = true;
    setCarga({ estado: 'carregando' });
    (async () => {
      const [passo, perfil, horas] = await Promise.all([
        api.fetchAtendimentoStep(),
        api.fetchAgentStep(),
        api.fetchBusinessHours().then((h) => ({ ok: true as const, h }), () => ({ ok: false as const })),
      ]);
      if (!vivo) return;
      if ('error' in passo || !horas.ok) return setCarga({ estado: 'erro' });
      // Nome da IA e empresa só servem para o texto inicial; sem eles, a forma curta.
      const nomes = 'error' in perfil ? { ia: '', empresa: '' } : { ia: perfil.form.aiName, empresa: perfil.form.companyName };
      const dias = horas.h.length === 7 ? horas.h : horarioPadrao();
      const doPlaybook = !!perguntasDoPlaybook && perguntasDoPlaybook.length > 0;
      const lido: FormularioDoAtendimento = {
        perguntas: doPlaybook ? perguntasDoPlaybook!.slice(0, 5) : passo.questions,
        doPlaybook,
        dias,
        porDia: !horarioUniforme(dias),
        fuso: passo.timezone || FUSO_PADRAO,
        // Mensagem já salva na conta: a salva, nunca o padrão.
        foraDoHorario: passo.offHoursMessage || textoPadrao('foraDoHorario', nomes),
        passarParaEquipe: passo.handoffMessage || textoPadrao('passarParaEquipe', nomes),
        nomeDaIa: nomes.ia,
      };
      setForm(lido);
      setSalvo(lido);
      setCarga({ estado: 'pronto' });
    })();
    return () => {
      vivo = false;
    };
  }, [ativo, perguntasDoPlaybook, tentativa]);

  const mudar = useCallback((parte: Partial<FormularioDoAtendimento>) => setForm((f) => (f ? { ...f, ...parte } : f)), []);

  /** As 4 gravações são idempotentes: se uma falhar, salvar de novo repete todas.
   *  true = gravou tudo. */
  const salvar = async (): Promise<boolean> => {
    if (!form) return false;
    setSalvando(true);
    setErroAoSalvar(null);
    const falha = await (async () => {
      const p = await api.saveQualificationQuestions(form.perguntas);
      if ('error' in p) return p;
      try {
        await api.saveBusinessHours(form.dias);
      } catch (e) {
        return { error: (e as { code?: string })?.code === '42501' ? ('forbidden' as const) : ('unknown' as const) };
      }
      const f = await api.saveTimezone(form.fuso);
      if ('error' in f) return f;
      const m = await api.saveAtendimentoMessages({ offHoursMessage: form.foraDoHorario, handoffMessage: form.passarParaEquipe });
      if ('error' in m) return m;
      return null;
    })();
    setSalvando(false);
    if (falha) {
      setErroAoSalvar(textoDoErro(falha));
      return false;
    }
    setSalvo(form);
    return true;
  };

  /** Volta ao que está gravado. */
  const descartar = () => {
    setForm(salvo);
    setErroAoSalvar(null);
  };

  // Uma alteração por parte que muda o que é gravado (a grade por dia é só da tela).
  const alteracoes =
    form && salvo
      ? [
          JSON.stringify(form.perguntas) !== JSON.stringify(salvo.perguntas),
          JSON.stringify(form.dias) !== JSON.stringify(salvo.dias),
          form.fuso !== salvo.fuso,
          form.foraDoHorario !== salvo.foraDoHorario,
          form.passarParaEquipe !== salvo.passarParaEquipe,
        ].filter(Boolean).length
      : 0;

  return { carga, form, mudar, tentarDeNovo: () => setTentativa((n) => n + 1), salvando, erroAoSalvar, salvar, alteracoes, descartar };
}
