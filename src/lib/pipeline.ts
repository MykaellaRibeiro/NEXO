// docs/03-FLUXO.md §7 (D24.1): regras puras do Pipeline. Arquivo sem alias `@/`: o
// teste em tests/unit importa direto.
import { ETAPA_SEM_NOME, quandoNoFuso } from './historico.ts';
import { kindDaEtapa } from './kindDaEtapa.ts';

export interface EtapaDoFunil {
  id: string;
  title: string;
  position: number;
  // Classe do Tailwind antigo ou hex (`pipeline_stages.color`); vira token em corDaEtapa.
  color?: string | null;
  // Etapa de sistema: o nome não muda (o banco recusa).
  isSystem: boolean;
  // F59 (D24.2b): `pipeline_stages.kind` ('open' | 'won' | 'lost'). Ganho e Perdido são
  // por ele, nunca pelo título nem pelo `isSystem` (etapa de sistema pode ser aberta).
  kind?: string | null;
}

/** Ganho ou Perdido (`kind`): não recebe nem solta card por arrasto, não conta como
 *  parado e o negócio nela se reabre (D24.2b). Sem `kind`, aberta, como na main. */
export const ehTerminal = (etapa: EtapaDoFunil | undefined): boolean => !!etapa && kindDaEtapa(etapa.kind) !== 'open';

export interface NegocioDoFunil {
  id: string;
  stageId?: string;
  title: string;
  company: string;
  value: number;
  contactName?: string;
  contactPhone?: string;
  contactSource?: string | null;
  createdAt?: string;
  stageEnteredAt?: string;
}

export const CARDS_POR_VEZ = 30;
const DIA_MS = 24 * 60 * 60 * 1000;
// "Parado: 3 dias ou mais na mesma etapa." Uma regra para todas as etapas abertas; regra
// por etapa ainda não tem contrato (PLANO-FRONT F13).
export const DIAS_PARADO = 3;

/** Nome do card: o contato; sem ele, o título do negócio. */
export const nomeDoNegocio = (n: NegocioDoFunil) => n.contactName?.trim() || n.title?.trim() || 'Sem nome';

/** Empresa só quando é outra coisa além do nome (o `fetchPipeline` repete o nome do
 *  contato e põe "Sem empresa" quando não há). */
export function empresaDoNegocio(n: NegocioDoFunil): string | null {
  const c = n.company?.trim();
  if (!c || c === 'Sem empresa' || c === nomeDoNegocio(n)) return null;
  return c;
}

/** Desde quando o negócio está na etapa: `stageEnteredAt`; sem ele, a criação. */
const entrouEm = (n: NegocioDoFunil) => n.stageEnteredAt ?? n.createdAt ?? null;

/** Duração desde a data (ISO), na mesma régua do card e do drawer: "18 min", "1 h", "2 d". */
function duracaoDesde(desde: string | null, agora: number): string | null {
  if (!desde) return null;
  const min = Math.max(0, Math.floor((agora - Date.parse(desde)) / 60000));
  if (min < 60) return `${min} min`;
  if (min < 60 * 24) return `${Math.floor(min / 60)} h`;
  return `${Math.floor(min / (60 * 24))} d`;
}

/** Tempo na etapa: "18 min", "1 h", "2 d". */
export function tempoNaEtapa(n: NegocioDoFunil, agora: number): string | null {
  return duracaoDesde(entrouEm(n), agora);
}

/** #33 (PORT-A2, e60?): tempo no FUNIL inteiro, desde `createdAt` — diferente de
 *  `tempoNaEtapa` quando o negócio já passou por mais de uma etapa. Mesma régua
 *  (`duracaoDesde`), pra nunca divergir do card nem do drawer. */
export function tempoNoFunil(n: NegocioDoFunil, agora: number): string | null {
  return duracaoDesde(n.createdAt ?? null, agora);
}

/** Parado: 3 dias ou mais na mesma etapa, fora de Ganho e Perdido. */
export function estaParado(n: NegocioDoFunil, etapa: EtapaDoFunil | undefined, agora: number): boolean {
  if (!etapa || ehTerminal(etapa)) return false;
  const desde = entrouEm(n);
  return !!desde && agora - Date.parse(desde) >= DIAS_PARADO * DIA_MS;
}

/** Número que não serve para WhatsApp: vazio ou fora de 10 a 15 dígitos. */
export function semWhatsapp(n: NegocioDoFunil): boolean {
  const digitos = (n.contactPhone ?? '').replace(/\D/g, '');
  return digitos.length < 10 || digitos.length > 15;
}

export type Periodo = 'hoje' | 7 | 30 | 60 | 90 | 'tudo';

/** O período da tela em datas locais da empresa (`p_from`/`p_to` da `pipeline_resumo` e
 *  da `pipeline_lista`, que o banco lê no fuso dela). `hoje` vem do fuso da config; sem
 *  ele (`null`), todo o período (F54: nunca o fuso do navegador). "hoje" = só hoje; N =
 *  de N-1 dias atrás até hoje. */
export function janelaDoPeriodo(
  periodo: Periodo,
  hoje: string | null,
  somaDias: (dia: string, n: number) => string,
): { from: string | null; to: string | null } {
  if (periodo === 'tudo' || !hoje) return { from: null, to: null };
  if (periodo === 'hoje') return { from: hoje, to: hoje };
  return { from: somaDias(hoje, -(periodo - 1)), to: hoje };
}

/** Origem do card (o selo do canal): o valor de `contacts.source`; sem ele, "unknown"
 *  (origem desconhecida é estado normal). */
export const origemDoNegocio = (n: NegocioDoFunil) => n.contactSource || 'unknown';

/** Colunas na ordem de `position`, cada uma com os cards carregados dela na ordem do
 *  banco (`pipeline_lista`: criação mais recente primeiro, depois `id`), para "Ver mais"
 *  continuar de onde parou. O total de cada coluna é o do `pipeline_resumo`. */
export function agrupar<T extends NegocioDoFunil>(negocios: T[], etapas: EtapaDoFunil[]) {
  const ordem = [...etapas].sort((a, b) => a.position - b.position);
  return ordem.map((etapa) => ({ etapa, cards: negocios.filter((n) => n.stageId === etapa.id) }));
}

/** Para onde o card pode ir por arrasto ou "Mover para…": só entre etapas abertas
 *  (`kind`), e nunca para a mesma. Card em Ganho ou Perdido sai por "Reabrir" (D24.2b). */
export function podeMover(origem: EtapaDoFunil | undefined, destino: EtapaDoFunil | undefined): boolean {
  return !!origem && !!destino && !ehTerminal(origem) && !ehTerminal(destino) && origem.id !== destino.id;
}

// F110: mora em `./recusa.ts` (o Atendimento importa de lá, sem esta lib); aqui fica o
// mesmo nome para quem já usava.
export { ehRecusaDePermissao } from './recusa.ts';

// ---------- D24.2a ----------

/** F129 · As recusas das RPCs do Pipeline (`move_deal_stage`, `close_deal`; contrato §4.3) vêm
 *  como "codigo: texto". A tela mostra só uma frase FIXA pelo código, nunca o texto do servidor:
 *  o código sai do prefixo da mensagem (lido, não mostrado) ou do código do Postgres (42501 =
 *  sem permissão). Código desconhecido: a frase padrão de quem chama. */
export type CodigoDoPipeline =
  | 'papel_negado'
  | 'linha_de_outro_tenant'
  | 'produto_inativo'
  | 'invalid_input'
  | 'etapa_ausente'
  | 'destino_terminal'
  | 'tenant_obrigatorio'
  | 'desconhecido';

const FRASES_DO_PIPELINE: Record<Exclude<CodigoDoPipeline, 'desconhecido'>, string> = {
  papel_negado: 'Você não tem permissão para mexer neste negócio.',
  linha_de_outro_tenant: 'Algo deste negócio não é desta empresa. Recarregue a página e tente de novo.',
  produto_inativo: 'Um dos produtos foi desativado no catálogo. Tire-o da venda e tente de novo.',
  invalid_input: 'Algum dado não foi aceito. Confira e tente de novo.',
  etapa_ausente: 'Esta empresa está sem a etapa de Ganho ou de Perdido. Avise a Wolf.',
  destino_terminal: 'Para Ganho ou Perdido, use "Marcar como ganho" ou "Marcar como perdido".',
  tenant_obrigatorio: 'Escolha a empresa e tente de novo.',
};
const PREFIXO_DA_RECUSA = /^([a-z][a-z0-9_]*):/;

/** O código de uma recusa do Pipeline: `{ codigo }` (dos envelopes), o prefixo da mensagem da
 *  RPC ou o código do Postgres. A mensagem só é lida para achar o código. */
export function codigoDaRecusa(erro: unknown): CodigoDoPipeline {
  const e = (erro ?? {}) as { codigo?: unknown; code?: unknown; message?: unknown };
  if (typeof e.codigo === 'string' && (e.codigo === 'desconhecido' || e.codigo in FRASES_DO_PIPELINE)) return e.codigo as CodigoDoPipeline;
  const prefixo = typeof e.message === 'string' ? PREFIXO_DA_RECUSA.exec(e.message.trim())?.[1] : undefined;
  if (prefixo && prefixo in FRASES_DO_PIPELINE) return prefixo as CodigoDoPipeline;
  if (e.code === '42501') return 'papel_negado';
  return 'desconhecido';
}

/** A frase fixa do código; desconhecido: a frase padrão de quem chama. */
export function fraseDoPipeline(codigo: CodigoDoPipeline, padrao: string): string {
  return codigo === 'desconhecido' ? padrao : FRASES_DO_PIPELINE[codigo];
}

/** F184 · Os campos que o painel do negócio edita, um por vez, e as frases de cada um. */
export type CampoDoNegocio = 'title' | 'company' | 'priority' | 'tags' | 'owner_id';
export const FRASES_DA_EDICAO: Record<CampoDoNegocio, { salvo: string; falhou: string }> = {
  title: { salvo: 'Título salvo.', falhou: 'Não deu para salvar o título. Tentar de novo.' },
  company: { salvo: 'Empresa salva.', falhou: 'Não deu para salvar a empresa. Tentar de novo.' },
  priority: { salvo: 'Prioridade salva.', falhou: 'Não deu para salvar a prioridade. Tentar de novo.' },
  tags: { salvo: 'Tags salvas.', falhou: 'Não deu para salvar as tags. Tentar de novo.' },
  owner_id: { salvo: 'Responsável salvo.', falhou: 'Não deu para salvar o responsável. Tentar de novo.' },
};
/** Prioridade do EditDealModal.tsx:42-46 da origin/main. */
export const PRIORIDADES: readonly { valor: 'low' | 'medium' | 'high'; rotulo: string }[] = [
  { valor: 'low', rotulo: 'Baixa' },
  { valor: 'medium', rotulo: 'Média' },
  { valor: 'high', rotulo: 'Alta' },
];

/** Título e empresa digitados no painel, com os limites do CreateDealModal.tsx:53-60 da
 *  origin/main (título de 3 a 100 caracteres; empresa até 100, vazia vale). */
export function lerTitulo(texto: string): { ok: true; valor: string } | { ok: false; erro: string } {
  const t = texto.trim();
  if (t.length < 3) return { ok: false, erro: 'O título precisa de pelo menos 3 caracteres.' };
  if (t.length > 100) return { ok: false, erro: 'O título pode ter no máximo 100 caracteres.' };
  return { ok: true, valor: t };
}
export function lerEmpresa(texto: string): { ok: true; valor: string } | { ok: false; erro: string } {
  const t = texto.trim();
  if (t.length > 100) return { ok: false, erro: 'A empresa pode ter no máximo 100 caracteres.' };
  return { ok: true, valor: t };
}

/** F185 · O formulário do "Novo negócio" (CreateDealModal.tsx:38-70 da origin/main). */
export type FormularioDoNovo = { nome: string; telefone: string; email: string; titulo: string; empresa: string; valor: string; prioridade: 'low' | 'medium' | 'high'; responsavelId: string | null; tags: string };
export type CampoDoNovo = 'nome' | 'telefone' | 'email' | 'titulo' | 'empresa' | 'valor' | 'tags';
export type NovoNegocio = { nome: string; telefone: string; email: string | null; titulo: string; empresa: string; valor: number | null; prioridade: 'low' | 'medium' | 'high'; responsavelId: string | null; tags: string[] };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALOR_MAXIMO_DO_NOVO = 999_999_999;

/** As regras do CreateDealModal.tsx:38-70 da main, com as frases do front: nome de 2 a 100;
 *  telefone de 10 a 20, só números e + - ( ) e espaço; e-mail válido ou vazio; título de 3 a
 *  100; empresa até 100; valor em reais, de 0 a 999.999.999 (vazio = sem valor); tags até 500
 *  caracteres. Devolve o negócio limpo ou a frase de cada campo errado. */
export function lerNovoNegocio(f: FormularioDoNovo): { ok: true; novo: NovoNegocio } | { ok: false; erros: Partial<Record<CampoDoNovo, string>> } {
  const erros: Partial<Record<CampoDoNovo, string>> = {};
  const nome = f.nome.trim();
  if (nome.length < 2) erros.nome = 'O nome precisa de pelo menos 2 caracteres.';
  else if (nome.length > 100) erros.nome = 'O nome pode ter no máximo 100 caracteres.';
  const telefone = f.telefone.trim();
  if (!/^[\d\s+\-()]+$/.test(telefone)) erros.telefone = telefone ? 'O telefone só pode ter números.' : 'Digite o telefone.';
  else if (telefone.length < 10) erros.telefone = 'Telefone incompleto.';
  else if (telefone.length > 20) erros.telefone = 'Telefone longo demais.';
  const email = f.email.trim();
  if (email && !EMAIL.test(email)) erros.email = 'E-mail inválido.';
  const titulo = lerTitulo(f.titulo);
  if ('erro' in titulo) erros.titulo = titulo.erro;
  const empresa = lerEmpresa(f.empresa);
  if ('erro' in empresa) erros.empresa = empresa.erro;
  const valor = lerValorEmReais(f.valor);
  if ('erro' in valor) erros.valor = valor.erro;
  else if (valor.valor !== null && valor.valor > VALOR_MAXIMO_DO_NOVO) erros.valor = 'Valor alto demais.';
  if (f.tags.length > 500) erros.tags = 'As tags podem ter no máximo 500 caracteres.';
  if (Object.keys(erros).length > 0 || 'erro' in titulo || 'erro' in empresa || 'erro' in valor) return { ok: false, erros };
  return {
    ok: true,
    novo: { nome, telefone, email: email || null, titulo: titulo.valor, empresa: empresa.valor, valor: valor.valor, prioridade: f.prioridade, responsavelId: f.responsavelId, tags: lerTags(f.tags) },
  };
}

/** F185 · As frases fixas do "Novo negócio": o que ficou salvo quando falha no meio. */
export const FRASES_DO_NOVO = {
  criado: (etapa: string) => `Negócio criado em ${etapa}.`,
  telefoneRepetido: 'Já existe um contato com este telefone.',
  semEtapa: 'Nenhuma etapa aberta no funil para receber o negócio.',
  semPermissao: 'Você não tem permissão para criar negócio.',
  nadaSalvo: 'Não deu para criar o negócio. Nada foi salvo. Tente de novo.',
  semConferir: (nome: string) => `O contato ${nome} foi salvo, mas não deu para conferir o negócio dele. Confira no Pipeline.`,
  semNegocio: (nome: string) => `O contato ${nome} foi salvo, mas o negócio não foi criado.`,
  incompleto: (nome: string) => `O contato ${nome} foi salvo e o negócio está no funil, mas sem os dados que você preencheu. Abra o negócio e complete.`,
  foraDaEtapa: (nome: string, etapa: string) => `O negócio de ${nome} foi salvo, mas ficou em ${etapa}.`,
};

/** F183 · Tags do negócio digitadas como no EditDealModal.tsx:114 da origin/main: separadas
 *  por vírgula, sem espaço nas pontas, sem as vazias. */
export const lerTags = (texto: string): string[] => texto.split(',').map((t) => t.trim()).filter(Boolean);

/** "Score de qualificação" do drawer (igual a lead/DealDrawerBody.tsx:65-67 da
 *  origin/main): `client_memory.lead_profile.qualification_score`, entre 0 e 100. Sem
 *  número, null (a seção some). */
export function scoreDoNegocio(clientMemory: unknown): number | null {
  const s = (clientMemory as { lead_profile?: { qualification_score?: unknown } } | null)?.lead_profile?.qualification_score;
  return typeof s === 'number' && Number.isFinite(s) ? Math.min(100, Math.max(0, Math.round(s))) : null;
}

// Valor da venda (`deals.value`, numeric(12,2)), igual a src/lib/valorDoDeal.ts:8-28 da
// origin/main. Vazio é "sem valor" (null), nunca 0.
export type LeituraDoValor = { ok: true; valor: number | null } | { ok: false; erro: string };
const VALOR_MAXIMO = 9_999_999_999.99;

/** Texto em reais como a pessoa escreve: "1.500", "1.500,50", "R$ 1500", "1500,5". */
export function lerValorEmReais(texto: string): LeituraDoValor {
  const t = texto.replace(/^\s*R\$\s*/i, '').trim();
  if (t === '') return { ok: true, valor: null };
  if (t.startsWith('-')) return { ok: false, erro: 'O valor não pode ser negativo.' };
  // pt-BR: ponto separa milhar e vírgula separa centavos.
  const normal = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/\.(?=\d{3}(\.|$))/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(normal)) return { ok: false, erro: 'Digite o valor em reais, como 1.500,00.' };
  const valor = Number(normal);
  if (valor > VALOR_MAXIMO) return { ok: false, erro: 'Valor alto demais.' };
  return { ok: true, valor };
}

/** O Pipeline lê `value` nulo como 0: os dois são "sem valor" (o Ganho pergunta). */
export const semValor = (valor: number | null | undefined): boolean => valor == null || valor <= 0;

/** Valor para o campo de edição: "1.500,00"; sem valor, vazio. */
export const valorNoCampo = (valor: number | null | undefined): string =>
  semValor(valor) ? '' : (valor as number).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---------- D24.2b · última decisão da IA (contrato item 16) ----------

/** O `outcome` da `nina_stage_decision_log` (vocabulário fechado no banco,
 *  `nina_stage_decision_log_outcome_check`, 20261106232500) em português. Valor novo no
 *  banco cai em "Outro resultado" até entrar aqui. */
const RESULTADO_DA_DECISAO: Record<string, string> = {
  movido: 'Moveu o negócio de etapa',
  mesmo_estagio: 'Manteve na mesma etapa',
  confianca_baixa: 'Não moveu: confiança baixa',
  tool_nao_chamada: 'Não chegou a decidir',
  guarda_status_human: 'Não moveu: a conversa já está com o vendedor',
  sem_estagio_elegivel: 'Não moveu: nenhuma etapa configurada para a IA',
  sem_deal: 'Sem negócio para mover',
  falha_update: 'Tentou mover e não conseguiu',
  sem_fala_do_lead: 'Não moveu: o lead ainda não respondeu',
  off_hours_aviso_enviado: 'Fora do horário: avisou o lead',
  off_hours_silenciado: 'Fora do horário: não respondeu',
  handoff_bloqueado_qualificacao: 'Não transferiu: qualificação incompleta',
  handoff_fallback_owner: 'Transferiu para o dono (sem vendedor no rodízio)',
  handoff_sem_responsavel: 'Transferiu, mas ficou sem responsável',
  invented_product: 'Barrou uma resposta com produto fora do catálogo',
};

export interface DecisaoParaMostrar {
  deEtapaId: string | null;
  etapaSugeridaId: string | null;
  confianca: number | null;
  resultado: string;
  decididaEm: string;
  motivo: string | null;
}

/** A decisão como o drawer mostra: o resultado em português, "De X para Y" (etapa que
 *  saiu do funil = "uma etapa anterior", nunca um id), a confiança em % e o quando no
 *  fuso da empresa (sem fuso, F54, sem data). */
export function linhaDaDecisao(d: DecisaoParaMostrar, etapas: ReadonlyMap<string, string>, fuso: string | null) {
  const nome = (id: string) => etapas.get(id) ?? ETAPA_SEM_NOME;
  return {
    titulo: RESULTADO_DA_DECISAO[d.resultado] ?? 'Outro resultado',
    etapas: d.deEtapaId && d.etapaSugeridaId ? `De ${nome(d.deEtapaId)} para ${nome(d.etapaSugeridaId)}` : d.etapaSugeridaId ? `Sugeriu ${nome(d.etapaSugeridaId)}` : null,
    confianca: d.confianca === null ? null : `${Math.min(100, Math.max(0, Math.round(d.confianca)))}% de confiança`,
    quando: fuso ? quandoNoFuso(d.decididaEm, fuso) : null,
    motivo: d.motivo?.trim() || null,
  };
}
