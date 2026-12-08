// docs/03-FLUXO.md §4, Passo 2: o que o playbook preenche. Arquivo puro (sem alias
// `@/`): o teste em tests/unit importa direto. Os valores são os do contrato
// (`TomDeVoz` e `AcaoDeCompra` no api.ts; CHECK da RPC `save_agent_profile`).

export type Tom = 'formal' | 'consultivo' | 'descontraido';
export type Acao = 'passar_para_equipe' | 'enviar_proposta' | 'qualificar_lead';

export interface FormularioDaIa {
  companyName: string;
  aiName: string;
  role: string;
  products: string;
  differentials: string;
  conversionAction: Acao;
  tone: Tom;
  personality: string;
  neverSay: string;
}
export type Campo = keyof FormularioDaIa;

// docs/03-FLUXO.md §4, Passo 2: rótulos em pt-BR para os valores do contrato.
export const ACOES: { valor: Acao; rotulo: string }[] = [
  { valor: 'passar_para_equipe', rotulo: 'Passa a conversa para a equipe' },
  { valor: 'enviar_proposta', rotulo: 'Envia uma proposta' },
  { valor: 'qualificar_lead', rotulo: 'Continua qualificando o lead' },
];

const CAMPOS_DE_TEXTO = ['companyName', 'aiName', 'role', 'products', 'differentials', 'personality', 'neverSay'] as const;

const normalizar = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Tom em texto livre → valor do contrato; não casou → null. "informal" é testado
 *  antes de "formal" (contém a palavra). */
export function casarTom(texto: string): Tom | null {
  const t = normalizar(texto);
  if (['descontra', 'informal', 'leve'].some((p) => t.includes(p))) return 'descontraido';
  if (t.includes('consult')) return 'consultivo';
  if (t.includes('formal')) return 'formal';
  return null;
}

/** Ação de compra em texto livre → valor do contrato; não casou → null. */
export function casarAcao(texto: string): Acao | null {
  const t = normalizar(texto);
  if (t.includes('proposta')) return 'enviar_proposta';
  if (t.includes('qualific')) return 'qualificar_lead';
  if (['equipe', 'vendedor', 'passar', 'atendente'].some((p) => t.includes(p))) return 'passar_para_equipe';
  return null;
}

export interface Lido {
  fields: Partial<Record<Campo, string>>;
}

/** Onde o playbook escreve: `vazios` (onboarding, D17.2) só preenche campo vazio;
 *  `todos` (Configurações, D18.1) sobrescreve todo campo que o playbook trouxe.
 *  Nos dois, campo que o playbook não trouxe fica como estava e nada é gravado. */
export type ModoDoPlaybook =
  | { modo: 'vazios'; tomEAcaoVazios: boolean; tocouTom: boolean; tocouAcao: boolean }
  | { modo: 'todos' };

/** Aplica o playbook. Em `vazios`, tom e ação contam como vazios só se
 *  `tomEAcaoVazios` (perfil salvo vazio) e o usuário não clicou neles nesta tela.
 *  Texto que não casa não muda o cartão. Devolve o formulário e os campos marcados
 *  "do playbook". */
export function aplicarPlaybook(
  form: FormularioDaIa,
  lido: Lido,
  opcoes: ModoDoPlaybook,
): { form: FormularioDaIa; preenchidos: Campo[] } {
  const todos = opcoes.modo === 'todos';
  const novo = { ...form };
  const preenchidos: Campo[] = [];
  for (const c of CAMPOS_DE_TEXTO) {
    const v = lido.fields[c]?.trim();
    if (v && (todos || form[c].trim() === '')) {
      novo[c] = v;
      preenchidos.push(c);
    }
  }
  const podeTom = todos || (opcoes.tomEAcaoVazios && !opcoes.tocouTom);
  const podeAcao = todos || (opcoes.tomEAcaoVazios && !opcoes.tocouAcao);
  if (podeTom && lido.fields.tone) {
    const tom = casarTom(lido.fields.tone);
    if (tom) {
      novo.tone = tom;
      preenchidos.push('tone');
    }
  }
  if (podeAcao && lido.fields.conversionAction) {
    const acao = casarAcao(lido.fields.conversionAction);
    if (acao) {
      novo.conversionAction = acao;
      preenchidos.push('conversionAction');
    }
  }
  return { form: novo, preenchidos };
}

/** Perguntas que uma leitura do playbook deixa guardadas para o Passo 3: cada leitura
 *  nova SUBSTITUI as anteriores; sem perguntas no retorno, a lista fica vazia (a de uma
 *  leitura antiga nunca sobrevive). */
export function perguntasDaLeitura(lidas: string[]): string[] {
  return lidas.map((q) => q.trim()).filter(Boolean);
}

/** Estado do formulário de Sua IA que a leitura do playbook toca. Fica num objeto só para
 *  a leitura ser aplicada de uma vez sobre o estado MAIS RECENTE (`set(prev => …)`). */
export interface EstadoDaIa {
  form: FormularioDaIa | null;
  doPlaybook: Set<Campo>;
  naoVieram: Set<Campo>;
  tomEAcaoVazios: boolean;
  tocouTom: boolean;
  tocouAcao: boolean;
  // Campos que a última leitura preencheu; null = sem leitura aplicada.
  campos: number | null;
}

export interface Lida {
  fields: Partial<Record<Campo, string>>;
  missing: string[];
}

/** Aplica uma leitura do playbook sobre o estado que receber (o mais recente, quando
 *  usada dentro de `set(prev => …)`). `sobrescrever`: Configurações (modo `todos`). */
export function aplicarLeitura(e: EstadoDaIa, lida: Lida, sobrescrever: boolean): EstadoDaIa {
  if (!e.form) return e;
  const aplicado = aplicarPlaybook(
    e.form,
    { fields: lida.fields },
    sobrescrever ? { modo: 'todos' } : { modo: 'vazios', tomEAcaoVazios: e.tomEAcaoVazios, tocouTom: e.tocouTom, tocouAcao: e.tocouAcao },
  );
  const form = aplicado.form;
  return {
    ...e,
    form,
    doPlaybook: new Set([...e.doPlaybook, ...aplicado.preenchidos]),
    naoVieram: new Set(lida.missing.filter((c): c is Campo => c in form && form[c as Campo] === '')),
    campos: aplicado.preenchidos.length,
  };
}

/** Lê o playbook (`ler` é a chamada à API, que pode demorar) e aplica o resultado com
 *  `set(prev => …)`: o que o usuário mudou enquanto a leitura corria não se perde.
 *  Devolve as perguntas lidas, ou o erro. */
export async function lerEAplicar(
  ler: () => Promise<(Lida & { qualificationQuestions: string[] }) | { error: string }>,
  set: (f: (prev: EstadoDaIa) => EstadoDaIa) => void,
  sobrescrever: boolean,
): Promise<{ perguntas: string[] } | { error: string }> {
  const r = await ler();
  if ('error' in r) return { error: r.error };
  set((prev) => aplicarLeitura(prev, r, sobrescrever));
  return { perguntas: r.qualificationQuestions };
}

/** O perfil salvo está vazio (nenhum campo do `agent_profile` preenchido)? Aí o tom e
 *  a ação que o `fetchAgentStep` devolve são só os padrões dele. */
export function perfilVazio(form: FormularioDaIa): boolean {
  return [form.role, form.products, form.differentials, form.personality, form.neverSay].every((v) => v.trim() === '');
}

/** O passo 2 está completo (FLUXO §4: o passo atual vem do dado)? */
export function passo2Completo(form: FormularioDaIa): boolean {
  return [form.companyName, form.aiName, form.products, form.differentials].every((v) => v.trim() !== '');
}
