// ============= Legacy Types (for backward compatibility) =============
export enum MessageType {
  TEXT = 'text',
  IMAGE = 'image',
  AUDIO = 'audio',
  VIDEO = 'video',
  DOCUMENT = 'document'
}

export enum MessageDirection {
  INCOMING = 'incoming',
  OUTGOING = 'outgoing'
}

export interface User {
  id: string;
  name: string;
  avatar: string;
  role: 'agent' | 'admin';
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  /** `team_members.user_id` (auth.users.id): quem é o usuário logado na equipe.
   *  Nulo em membro sem conta. Opcional só pelos mocks de `constants.ts`:
   *  `fetchTeam` SEMPRE emite o campo. */
  userId?: string | null;
  role: 'admin' | 'manager' | 'agent';
  status: 'active' | 'invited' | 'disabled';
  avatar: string;
  lastActive?: string;
  team_id?: string | null;
  function_id?: string | null;
  weight?: number;
  team?: Team;
  function?: TeamFunction;
}

export interface Team {
  id: string;
  name: string;
  description: string | null;
  color: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface TeamFunction {
  id: string;
  name: string;
  description: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Message {
  id: string;
  content: string;
  timestamp: string;
  direction: MessageDirection;
  type: MessageType;
  status: 'sent' | 'delivered' | 'read';
}

export interface Conversation {
  id: string;
  contactName: string;
  contactPhone: string;
  contactAvatar: string;
  lastMessage: string;
  lastMessageTime: string;
  unreadCount: number;
  tags: string[];
  messages: Message[];
}

// Metadata for AI-created appointments
export interface AppointmentMetadata {
  source?: 'nina_ai' | 'manual';
  conversation_id?: string;
  created_at_conversation?: string;
}

export interface Contact {
  id: string;
  name: string;
  phone: string;
  email: string;
  /**
   * FASE do negócio MAIS RECENTE deste contato — `deals.stage_id` e o `title`
   * que ESTE tenant deu à fase em `pipeline_stages`. `null` nos dois campos =
   * contato sem negócio (ou leitura de deals que falhou), e a tela diz "Sem
   * negócio" em vez de inventar uma fase.
   *
   * SUBSTITUIU o antigo `status: 'lead' | 'customer' | 'churned'`, que NÃO era
   * dado: `contacts` não tem coluna `status`, e o mapeamento cravava `'lead'`
   * em toda linha — a coluna inteira da lista dizia "Lead Qualificado" para
   * todo mundo, inclusive para quem já tinha fechado negócio.
   */
  stageId: string | null;
  stageName: string | null;
  /** `contacts.last_activity` CRU (ISO) ou `null` — quem formata é a tela.
   *
   *  Ele já foi `string` com a data JÁ FORMATADA em pt-BR, e era o bug do
   *  "Invalid Date" em toda linha da lista: a camada de dados formatava
   *  ("31/08/2026") e a tela chamava `new Date()` em cima disso, que o JS não
   *  consegue ler. Dado formatado dentro do tipo é dado que não dá para
   *  reformatar — nem ordenar, nem comparar. Formatação é da vista, sempre. */
  lastContact: string | null;
  /** `contacts.created_at` CRU (ISO 8601, UTC) — quem formata é a tela, mesma
   *  regra do `lastContact` acima.
   *
   *  NÃO é `| null`: a coluna é `NOT NULL` no banco, e deixar o tipo admitir
   *  nulo obrigaria toda comparação de data do filtro (hoje/7/30/90) a carregar
   *  uma guarda para um caso que não existe. */
  createdAt: string;
}

export interface StatMetric {
  label: string;
  value: string;
  trend: string;
  trendUp: boolean;
}

export interface Appointment {
  id: string;
  title: string;
  date: string;
  time: string;
  duration: number;
  type: 'demo' | 'meeting' | 'support' | 'followup';
  description?: string;
  attendees?: string[];
  contact_id?: string;
  contact?: {
    id: string;
    name: string | null;
    phone_number: string;
  };
  metadata?: AppointmentMetadata;
}

export interface Deal {
  id: string;
  title: string;
  company: string;
  value: number;
  stage: string;
  stageId?: string; // New: reference to pipeline_stages
  ownerAvatar: string;
  ownerId?: string;
  ownerName?: string;
  tags: string[];
  dueDate?: string;
  priority: 'low' | 'medium' | 'high';
  contactId?: string;
  contactName?: string;
  contactPhone?: string;
  contactEmail?: string;
  /**
   * Canal de origem do contato — `contacts.source`, vocabulário fechado no
   * banco (`contacts_source_check`): instagram, facebook, google, indicacao,
   * csv, landing_page, whatsapp.
   *
   * `null` É ESTADO NORMAL, não erro nem "ainda carregando": significa origem
   * desconhecida, e é o que fica em contato criado à mão pela tela, que não
   * grava origem. Renderize como desconhecido — nunca como "outro", nunca
   * como zero, nunca escondendo o card.
   *
   * PLANO E NÃO ANINHADO (`contactSource`, não `contact.source`) porque este
   * tipo é plano: `contactName`, `contactPhone` e `contactEmail` já são assim.
   * Criar um objeto `contact` só para este campo seria uma segunda forma de
   * dizer a mesma coisa no mesmo tipo.
   *
   * Opcional só por causa dos mocks de `constants.ts`, que são anteriores a
   * ele: `fetchPipeline` SEMPRE emite o campo, com `null` quando não sabe.
   */
  contactSource?: string | null;
  wonAt?: string;
  lostAt?: string;
  lostReason?: string;
  /**
   * Referência ao motivo em `deal_lost_reasons`. `lostReason` é o rótulo desse
   * mesmo motivo, derivado no banco por trigger — os dois sempre concordam, e
   * quem GRAVA usa este, nunca o texto.
   */
  lostReasonId?: string | null;
  clientMemory?: ClientMemory;
  conversationId?: string;
  /**
   * `scheduled_at` da PRÓXIMA atividade aberta do deal — não do histórico.
   * Vem da segunda query de fetchPipeline, no mesmo padrão de conversationId.
   * NÃO confundir com `dueDate`, que é `deals.due_date`, coluna DATE sem hora
   * e previsão do negócio, não compromisso de agenda.
   */
  nextActivityAt?: string;
  /**
   * `deals.created_at` — quando o negócio ENTROU no funil. Recorte de período
   * e coorte de conversão. NÃO é "tempo na fase atual": isso é `stageEnteredAt`.
   */
  createdAt?: string;
  /**
   * `deals.stage_entered_at` — quando o negócio entrou na etapa ATUAL (o trigger
   * registrar_entrada_em_estagio renova a cada troca). É o que sustenta o
   * "Na etapa há X dias" do drawer (espec §4.3).
   */
  stageEnteredAt?: string;
}

export interface DealActivity {
  id: string;
  dealId: string;
  type: 'note' | 'call' | 'email' | 'meeting' | 'task';
  title: string;
  description?: string;
  scheduledAt?: string;
  completedAt?: string;
  isCompleted: boolean;
  createdBy?: string;
  createdByName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface KanbanColumn {
  id: string;
  title: string;
  color: string;
  position: number;
  isSystem: boolean;
  isActive: boolean;
  isAiManaged: boolean;
  aiTriggerCriteria: string | null;
  /** `pipeline_stages.kind` (D20): 'open' | 'won' | 'lost'. Ganho e Perdido por ele, nunca pelo título. */
  kind?: string;
}


export interface TagDefinition {
  id: string;
  key: string;
  label: string;
  color: string;
  category: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

// ============= Database Types (Real Supabase Schema) =============
export type ConversationStatus = 'nina' | 'human' | 'paused';
export type MessageFromType = 'user' | 'nina' | 'human';
export type DBMessageStatus = 'sent' | 'delivered' | 'read' | 'failed' | 'processing';
export type DBMessageType = 'text' | 'audio' | 'image' | 'document' | 'video';

export interface ClientMemory {
  last_updated: string | null;
  lead_profile: {
    interests: string[];
    lead_stage: string;
    objections: string[];
    products_discussed: string[];
    communication_style: string;
    qualification_score: number;
  };
  sales_intelligence: {
    pain_points: string[];
    next_best_action: string;
    budget_indication: string;
    decision_timeline: string;
  };
  interaction_summary: {
    response_pattern: string;
    last_contact_reason: string;
    total_conversations: number;
    preferred_contact_time: string;
  };
  conversation_history: Array<{
    timestamp: string;
    user_summary: string;
    ai_action: string;
  }>;
}

export interface DBContact {
  id: string;
  phone_number: string;
  whatsapp_id: string | null;
  name: string | null;
  call_name: string | null;
  email: string | null;
  profile_picture_url: string | null;
  tags: string[];
  is_business: boolean;
  is_blocked: boolean;
  blocked_at: string | null;
  blocked_reason: string | null;
  client_memory: ClientMemory;
  first_contact_date: string;
  last_activity: string;
  created_at: string;
  updated_at: string;
}

export interface DBConversation {
  id: string;
  contact_id: string;
  status: ConversationStatus;
  is_active: boolean;
  assigned_user_id: string | null;
  assigned_team: string | null;
  tags: string[];
  // #13 (PORT-A2): opcionais — a lista do Atendimento não pede mais os dois
  // (services/api.ts COLUNAS_DA_CONVERSA), transformDBToUIConversation não os lê.
  metadata?: Record<string, any>;
  nina_context?: Record<string, any>;
  started_at: string;
  last_message_at: string;
  created_at: string;
  updated_at: string;
  /** e70: marcada manualmente como não lida (conversations.marcada_nao_lida_em); null = sem marca. */
  marcada_nao_lida_em?: string | null;
  // Joined data
  contact?: DBContact;
  messages?: DBMessage[];
}

export interface DBMessage {
  id: string;
  conversation_id: string;
  whatsapp_message_id: string | null;
  content: string | null;
  type: DBMessageType;
  from_type: MessageFromType;
  status: DBMessageStatus;
  media_url: string | null;
  media_type: string | null;
  reply_to_id: string | null;
  processed_by_nina: boolean;
  nina_response_time: number | null;
  metadata: Record<string, any>;
  sent_at: string;
  delivered_at: string | null;
  read_at: string | null;
  created_at: string;
}

// ============= Meta Ads =============

/* Contrato de FUNCTION, não linha de tabela. `meta_campaigns` e `meta_ads`
   vêm do `Database` gerado e não precisam de tipo à mão; a resposta da Edge
   Function `meta-list-adaccounts` não existe em lugar nenhum do schema, então
   é escrita aqui e VALIDADA no limite (`api.fetchMetaAdAccounts`).
   `functions.invoke<T>` não checa nada: passar o tipo como parâmetro seria o
   mesmo `as any` com outra grafia. */

export interface MetaAdAccount {
  id: string | null;
  name: string | null;
  /** Inteiro da Graph API, repassado cru pela function. 1 = ativa. */
  accountStatus: number | null;
  currency: string | null;
}

/**
 * `truncated: true` significa que a Meta devolveu `paging.next` e a function
 * NÃO o seguiu ([meta-list-adaccounts/index.ts:197]). Então `accounts` é a
 * PRIMEIRA PÁGINA de até 100 contas, não a lista inteira — a conta procurada
 * pode simplesmente não estar no array. A function não aceita parâmetro de
 * busca nem de página, então filtrar no cliente filtra só o que veio: a tela
 * é obrigada a dizer isso em vez de se comportar como lista fechada.
 */
export interface MetaAdAccountsPage {
  accounts: MetaAdAccount[];
  /** `count` da function — igual a `accounts.length`, não total da Meta. */
  count: number;
  truncated: boolean;
}

/** Erros nomeados da function, mais os dois que só o cliente produz. */
export type MetaFunctionErrorCode =
  | 'forbidden'
  | 'tenant_id_missing'
  | 'meta_token_missing'
  | 'settings_read_failed'
  | 'meta_error'
  | 'meta_unreachable'
  | 'meta_resposta_invalida'
  | 'method_not_allowed'
  | 'internal_error'
  /** 200 com corpo que não casa com `MetaAdAccountsPage` — só o cliente vê. */
  | 'contrato_invalido'
  /** Rede caiu, ou corpo de erro ilegível: não sabemos qual foi a falha. */
  | 'desconhecido';

/**
 * União em vez de `throw`: cada código destes pede uma FRASE diferente na
 * tela (`meta_token_missing` é configuração, `forbidden` é permissão), e um
 * `Error` com mensagem já formatada apagaria a distinção na primeira camada
 * que o repassasse.
 *
 * DISCRIMINANTE DE STRING, não `ok: boolean`. O `tsconfig.json` deste projeto
 * não liga `strict`, e sem `strictNullChecks` o TypeScript apaga os literais
 * `true`/`false` para `boolean` — `if (r.ok)` NÃO estreita a união, e o
 * compilador reclama de `r.code` no galho de erro. Literal de string estreita
 * normalmente. Medido, não suposto.
 */
export type MetaAdAccountsResult =
  | { status: 'ok'; page: MetaAdAccountsPage }
  /**
   * 409 `account_locked`: o tenant JÁ escolheu a conta e a function não lista
   * mais (meta-list-adaccounts/index.ts:184-190). **Não é erro** — é o caminho
   * esperado do segundo clique. Tem status próprio em vez de virar um
   * `MetaFunctionErrorCode` justamente para a tela não ter como pintá-lo de
   * vermelho por descuido: aqui não há nada a corrigir nem o que tentar de novo.
   */
  | { status: 'travada' }
  | { status: 'erro'; code: MetaFunctionErrorCode; httpStatus: number | null };

/* ---------------------------------------------------------------------------
   Escolha da conta — RPC `claim_meta_ad_account` (20260827140000).

   A escolha deixou de ser `update` de navegador: ela grava `nina_settings` e o
   vínculo em `tenant_ad_accounts` na MESMA transação, e TRAVA. Os SQLSTATE
   `PTxxx` da RPC chegam no `code` do erro do supabase-js; a mensagem nomeada
   chega no `message`. Um código por causa, porque cada um pede uma reação
   diferente da tela — e um deles nem é falha.
   --------------------------------------------------------------------------- */
export type MetaClaimErrorCode =
  /** PT409 — já escolhida. NÃO é falha do usuário: a troca é por SQL da Wolf. */
  | 'ad_account_already_set'
  /** PT403 — não é owner/admin deste tenant. */
  | 'forbidden'
  /** PT400 — formato fora de `act_<numero>`. */
  | 'ad_account_id_invalid'
  /** PT400 — chamada sem tenant. É defeito de código, não de dado. */
  | 'tenant_id_missing'
  /** PT404 — tenant sem linha em `nina_settings`: falha de provisionamento. */
  | 'tenant_settings_not_found'
  /** A RPC gravou um id diferente do escolhido. Nunca deveria acontecer. */
  | 'divergencia'
  | 'desconhecido';

export type MetaClaimResult =
  | { status: 'ok'; accountId: string }
  | { status: 'erro'; code: MetaClaimErrorCode; message: string };

/** O que a tela de Marketing precisa. O fuso vem de `nina_settings_public` e
 *  nunca do navegador — invariante do projeto. W06: as contas vêm de
 *  `tenant_ad_accounts` (fonte única, só as ATIVAS); `adAccountId` é a primeira
 *  (conectada há mais tempo), mantida para a tela que mostra uma conta só. */
export interface MarketingSettings {
  adAccountId: string | null;
  adAccountIds: string[];
  timezone: string | null;
}

/** W06 · uma conta de anúncio do Meta numa empresa (`tenant_ad_accounts`).
 *  Membro lê; conectar e desconectar é só da equipe Wolf (RPCs). */
export interface MetaAdAccountLink {
  adAccountId: string;
  connectedAt: string;
  disconnectedAt: string | null;
}

/** W06 · resultado de `connect_meta_ad_account` / `disconnect_meta_ad_account`. */
export type MetaAccountChangeResult =
  | { status: 'ok'; accountId: string }
  | { status: 'erro'; code: 'forbidden' | 'invalid_input' | 'not_found' | 'desconhecido'; message: string };

/**
 * Linha de `meta_campaigns` em camelCase, com CTR e CPC derivados na leitura.
 *
 * `spend`, `impressions` e `clicks` são NULL juntos quando o insight não veio
 * para a janela (`insights_date_start`/`stop` também NULL) — é estado normal,
 * documentado na migration `20260824200000`. `dailyBudget` NULL é igualmente
 * normal: com orçamento no ad set a Meta omite a chave (25/25 na medição do B1).
 */
export interface MetaCampaign {
  id: string;
  campaignId: string;
  name: string | null;
  objective: string | null;
  status: string | null;
  effectiveStatus: string | null;
  /** Como veio da Meta: inteiro na UNIDADE MÍNIMA da moeda da conta. A moeda
   *  não é gravada em `meta_campaigns`, então dividir por 100 seria chute. */
  dailyBudget: number | null;
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  /** Leads na janela, de `actions[action_type = 'lead']` em `meta_campaigns`.
   *
   *  NULL E 0 SÃO DIFERENTES, e a tela precisa distinguir: NULL é "não houve
   *  insight na janela" (spend/impressions/clicks também NULL), 0 é "houve
   *  insight e nenhum lead" — medição, não ausência. Mostrar "0" para NULL
   *  afirmaria zero lead num período que não foi medido.
   *
   *  ESTE CAMPO JÁ DERRUBOU A TELA UMA VEZ, e o motivo vale para qualquer campo
   *  novo daqui: ele foi nomeado no `select` de `fetchMetaCampaigns` antes de a
   *  coluna existir, o PostgREST respondeu 400 (`column meta_campaigns.leads
   *  does not exist`) e a leitura inteira caiu — coluna inexistente não vem
   *  NULL, ela QUEBRA. E o `tsc` não pega: quem tipa o `select` é
   *  `src/integrations/supabase/types.ts`, que estava adiante do banco. A ordem
   *  é migration aplicada -> tipo gerado -> `select`. Hoje a coluna existe
   *  (migration `20260831140000`, verificada no banco de construção). */
  leads: number | null;
  /** cliques ÷ impressões, em %. `null` quando impressões é 0/NULL — não se divide. */
  ctr: number | null;
  /** gasto ÷ cliques, na mesma unidade de `spend`. `null` quando cliques é 0/NULL. */
  cpc: number | null;
  /** gasto ÷ leads, na mesma unidade de `spend`. `null` quando leads é 0/NULL.
   *
   *  DERIVADO, NUNCA GRAVADO: a medição de 31/08 na conta Cliente F mostrou que o
   *  `cost_per_action_type[lead]` da Meta é exatamente gasto ÷ leads até a
   *  quarta casa (CP10: 50.2075 = 1807.47 / 36). Guardá-lo criaria um terceiro
   *  número ao lado dos dois que o produzem, livre para divergir deles. */
  cpl: number | null;
  /** e92 (b) Leva 1 — SÓ da janela (`meta_campaign_window_insights`); `meta_campaigns` não os tem, então ausente aqui. Por campanha, nunca somados. */
  reach?: number | null;
  frequency?: number | null;
  conversasIniciadas?: number | null;
  insightsDateStart: string | null;
  insightsDateStop: string | null;
  syncedAt: string;
}

/**
 * Linha de `meta_ads` em camelCase.
 *
 * `campaignId` é TEXTO sem FK e nullable (migration `20260824180000:17-19`):
 * anúncio pode chegar antes da campanha, ou sem campanha nenhuma. Quem exibir
 * tem que tratar as duas formas de órfão — nulo, e apontando para campanha que
 * não está na tabela.
 *
 * `thumbnailUrl` é URL assinada do fbcdn e EXPIRA (parâmetro `oe=`). Miniatura
 * que não carrega é o estado ESPERADO entre dois syncs; o durável é
 * `creativeId`.
 */
export interface MetaAd {
  id: string;
  adId: string;
  campaignId: string | null;
  name: string | null;
  status: string | null;
  effectiveStatus: string | null;
  creativeId: string | null;
  thumbnailUrl: string | null;
  syncedAt: string;
  format: 'image' | 'video' | 'other' | null;
  videoId: string | null;
}

// ============= Transformed Types for UI =============
/** #20 (e71): quem mandou a última mensagem da conversa, para o prefixo na lista. */
export interface UltimaDe {
  fromType: string | null;
  origem: string | null;
  enviadoPor: string | null;
}

export interface UIConversation {
  id: string;
  contactId: string;
  contactName: string;
  contactPhone: string;
  contactAvatar: string;
  contactEmail: string | null;
  status: ConversationStatus;
  isActive: boolean;
  assignedTeam: string | null;
  assignedUserId: string | null;
  assignedUserName: string | null;
  lastMessage: string;
  lastMessageTime: string;
  /** `conversations.last_message_at` cru (ISO): hora/data da lista no fuso da empresa. */
  lastMessageAt?: string;
  /** #20 (e71): quem mandou a última mensagem (from_type, metadata.origem, metadata.enviado_por). */
  ultimaDe?: UltimaDe;
  unreadCount: number;
  /** e70: marcada manualmente como não lida (até alguém abrir a conversa). */
  naoLidaManual: boolean;
  tags: string[];
  messages: UIMessage[];
  clientMemory: ClientMemory;
}

export interface UIMessage {
  id: string;
  content: string;
  timestamp: string;
  direction: MessageDirection;
  type: MessageType;
  /** 'enviando': gravada/disparada e ainda sem resposta do WhatsApp ('processing'
   *  no banco) — o "Enviar" responde antes do disparo (send-human-message 202). */
  status: 'enviando' | 'sent' | 'delivered' | 'read' | 'failed';
  fromType: MessageFromType;
  mediaUrl: string | null;
  whatsappMessageId: string | null;
  /** Código do motivo quando `status` é 'failed' (messages.metadata.erro_envio, gravado pelo whatsapp-sender). */
  failReason?: string | null;
  /** `messages.sent_at` cru (ISO), para regras de tempo (janela de 24h da API oficial). */
  sentAt?: string;
  /** Mensagem respondida: id da original no Nexo (`messages.reply_to_id`). */
  replyToId?: string;
  /** Original fora do Nexo: o que veio na marcacao (`metadata.resposta_a`, evolution-webhook). */
  respostaA?: { trecho: string | null; tipo: string };
}

// ============= Utility Functions =============
export function transformDBToUIConversation(
  conv: DBConversation,
  messages: DBMessage[]
): UIConversation {
  const sortedMessages = [...messages].sort(
    (a, b) => new Date(a.sent_at).getTime() - new Date(b.sent_at).getTime()
  );

  const lastMsg = sortedMessages[sortedMessages.length - 1];
  const unreadCount = messages.filter(
    m => m.from_type === 'user' && m.status !== 'read'
  ).length;

  return {
    id: conv.id,
    contactId: conv.contact_id,
    contactName: conv.contact?.name || conv.contact?.call_name || conv.contact?.phone_number || 'Desconhecido',
    contactPhone: conv.contact?.phone_number || '',
    contactAvatar: conv.contact?.profile_picture_url || `https://ui-avatars.com/api/?name=${encodeURIComponent(conv.contact?.name || 'U')}&background=0ea5e9&color=fff`,
    contactEmail: conv.contact?.email || null,
    status: conv.status,
    isActive: conv.is_active,
    assignedTeam: conv.assigned_team,
    assignedUserId: conv.assigned_user_id,
    assignedUserName: null, // Will be populated if needed
    lastMessage: lastMsg?.content || '',
    lastMessageTime: formatRelativeTime(conv.last_message_at),
    lastMessageAt: conv.last_message_at,
    unreadCount,
    naoLidaManual: !!conv.marcada_nao_lida_em,
    tags: [...(conv.tags || []), ...(conv.contact?.tags || [])],
    messages: sortedMessages.map(transformDBToUIMessage),
    clientMemory: conv.contact?.client_memory || getDefaultClientMemory(),
  };
}

export function transformDBToUIMessage(msg: DBMessage): UIMessage {
  return {
    id: msg.id,
    // Mensagem do lead juntada pelo message-grouper: `content` e a juncao do grupo
    // (para a IA) e `metadata.texto_original` e o texto so desta mensagem. Linha
    // antiga, sem o campo: `content`, como antes.
    content: typeof msg.metadata?.texto_original === 'string' ? msg.metadata.texto_original : (msg.content || ''),
    timestamp: formatMessageTime(msg.sent_at),
    direction: msg.from_type === 'user' ? MessageDirection.INCOMING : MessageDirection.OUTGOING,
    type: mapDBMessageType(msg.type),
    status: mapDBMessageStatus(msg.status),
    fromType: msg.from_type,
    mediaUrl: msg.media_url,
    whatsappMessageId: msg.whatsapp_message_id,
    failReason: msg.status === 'failed' ? (msg.metadata?.erro_envio ?? null) : null,
    sentAt: msg.sent_at,
    ...(msg.reply_to_id ? { replyToId: msg.reply_to_id } : {}),
    ...(msg.metadata?.resposta_a && typeof msg.metadata.resposta_a.tipo === 'string'
      ? { respostaA: { trecho: msg.metadata.resposta_a.trecho ?? null, tipo: msg.metadata.resposta_a.tipo } }
      : {}),
  };
}

function mapDBMessageType(type: DBMessageType): MessageType {
  switch (type) {
    case 'image': return MessageType.IMAGE;
    case 'audio': return MessageType.AUDIO;
    case 'video': return MessageType.VIDEO;
    case 'document': return MessageType.DOCUMENT;
    default: return MessageType.TEXT;
  }
}

function mapDBMessageStatus(status: DBMessageStatus): UIMessage['status'] {
  switch (status) {
    case 'processing': return 'enviando';
    case 'read': return 'read';
    case 'delivered': return 'delivered';
    case 'failed': return 'failed';
    default: return 'sent';
  }
}

function formatRelativeTime(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return 'Agora';
  if (diffMins < 60) return `${diffMins}min`;
  if (diffHours < 24) return `${diffHours}h`;
  if (diffDays === 1) return 'Ontem';
  if (diffDays < 7) return `${diffDays}d`;
  
  return date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

function formatMessageTime(dateStr: string): string {
  const date = new Date(dateStr);
  return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function getDefaultClientMemory(): ClientMemory {
  return {
    last_updated: null,
    lead_profile: {
      interests: [],
      lead_stage: 'new',
      objections: [],
      products_discussed: [],
      communication_style: 'unknown',
      qualification_score: 0
    },
    sales_intelligence: {
      pain_points: [],
      next_best_action: 'qualify',
      budget_indication: 'unknown',
      decision_timeline: 'unknown'
    },
    interaction_summary: {
      response_pattern: 'unknown',
      last_contact_reason: '',
      total_conversations: 0,
      preferred_contact_time: 'unknown'
    },
    conversation_history: []
  };
}
