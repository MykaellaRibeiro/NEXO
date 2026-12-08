// docs/03-FLUXO.md §6 (D23.1): regras puras do Atendimento — pastas, busca, rótulo do
// status, mensagens na tela (as do banco mais as provisórias do envio otimista) e o
// anexo de cada uma. Arquivo puro (só imports relativos): o teste em tests/unit importa
// direto, no Deno.
import type { ConversationStatus, DBMessage, DBMessageStatus } from '../types.ts';
import { motivoDaFalha } from './chatMedia.ts';

// ---------- lista ----------

export type Pasta = 'todas' | 'sem-responsavel' | 'minhas' | 'ia';

export const PASTAS: readonly { id: Pasta; rotulo: string }[] = [
  { id: 'todas', rotulo: 'Todas' },
  { id: 'sem-responsavel', rotulo: 'Sem responsável' },
  { id: 'minhas', rotulo: 'Minhas' },
  { id: 'ia', rotulo: 'IA atendendo' },
];

/** O que a lista lê de cada conversa (subconjunto de `UIConversation`). */
export interface ConversaDaLista {
  id: string;
  contactName: string;
  contactPhone: string;
  status: ConversationStatus;
  assignedUserId: string | null;
  lastMessage: string;
}

/** Igual a ChatInterface.tsx:258-263 (origin/main). `meuId` é o `team_members.id` de
 *  quem está logado; sem ele, "Minhas" fica vazia. */
export function naPasta(c: ConversaDaLista, pasta: Pasta, meuId: string | null): boolean {
  if (pasta === 'sem-responsavel') return !c.assignedUserId;
  if (pasta === 'minhas') return !!meuId && c.assignedUserId === meuId;
  if (pasta === 'ia') return c.status === 'nina';
  return true;
}

export function contarPastas(lista: readonly ConversaDaLista[], meuId: string | null): Record<Pasta, number> {
  const r: Record<Pasta, number> = { todas: 0, 'sem-responsavel': 0, minhas: 0, ia: 0 };
  for (const c of lista) for (const p of PASTAS) if (naPasta(c, p.id, meuId)) r[p.id]++;
  return r;
}

const soDigitos = (s: string) => s.replace(/\D/g, '');

/** Igual a ChatInterface.tsx:273-281 (nome, telefone ou última mensagem), sobre as 50
 *  conversas carregadas. O telefone também casa só pelos dígitos ("(11) 9876" acha
 *  "5511987…"). */
export function bateBusca(c: ConversaDaLista, busca: string): boolean {
  const q = busca.trim().toLowerCase();
  if (!q) return true;
  const digitos = soDigitos(q);
  return (
    c.contactName.toLowerCase().includes(q) ||
    c.contactPhone.includes(q) ||
    (digitos.length >= 3 && soDigitos(c.contactPhone).includes(digitos)) ||
    c.lastMessage.toLowerCase().includes(q)
  );
}

export function filtrarConversas<T extends ConversaDaLista>(lista: readonly T[], pasta: Pasta, busca: string, meuId: string | null): T[] {
  return lista.filter((c) => naPasta(c, pasta, meuId) && bateBusca(c, busca));
}

/** A pasta do endereço (`?pasta=sem-responsavel`, D23.2); qualquer outro valor = Todas. */
export function pastaDaUrl(valor: string | null): Pasta {
  return PASTAS.some((p) => p.id === valor) ? (valor as Pasta) : 'todas';
}

/** A lista e as conversas que entraram por fora dela (aberta pelo id, D23.2), sem repetir:
 *  a da lista vale; as de fora vão no começo, como o antigo (useConversations.ts:160-163). */
export function juntarConversas<T extends { id: string }>(lista: readonly T[], deFora: readonly (T | null)[]): T[] {
  const ids = new Set(lista.map((c) => c.id));
  const extras: T[] = [];
  for (const c of deFora) if (c && !ids.has(c.id)) {
    ids.add(c.id);
    extras.push(c);
  }
  return [...extras, ...lista];
}

/** Aviso da pasta "Sem responsável" quando o banco tem mais do que as 50 da lista (D23.2). */
export function avisoDaPasta(total: number | null, naLista: number): string | null {
  return total !== null && total > naLista ? `As ${naLista} mais recentes de ${total}.` : null;
}

/** A linha "Origem" do painel (D23.2, contrato itens 6): anúncio do negócio, campanha do
 *  link ou a `source` do contato (o nome dela vem de quem chama). Sem nada, sem linha. */
export function textoDaOrigem(o: {
  fonte: string | null;
  campanhaDoLink: string | null;
  plataformaDoAnuncio: string | null;
  campanhaDoAnuncio: string | null;
}): { texto: string } | { fonte: string } | null {
  if (o.plataformaDoAnuncio || o.campanhaDoAnuncio) {
    const plataforma = o.plataformaDoAnuncio ? o.plataformaDoAnuncio.charAt(0).toUpperCase() + o.plataformaDoAnuncio.slice(1) : null;
    return { texto: ['Anúncio', plataforma, o.campanhaDoAnuncio].filter(Boolean).join(' · ') };
  }
  if (o.campanhaDoLink) return { texto: `Link · ${o.campanhaDoLink}` };
  return o.fonte ? { fonte: o.fonte } : null;
}

// ---------- status ----------

export type TomDoStatus = 'ia' | 'humano' | 'pausada';

/** Rótulo do status da conversa (FLUXO §6): `nina` = "IA atendendo"; `human` = "Você
 *  atende", "{nome} atende" ou "Equipe atende" (sem responsável); `paused` = "Pausada". */
export function rotuloDoStatus(
  c: Pick<ConversaDaLista, 'status' | 'assignedUserId'>,
  meuId: string | null,
  nomeDoMembro: (id: string) => string | null,
): { texto: string; tom: TomDoStatus } {
  if (c.status === 'nina') return { texto: 'IA atendendo', tom: 'ia' };
  if (c.status === 'paused') return { texto: 'Pausada', tom: 'pausada' };
  if (!c.assignedUserId) return { texto: 'Equipe atende', tom: 'humano' };
  if (meuId && c.assignedUserId === meuId) return { texto: 'Você atende', tom: 'humano' };
  const nome = nomeDoMembro(c.assignedUserId)?.trim();
  return { texto: nome ? `${primeiroNome(nome)} atende` : 'Equipe atende', tom: 'humano' };
}

export function primeiroNome(nome: string): string {
  return nome.trim().split(/\s+/)[0] ?? '';
}

/** Duas letras para o avatar (src/lib/iniciais.ts). */
export { iniciais } from './iniciais.ts';

// ---------- mensagens ----------

export type TipoDeMidia = 'image' | 'document' | 'audio' | 'video';
export interface Midia {
  type: TipoDeMidia;
  path: string;
}

/** Mensagem do envio otimista, ainda sem linha no banco (ou cuja linha ainda não voltou
 *  na leitura). `idReal` chega quando `sendMessage` responde; `falha` quando ele lança
 *  antes de gravar. */
export interface Provisoria {
  id: string;
  conteudo: string;
  midia: Midia | null;
  criadaEm: string;
  idReal: string | null;
  falha: string | null;
}

export type StatusNaTela = DBMessageStatus;

export interface Citacao {
  texto: string;
  /** Caminho no `chat-media` da foto ou do vídeo marcado. */
  midia: { tipo: 'image' | 'video'; caminho: string } | null;
  /** `data:` da miniatura que o WhatsApp mandou do vídeo marcado. */
  miniatura: string | null;
  /** Id da original quando ela está na tela (clique rola até ela). */
  alvo: string | null;
  /** A original não existe no Nexo (`resposta_a`). */
  foraDoNexo: boolean;
}

export interface MensagemNaTela {
  id: string;
  de: 'contato' | 'ia' | 'humano';
  conteudo: string;
  tipo: DBMessage['type'];
  status: StatusNaTela;
  enviadaEm: string;
  /** Anexo enviado pela tela (caminho no bucket `chat-media`), com a URL assinada na hora. */
  anexo: Midia | null;
  /** "Não enviada: {motivo}" — só em `failed`. */
  falha: string | null;
  provisoria: boolean;
  /** O que "Enviar de novo" manda: o mesmo texto e a mesma mídia. */
  reenvio: { conteudo: string; midia: Midia | null } | null;
  /** F103: `messages.whatsapp_message_id` — a mensagem do contato que veio PELO WHATSAPP
   *  (formulário e landing não têm); é o que abre a janela de 24h da Meta. */
  whatsappId: string | null;
  /** Mensagem marcada: a prévia em cima do balão (hooks/useCitacoes.ts). */
  citacao?: Citacao;
}

const TIPOS: readonly TipoDeMidia[] = ['image', 'document', 'audio', 'video'];

/** Igual a src/lib/chatMedia.ts:93 (origin/main, `anexoDaMensagem`) e ao contrato do
 *  backend · contratos-front-1111 item 10: enviada pela tela ou recebida do contato, a
 *  `media_url` é o CAMINHO no bucket privado `chat-media` (`<tenant>/<conversa>/<uuid>.<ext>`),
 *  lido por URL assinada. `http…` é histórico do Nexo antigo e, como lá, fica só o texto;
 *  `data:` também (nunca é caminho do bucket). */
export function anexoDaMensagem(m: Pick<DBMessage, 'type' | 'from_type' | 'media_url'>): Midia | null {
  if (!m.media_url) return null;
  if (!(TIPOS as readonly string[]).includes(m.type)) return null;
  if (/^https?:\/\//i.test(m.media_url) || m.media_url.startsWith('data:')) return null;
  return { type: m.type as TipoDeMidia, path: m.media_url };
}

const ROTULO_DA_MIDIA: Record<TipoDeMidia, string> = { image: 'Imagem', audio: 'Áudio', document: 'Documento', video: 'Vídeo' };
// chatMedia.ts:85-90 (origin/main): o nome do anexo recebido e o do enviado sem texto.
const ROTULO_RECEBIDO: Record<TipoDeMidia, string> = { image: 'Foto recebida', audio: 'Áudio recebido', video: 'Vídeo recebido', document: 'Documento' };
const ROTULO_ENVIADO: Record<TipoDeMidia, string> = { image: 'Imagem enviada', audio: 'Áudio enviado', video: 'Vídeo enviado', document: 'Documento' };

/** Nome do anexo (leitor de tela, link do documento): recebido, o rótulo do tipo;
 *  enviado, o texto ou o rótulo (chatMedia.ts:93-108). */
export function nomeDoAnexo(m: Pick<MensagemNaTela, 'de' | 'conteudo' | 'anexo'>): string {
  if (!m.anexo) return '';
  if (m.de === 'contato') return ROTULO_RECEBIDO[m.anexo.type];
  return m.conteudo || ROTULO_ENVIADO[m.anexo.type];
}

/** O texto que fica no balão junto do anexo (chatMedia.ts:93-108): do contato, sempre o
 *  texto (legenda da foto ou do vídeo e, no áudio, a transcrição, contrato item 8);
 *  enviado, documento e áudio não repetem o texto (ele é o nome do anexo). */
export function textoDoBalao(m: Pick<MensagemNaTela, 'de' | 'conteudo' | 'tipo' | 'anexo'>): string {
  if (m.anexo && m.de !== 'contato' && (m.anexo.type === 'document' || m.anexo.type === 'audio')) return '';
  return textoDaMensagem(m);
}

/** Texto do balão: o conteúdo; sem ele, o rótulo do tipo (igual a ChatInterface.tsx:26-31). */
export function textoDaMensagem(m: Pick<MensagemNaTela, 'conteudo' | 'tipo' | 'anexo'>): string {
  if (m.conteudo) return m.conteudo;
  if (m.anexo) return '';
  return m.tipo in ROTULO_DA_MIDIA ? ROTULO_DA_MIDIA[m.tipo as TipoDeMidia] : '';
}

function doBanco(m: DBMessage): MensagemNaTela {
  const anexo = anexoDaMensagem(m);
  const de = m.from_type === 'user' ? 'contato' : m.from_type === 'nina' ? 'ia' : 'humano';
  return {
    id: m.id,
    de,
    // Linha juntada pelo message-grouper: `content` é a junção (para a IA) e
    // `texto_original` é o texto só desta mensagem (§8 120, como transformDBToUIMessage).
    conteudo: typeof m.metadata?.texto_original === 'string' ? m.metadata.texto_original : (m.content ?? ''),
    tipo: m.type,
    status: m.status,
    enviadaEm: m.sent_at,
    anexo,
    falha: m.status === 'failed' ? `Não enviada: ${motivoDaFalha(m.metadata?.erro_envio as string | undefined)}` : null,
    provisoria: false,
    reenvio: m.status === 'failed' && de === 'humano' ? { conteudo: m.content ?? '', midia: anexo } : null,
    whatsappId: m.whatsapp_message_id ?? null,
  };
}

function daProvisoria(p: Provisoria): MensagemNaTela {
  return {
    id: p.id,
    de: 'humano',
    conteudo: p.conteudo,
    tipo: p.midia?.type ?? 'text',
    status: p.falha ? 'failed' : 'processing',
    enviadaEm: p.criadaEm,
    anexo: p.midia,
    falha: p.falha ? `Não enviada: ${p.falha}` : null,
    provisoria: true,
    reenvio: p.falha ? { conteudo: p.conteudo, midia: p.midia } : null,
    whatsappId: null,
  };
}

/** A linha do banco de cada provisória (D23.1c): pelo `idReal` que o `sendMessage`
 *  devolveu ou, sem ele (envio em voo, ou que deu erro depois de gravar), pela primeira
 *  mensagem minha (`human`) com o mesmo conteúdo e a mesma mídia, enviada no início do
 *  envio ou depois, que nenhuma outra provisória já tomou. Sem par = a provisória fica. */
export function casarProvisorias(banco: readonly DBMessage[], provisorias: readonly Provisoria[]): Map<string, string> {
  const ids = new Set(banco.map((m) => m.id));
  const usadas = new Set<string>();
  const par = new Map<string, string>();
  const casar = (provisoria: string, real: string) => {
    par.set(provisoria, real);
    usadas.add(real);
  };
  for (const p of provisorias) if (p.idReal && ids.has(p.idReal)) casar(p.id, p.idReal);
  for (const p of provisorias) {
    if (par.has(p.id) || p.idReal) continue;
    const real = banco.find(
      (m) =>
        !usadas.has(m.id) &&
        m.from_type === 'human' &&
        (m.content ?? '') === p.conteudo &&
        (m.media_url ?? null) === (p.midia?.path ?? null) &&
        m.sent_at >= p.criadaEm,
    );
    if (real) casar(p.id, real.id);
  }
  return par;
}

/** As do banco em ordem (a página já vem do mais antigo ao mais novo) e, no fim, as
 *  provisórias que ainda não têm linha no banco. Provisória com par some: quem vale é a
 *  linha do banco, com o status dela. Nunca dois balões da mesma mensagem. */
export function juntarMensagens(banco: readonly DBMessage[], provisorias: readonly Provisoria[]): MensagemNaTela[] {
  const par = casarProvisorias(banco, provisorias);
  return [...banco.map(doBanco), ...provisorias.filter((p) => !par.has(p.id)).map(daProvisoria)];
}

/** Provisórias que ainda valem depois de uma leitura: as que não têm linha no banco. */
export function provisoriasPendentes(banco: readonly DBMessage[], provisorias: readonly Provisoria[]): Provisoria[] {
  const par = casarProvisorias(banco, provisorias);
  return provisorias.filter((p) => !par.has(p.id));
}

/** Resposta de uma leitura só vale se a empresa (e a conversa, quando a leitura é de uma
 *  conversa) ainda é a mesma de quando ela começou (D23.1c). */
export interface ChaveDaLeitura {
  tenant: string | null;
  conversa?: string | null;
}
export function leituraAindaVale(inicio: ChaveDaLeitura, agora: ChaveDaLeitura): boolean {
  if (!inicio.tenant || inicio.tenant !== agora.tenant) return false;
  return inicio.conversa === undefined || inicio.conversa === agora.conversa;
}

/** Página mais nova entrando sobre o que já está na tela: as páginas antigas que a
 *  pessoa carregou ficam, desde que a nova encoste nelas (igual a keepOlderMessages,
 *  useConversations.ts:44-53). Sem ponto de contato, vale só a nova. */
export function comPaginaNova(atual: readonly DBMessage[], nova: readonly DBMessage[]): DBMessage[] {
  const primeira = nova[0];
  if (!primeira) return [...atual];
  const i = atual.findIndex((m) => m.id === primeira.id);
  return i > 0 ? [...atual.slice(0, i), ...nova] : [...nova];
}

/** Página anterior entrando no começo, sem repetir o que já está na tela. */
export function comPaginaAnterior(atual: readonly DBMessage[], anterior: readonly DBMessage[]): DBMessage[] {
  const ids = new Set(atual.map((m) => m.id));
  return [...anterior.filter((m) => !ids.has(m.id)), ...atual];
}

/** #10 (PORT-A2, e48): "Carregar mais conversas" — a próxima página no fim, sem repetir
 *  quem já está na tela (igual a comPaginaAnterior, mas no fim). */
export function comMaisConversas<T extends { id: string }>(atual: readonly T[], mais: readonly T[]): T[] {
  const ids = new Set(atual.map((c) => c.id));
  return [...atual, ...mais.filter((c) => !ids.has(c.id))];
}

/** #10 (PORT-A2, e48): releitura silenciosa (sempre página 0, por `realtime`/queda do
 *  canal/ação própria) soma nas páginas que o "Carregar mais" já tinha trazido — atualiza
 *  quem a página 0 devolveu (dados e posição; é como a conversa que recebe mensagem sobe
 *  pro topo sem duplicar) e mantém quem ficou fora dela, sem página carregada de novo. */
export function comRefrescoDaLista<T extends { id: string; lastMessageAt?: string }>(atual: readonly T[], pagina0: readonly T[]): T[] {
  const porId = new Map(atual.map((c) => [c.id, c] as const));
  for (const c of pagina0) porId.set(c.id, c);
  return [...porId.values()].sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? '') || b.id.localeCompare(a.id));
}

const TEXTO_DO_ERRO_DO_ENVIO: Record<string, string> = {
  'Conversa não encontrada nesta empresa. Recarregue a página.': 'a conversa não foi encontrada; recarregue a página',
  'Não foi possível registrar a mensagem. Tente de novo.': 'a mensagem não foi gravada',
  'Não foi possível colocar a mensagem na fila de envio. Tente de novo.': 'a mensagem não entrou na fila de envio',
};

/** Falha do `sendMessage` (que lança): `gravada` = a linha já está no banco (sessão caiu
 *  depois de gravar, ou o disparo falhou); aí não há "Enviar de novo", porque a mensagem
 *  está na fila e reenviar duplicaria. */
export function falhaDoEnvio(e: unknown): { gravada: boolean; texto: string } {
  const err = (e ?? {}) as { name?: string; gravada?: boolean; message?: string };
  const texto = typeof err.message === 'string' && err.message.trim() ? err.message.trim() : 'o envio não saiu';
  if (err.name === 'SessaoExpiradaError') return { gravada: err.gravada === true, texto };
  if (texto.startsWith('Mensagem gravada')) return { gravada: true, texto };
  // R2: as frases fixas que o sendMessage da main lança (`ERRO_DO_ENVIO`, api.ts:1131), no
  // texto curto do balão ("Não enviada: …"). Frase que não está aqui sai como veio (já
  // é texto da tela, nunca o erro do banco: Codex R6 item 6 na main).
  const curto = TEXTO_DO_ERRO_DO_ENVIO[texto];
  return { gravada: false, texto: curto ?? texto };
}

// ---------- F103 · janela de 24h da API oficial ----------

/** As mensagens da tela no formato do `foraDaJanela` da main (`lib/apiOficialNaTela.ts`):
 *  só a do contato (`user`) com `whatsappMessageId` conta. Hora e dia ficam com a
 *  `lib/datasDaConversa.ts` da main (F104), no fuso da empresa. */
export function paraAJanela(mensagens: readonly MensagemNaTela[]): { fromType: string; sentAt: string; whatsappMessageId: string | null }[] {
  return mensagens.map((m) => ({ fromType: m.de === 'contato' ? 'user' : m.de, sentAt: m.enviadaEm, whatsappMessageId: m.whatsappId }));
}
