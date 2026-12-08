import { useCallback, useEffect, useState } from 'react';
import type { ResultadoDoPlaybook } from '@/components/onboarding/PlaybookDeVendas';
import { lerEAplicar, perfilVazio, type Acao, type Campo, type EstadoDaIa, type FormularioDaIa, type Tom } from '@/lib/casarPlaybook';
import { textoDoErro } from '@/lib/textoDoErro';
import { api } from '@/services/api';

export type Carga = { estado: 'carregando' } | { estado: 'erro' } | { estado: 'pronto' };

const SEM_MARCAS = { doPlaybook: new Set<Campo>(), naoVieram: new Set<Campo>(), tocouTom: false, tocouAcao: false, campos: null };

// Carga, playbook e gravação de Sua IA: o Passo 2 do onboarding (docs/03-FLUXO.md §4)
// e Configurações · Sua IA (§14) usam este hook; cada tela tem o próprio layout.
// `ativo`: só carrega quando a tela pode abrir (o Passo 2 espera o WhatsApp).
// `sobrescrever`: o playbook escreve em todo campo que trouxe (Configurações); sem
// ele, só nos vazios (onboarding).
export function useFormularioDaIa(ativo: boolean, sobrescrever = false) {
  const [carga, setCarga] = useState<Carga>({ estado: 'carregando' });
  const [tentativa, setTentativa] = useState(0);
  // Formulário e marcas do playbook num objeto só: a leitura é aplicada sobre o estado
  // mais recente (D17d), nunca sobre o formulário de antes do `await`.
  const [estado, setEstado] = useState<EstadoDaIa>({ form: null, tomEAcaoVazios: false, ...SEM_MARCAS });
  // O que está gravado: base do "Descartar" e da contagem de alterações.
  const [salvo, setSalvo] = useState<FormularioDaIa | null>(null);
  const [playbook, setPlaybook] = useState('');
  const [lendo, setLendo] = useState(false);
  const [falhaDaLeitura, setFalhaDaLeitura] = useState<'demorou' | 'falhou' | null>(null);
  const [perguntasLidas, setPerguntasLidas] = useState(0);
  const [salvando, setSalvando] = useState(false);
  const [erroAoSalvar, setErroAoSalvar] = useState<string | null>(null);
  const { form } = estado;

  useEffect(() => {
    if (!ativo) return;
    let vivo = true;
    setCarga({ estado: 'carregando' });
    api.fetchAgentStep().then((r) => {
      if (!vivo) return;
      if ('error' in r) return setCarga({ estado: 'erro' });
      // Perfil salvo vazio: o consultivo e o passar_para_equipe são só os padrões.
      setEstado({ form: r.form, tomEAcaoVazios: perfilVazio(r.form), ...SEM_MARCAS });
      setSalvo(r.form);
      setCarga({ estado: 'pronto' });
    });
    return () => {
      vivo = false;
    };
  }, [ativo, tentativa]);

  const mudar = useCallback(<K extends Campo>(campo: K, valor: FormularioDaIa[K]) => {
    setEstado((e) => (e.form ? { ...e, form: { ...e.form, [campo]: valor } } : e));
  }, []);
  const escolherTom = useCallback((tom: Tom) => {
    setEstado((e) => (e.form ? { ...e, tocouTom: true, form: { ...e.form, tone: tom } } : e));
  }, []);
  const escolherAcao = useCallback((acao: Acao) => {
    setEstado((e) => (e.form ? { ...e, tocouAcao: true, form: { ...e.form, conversionAction: acao } } : e));
  }, []);

  const limparMarcas = () => {
    setEstado((e) => ({ ...e, ...SEM_MARCAS }));
    setFalhaDaLeitura(null);
  };

  /** Lê o playbook e aplica no formulário (nada é gravado). Enquanto lê, as telas
   *  desabilitam os campos. Devolve as perguntas que o playbook trouxe; null se a
   *  leitura falhou. */
  const ler = async (): Promise<string[] | null> => {
    if (!form || lendo) return null;
    setLendo(true);
    setFalhaDaLeitura(null);
    setEstado((e) => ({ ...e, campos: null }));
    const r = await lerEAplicar(() => api.readPlaybook(playbook), setEstado, sobrescrever);
    setLendo(false);
    if ('error' in r) {
      setFalhaDaLeitura(r.error === 'timeout' ? 'demorou' : 'falhou');
      return null;
    }
    setPerguntasLidas(r.perguntas.length);
    return r.perguntas;
  };

  // Configurações não usa as perguntas (PLANO-FRONT F11): a frase não as promete.
  const resultado: ResultadoDoPlaybook | null = falhaDaLeitura
    ? { tipo: falhaDaLeitura }
    : estado.campos !== null
      ? { tipo: 'lido', campos: estado.campos, perguntas: sobrescrever ? 0 : perguntasLidas }
      : null;

  /** Grava (gera as instruções e salva o perfil). true = gravou. */
  const salvar = async (): Promise<boolean> => {
    if (!form) return false;
    setSalvando(true);
    setErroAoSalvar(null);
    const r = await api.saveAgentStep(form);
    setSalvando(false);
    if ('error' in r) {
      setErroAoSalvar(textoDoErro(r));
      return false;
    }
    setSalvo(form);
    limparMarcas();
    return true;
  };

  /** Volta ao que está gravado (o texto do playbook fica). */
  const descartar = () => {
    setEstado((e) => ({ ...e, form: salvo, ...SEM_MARCAS }));
    setFalhaDaLeitura(null);
    setErroAoSalvar(null);
  };

  const alteracoes = form && salvo ? (Object.keys(form) as Campo[]).filter((c) => form[c] !== salvo[c]).length : 0;

  return {
    carga,
    tentarDeNovo: () => setTentativa((n) => n + 1),
    form,
    mudar,
    escolherTom,
    escolherAcao,
    doPlaybook: estado.doPlaybook,
    naoVieram: estado.naoVieram,
    playbook,
    setPlaybook,
    lendo,
    resultado,
    ler,
    salvando,
    erroAoSalvar,
    salvar,
    alteracoes,
    descartar,
    // O perfil gravado: "Gerar de novo" (D18.2a) gera a partir dele.
    salvo,
  };
}
