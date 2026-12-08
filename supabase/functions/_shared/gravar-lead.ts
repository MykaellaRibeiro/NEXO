import { normalizarTelefoneBR } from "./telefone.ts";
import { codigoDe } from "./log-entrada.ts";
import { TEMPO_LIMITE } from "./tempo-limite.ts";
import { conversaAtivaOuNova } from "./conversa-ativa.ts";

/**
 * GRAVAR LEAD — contato, card e atribuicao. ESCRITOR UNICO.
 * ============================================================================
 * Este modulo e a UNICA escrita de lead do sistema. Nasceu extraido da
 * `lead-capture` (que era a unica ate 29/08) porque a `meta-leadgen-webhook`
 * (B10b peca 2) precisa gravar EXATAMENTE a mesma coisa a partir de outra
 * origem — e duplicar seria criar o segundo escritor da mesma tabela, que e a
 * armadilha declarada deste projeto: os dois divergem no primeiro conserto que
 * so um dos lados recebe.
 *
 * O QUE FICA DE FORA, e de proposito: nada de AUTORIZACAO e nada de HTTP. Cada
 * chamador autoriza do seu jeito — a `lead-capture` pelo codigo de rastreio em
 * `lead_capture_codes`, a `meta-leadgen-webhook` por assinatura HMAC mais
 * `meta_lead_pages.page_id` — e cada um traduz o resultado para o seu proprio
 * contrato de resposta. Por isso este modulo devolve OBJETO, nunca `Response`:
 * a LP responde 500 num erro interno, e o webhook da Meta responde 200 com
 * linha no log, porque 5xx faz a Meta reentregar. Devolver `Response` daqui
 * decidiria isso errado para um dos dois.
 *
 * TUDO AQUI RODA COM `service_role`, QUE BYPASSA RLS. Nenhuma policy protege
 * estas escritas: o escopo de cliente e o `.eq('tenant_id', ...)` em CADA
 * consulta, e ele nao e opcional em nenhuma. `tenantId` vem sempre de quem
 * autorizou o chamador — nunca de campo do corpo da requisicao.
 *
 * ---------------------------------------------------------------------------
 * ABORDAGEM (opcional): a Nina fala primeiro, ~30s depois do formulario
 * ---------------------------------------------------------------------------
 * Decisao do dono do produto em 29/08: quem preenche o formulario as vezes nao
 * clica no botao de WhatsApp da pagina de obrigado, e o lead esfria com o card
 * parado. A LP ja promete contato por WhatsApp, entao a Nina chegando em 30s
 * entrega mais do que foi prometido. 30s porque a pessoa ainda esta na tela;
 * 2-5 min e tarde.
 *
 * COMO O ATRASO ACONTECE, e por que nao ha mecanismo novo: gravamos a linha em
 * `message_grouping_queue` com `process_after = agora + 30s` e chamamos o
 * `message-grouper` UMA vez. Ele le so linhas com `process_after <= now()`
 * (message-grouper:29-31), nao acha nada, e se re-invoca sozinho depois do
 * delay (`scheduleNextProcessing`, message-grouper:374-404) — mecanismo que ja
 * roda em producao para agrupar mensagem de WhatsApp. O cap dele e
 * `Math.min(delayMs, 30000)` (message-grouper:379), ou seja 30s e exatamente o
 * maior atraso que ele resolve num salto.
 *
 * `grouping_delay_seconds` NAO E TOCADO. Aquilo e config do cliente para a
 * janela de agrupamento do WhatsApp dele (clamp 1-60s, _shared/grouping.ts:36).
 * Usa-la para o atraso da LP mudaria o comportamento do canal do cliente para
 * conseguir um efeito de outro fluxo. O `process_after` vai escrito direto.
 *
 * >>> FALHA CONHECIDA, ACEITA, E COM COMO DESCOBRIR <<<
 * O salto de 30s depende do isolate do `message-grouper` sobreviver esses 30
 * segundos. Se o runtime encerrar antes, a linha fica com `processed = false`,
 * NINGUEM re-invoca, e o lead de LP nao recebe nada — sem erro em lugar nenhum,
 * porque contato, card, conversa e mensagem todos existem. No WhatsApp esse
 * buraco se cura sozinho (a proxima mensagem de qualquer lead varre a fila);
 * num lead de LP pode nao haver proximo evento.
 *
 * O CONSERTO DE CAUSA E O VARREDOR DE FILA DO PASSO 7, que nao existe ainda
 * (registrado em nina-orchestrator:252-256). Ate ele existir, isto e falha
 * silenciosa conhecida — nao suposicao.
 *
 * ATE LA, DESCOBRE-SE POR QUERY, nao por log que expira. A propria linha da fila
 * separa os dois estados, porque `process_after` diz quando ela DEVIA ter sido
 * lida:
 *
 *   -- ainda esperando (normal nos primeiros 30s)
 *   SELECT id, created_at, process_after FROM message_grouping_queue
 *    WHERE processed = false AND process_after > now();
 *
 *   -- PRESA: passou da hora e ninguem processou (isolate morto, ou grouper
 *   -- falhou no meio). E o predicado que o varredor do Passo 7 vai usar.
 *   SELECT id, tenant_id, message_id, created_at, process_after
 *     FROM message_grouping_queue
 *    WHERE processed = false AND process_after < now() - interval '2 minutes'
 *    ORDER BY created_at;
 *
 * A margem de 2 minutos existe para nao contar como presa a linha que esta
 * sendo processada agora. O que a query NAO distingue e "o isolate morreu" de
 * "o grouper rodou e falhou no meio do grupo" — os dois deixam a linha em
 * `false`, e os dois pedem a mesma acao. Distinguir exigiria uma coluna de
 * tentativa na fila, que e mudanca de esquema para um dado que ninguem usaria
 * diferente.
 */

export interface LeadEntrada {
  /** Resolvido por quem AUTORIZOU o chamador. Nunca vindo do corpo do POST. */
  tenantId: string;
  /**
   * Telefone do lead, CRU OU NORMALIZADO — tanto faz. Este modulo normaliza na
   * entrada de `gravarLead`, entao o chamador nao precisa (e a `lead-capture`,
   * que ja normaliza para poder responder `400 phone_invalid` antes de chegar
   * aqui, nao e penalizada: `normalizarTelefoneBR` e idempotente — 20 casos
   * medidos em 31/08, incluindo fixo, canonico e local com pontuacao).
   *
   * E metade da identidade do contato (`contacts_tenant_phone_number_unique`).
   */
  phone: string;
  name: string;
  email: string | null;
  city: string | null;
  state: string | null;
  /** `contacts.source`: 'landing_page', 'meta_ads'... (valores do CHECK `contacts_source_check`) */
  source: string;
  /** D21: `contacts.lead_capture_code_id` (LP). So no INSERT do contato novo: first-touch. */
  leadCaptureCodeId?: string | null;
  /** Colunas de qualificacao do CONTATO. Valor null = a origem nao mandou. */
  qualification: Record<string, string | null>;
  /** Colunas ad_* + external_lead_id do CARD, ja montadas pelo chamador. */
  attribution: Record<string, string>;
  /** Id do lead na origem. Separado porque decide o dedupe, antes de escrever. */
  externalLeadId: string | null;
  /** Prefixo de log do chamador: 'LeadCapture', 'MetaLeadgen'. */
  origem: string;
  /**
   * Ausente ou null = comportamento antigo: grava contato e card e para. Nada
   * de conversa, mensagem ou fila. Presente = a Nina aborda em ~30s.
   */
  abordagem?: {
    /**
     * Nome que entra na frase: `lead_capture_codes.lp_name` na LP,
     * `meta_lead_pages.page_name` no Lead Ads. Null vira frase sem nome — nunca
     * um nome inventado.
     */
    origemNome: string | null;
  } | null;
}

/**
 * 30s: decisao de produto (ver cabecalho) E o cap de um salto do
 * `message-grouper` (message-grouper:379). Subir daqui nao quebra — o grouper
 * encadeia saltos de 30s — mas passa a depender de N isolates sobreviverem em
 * sequencia em vez de um.
 */
export const ABORDAGEM_DELAY_SEGUNDOS = 30;

/**
 * A PRIMEIRA FALA DA CONVERSA, montada SO do que o formulario trouxe.
 *
 * Nao existe "oi" sintetico aqui, e a razao nao e estetica: esta linha fica no
 * historico da tela para sempre e volta no prompt em TODO turno seguinte. Uma
 * saudacao que o lead nunca escreveu e dado que mente, no lugar onde o modelo e
 * o vendedor vao acreditar nele.
 *
 * Campo que a origem nao mandou simplesmente nao aparece. Formulario que trouxe
 * so nome e telefone produz a frase da origem e nada mais.
 */
function montarConteudoAbordagem(e: LeadEntrada): string {
  const nome = e.abordagem?.origemNome?.trim();
  const partes: string[] = [
    nome ? `Vim pelo formulário da ${nome}.` : 'Vim pelo formulário.',
  ];

  const q = e.qualification;
  if (q.business_type) partes.push(`Negócio: ${q.business_type}.`);
  if (q.employee_count_range) partes.push(`Funcionários: ${q.employee_count_range}.`);
  if (q.monthly_revenue_range) partes.push(`Faturamento mensal: ${q.monthly_revenue_range}.`);
  if (q.marketing_investment_range) partes.push(`Investimento em marketing: ${q.marketing_investment_range}.`);

  const local = [e.city, e.state].filter(Boolean).join('/');
  if (local) partes.push(`Cidade: ${local}.`);

  return partes.join(' ');
}

export type LeadGravado =
  | {
      ok: true;
      status: 'created' | 'existing';
      contactId: string | null;
      dealId: string | null;
      /** true = reenvio da mesma origem; nada foi criado nesta chamada. */
      deduplicado: boolean;
      /**
       * Ausente quando `abordagem` nao foi pedida. `enfileirada: false` diz que
       * o lead ENTROU mas a Nina NAO vai falar — e o unico caso em que quem
       * chamou precisa gritar, porque contato e card existem e nada mais vai
       * acontecer.
       */
      abordagem?: {
        enfileirada: boolean;
        conversationId: string | null;
        messageId: string | null;
        processAfter: string | null;
        detail?: string;
      };
    }
  | {
      ok: false;
      /**
       * `sem_dono` = tenant sem onboarding (nina_settings.user_id vazio).
       * `telefone_invalido` = `phone` nao e telefone brasileiro reconhecivel.
       */
      motivo: 'sem_dono' | 'erro_interno' | 'telefone_invalido';
      detail: string;
    };

export async function gravarLead(supabase: any, e: LeadEntrada): Promise<LeadGravado> {
  const log = `[${e.origem}]`;

  // ---- FORMA CANONICA DO TELEFONE, AQUI E NAO NO CHAMADOR -------------------
  // O telefone e metade da identidade do contato: a unique e
  // `contacts_tenant_phone_number_unique (tenant_id, phone_number)` e as tres
  // buscas abaixo procuram por `.eq('phone_number', ...)`. Enquanto a garantia
  // de forma morava no CHAMADOR, ela valia para quem lembrasse — e o defeito
  // medido em 29/08 (`5500000000000` e `5500000000000` como duas pessoas, duas
  // conversas e dois cards) nasceu exatamente de origens que gravavam formas
  // diferentes do mesmo numero.
  //
  // A `meta-leadgen-webhook` e o proximo chamador deste modulo e recebe o
  // telefone CRU da Graph. Normalizar aqui e o que impede o mesmo bug de voltar
  // por outra porta com o mesmo formato.
  //
  // DUPLA NORMALIZACAO E INOFENSIVA: a `lead-capture` ja normaliza em :193 (ela
  // precisa, para responder `400 phone_invalid` em vez de 500), e
  // `normalizarTelefoneBR` e IDEMPOTENTE — f(f(x)) === f(x), medido em 31/08
  // sobre 20 casos: canonico de 13 volta identico, fixo fica em 12 sem ganhar o
  // `9`, local comecando em 0/1 fica como esta, e `null` continua `null`.
  //
  // REATRIBUIR `e`: as escritas abaixo e o helper `abordar` (que recebe o mesmo
  // objeto) passam a ler a forma canonica sem cada ponto de uso precisar
  // lembrar de converter. Um `const phone` local cobriria as tres buscas e
  // DEIXARIA `abordar` com o valor cru — que e a mesma classe de defeito, so
  // que dentro do arquivo.
  const phoneCanonico = normalizarTelefoneBR(e.phone);
  if (!phoneCanonico) {
    console.error(`${log} telefone nao reconhecido como brasileiro — nada gravado`);
    return { ok: false, motivo: 'telefone_invalido', detail: 'phone nao e telefone brasileiro reconhecivel' };
  }
  e = { ...e, phone: phoneCanonico };

  // ---- REENVIO: o mesmo lead da origem nunca vira dois cards ----------------
  // ANTES DE QUALQUER ESCRITA, de proposito. Este e o ponto inteiro da coluna
  // `external_lead_id`: quando a Meta reentrega o mesmo `leadgen_id` (webhook
  // com retry) ou a LP repete o POST, nada e criado e o mesmo `deal_id` volta.
  // Deixar para descobrir no 23505 do UPDATE la embaixo seria tarde — o contato
  // ja teria sido inserido e o trigger ja teria criado um card orfao.
  //
  // `.eq('tenant_id', ...)` NAO E OPCIONAL: rodamos com service_role, a RLS nao
  // participa, e sem este filtro um id repetido entre dois clientes devolveria
  // o deal do cliente errado — vazamento de id entre tenants a partir de um
  // endpoint publico.
  if (e.externalLeadId) {
    const { data: known, error: knownError } = await supabase
      .from('deals')
      .select('id')
      .eq('tenant_id', e.tenantId)
      .eq('external_lead_id', e.externalLeadId)
      .maybeSingle();

    if (knownError) {
      console.error(`${log} erro consultando external_lead_id:`, `code=${codigoDe(knownError)}`);
      return { ok: false, motivo: 'erro_interno', detail: 'consulta external_lead_id falhou' };
    }
    if (known) {
      console.log(`${log} reenvio: external_lead_id=${e.externalLeadId} ja tem deal=${known.id} — nada criado`);
      return { ok: true, status: 'existing', contactId: null, dealId: known.id, deduplicado: true };
    }
  }

  // ---- user_id do dono, porque a coluna e NOT NULL --------------------------
  // `contacts.user_id` e NOT NULL (e `deals.user_id` tambem, desde
  // 20260714152224:78). Sao as colunas residuais do modelo antigo de dono —
  // nenhuma policy vigente as usa, mas a constraint continua valendo, e um
  // `user_id: null` daqui morria em 23502 depois de tudo ja estar validado.
  //
  // A resolucao e a mesma do zapi-webhook:98-103: le `nina_settings.user_id` do
  // tenant. Fonte unica, sem fallback por `tenant_members` que criaria uma
  // segunda verdade sobre quem e o dono. O trigger `auto_create_deal_on_contact`
  // copia este valor para `deals.user_id`, entao ele resolve as duas
  // constraints de uma vez.
  // As tres colunas de canal entram no SELECT so por causa da abordagem:
  // `message_grouping_queue.phone_number_id` e NOT NULL, e o valor honesto ali e
  // o canal que VAI enviar — instancia da Z-API ou phone_number_id da Cloud API,
  // conforme `whatsapp_provider`. Uma ida so ao banco, a mesma que ja buscava o
  // dono. Sem abordagem, sobram sem uso e nao custam nada.
  const { data: ownerSettings, error: ownerError } = await supabase
    .from('nina_settings')
    .select('user_id, whatsapp_provider, zapi_instance_id, whatsapp_phone_number_id')
    .eq('tenant_id', e.tenantId)
    .maybeSingle();

  if (ownerError) {
    console.error(`${log} erro lendo nina_settings:`, `code=${codigoDe(ownerError)}`);
    return { ok: false, motivo: 'erro_interno', detail: 'leitura de nina_settings falhou' };
  }

  const ownerId: string | null = ownerSettings?.user_id ?? null;
  if (!ownerId) {
    // Nao e culpa de quem preencheu o formulario: o tenant esta autorizado mas
    // nao tem onboarding feito. Quem chamou decide o status HTTP — o que este
    // modulo garante e que o motivo chega nomeado, e nao como erro generico.
    console.error(`${log} tenant ${e.tenantId} autorizado mas nina_settings.user_id esta vazio — onboarding incompleto, lead NAO criado`);
    return { ok: false, motivo: 'sem_dono', detail: 'nina_settings.user_id vazio' };
  }

  // ---- contato: acha ou cria, sempre escopado pelo tenant -------------------
  // As quatro colunas de qualificacao entram no SELECT porque, quando o contato
  // JA EXISTE, so as vazias sao completadas — e sem le-las nao ha como saber
  // quais sao. Os tres SELECTs deste bloco usam a mesma lista para a linha ter
  // sempre o mesmo formato.
  const contactCols = 'id, employee_count_range, monthly_revenue_range, marketing_investment_range, business_type';

  let { data: contact } = await supabase
    .from('contacts')
    .select(contactCols)
    .eq('phone_number', e.phone)
    .eq('tenant_id', e.tenantId)
    // D21: contato apagado nao conta (o numero volta a criar contato novo).
    .is('deleted_at', null)
    .maybeSingle();

  let status: 'created' | 'existing' = 'existing';

  if (!contact) {
    const { data: newContact, error: insertError } = await supabase
      .from('contacts')
      .insert({
        phone_number: e.phone,
        name: e.name,
        call_name: e.name.split(' ')[0] || null,
        whatsapp_id: e.phone,
        email: e.email,
        city: e.city,
        state: e.state,
        source: e.source,
        ...(e.leadCaptureCodeId ? { lead_capture_code_id: e.leadCaptureCodeId } : {}),
        // Nao ha usuario logado em nenhuma das origens; este e o dono do tenant.
        // Atribuir o lead a uma PESSOA e outro assunto (B12) — aqui o campo
        // existe so para satisfazer a constraint residual.
        user_id: ownerId,
        tenant_id: e.tenantId,
        // Qualificacao no proprio INSERT: uma ida ao banco, e o contato nunca
        // chega a existir sem os campos que a origem mandou.
        ...e.qualification,
      })
      .select(contactCols)
      .single();

    if (insertError) {
      // 23505 AQUI SO PODE SER CORRIDA DENTRO DO MESMO TENANT, desde que
      // `contacts_tenant_phone_number_unique` substituiu a unique global
      // (20260826140000). Dois submits do mesmo formulario, ou duas entregas do
      // mesmo webhook: a segunda insercao perde, re-le a linha vencedora, e o
      // lead nao se duplica nem se perde.
      if (insertError.code === '23505') {
        const { data: raced } = await supabase
          .from('contacts')
          .select(contactCols)
          .eq('phone_number', e.phone)
          .eq('tenant_id', e.tenantId)
          // D21: contato apagado nao conta (o numero volta a criar contato novo).
          .is('deleted_at', null)
          .maybeSingle();
        if (!raced) {
          console.error(`${log} 23505 sem linha vencedora — investigar constraint:`, `code=${codigoDe(insertError)}`);
          return { ok: false, motivo: 'erro_interno', detail: '23505 sem linha vencedora' };
        }
        contact = raced;
      } else {
        console.error(`${log} erro criando contato:`, `code=${codigoDe(insertError)}`);
        return { ok: false, motivo: 'erro_interno', detail: 'insert de contato falhou' };
      }
    } else {
      contact = newContact;
      status = 'created';
    }
  }

  // ---- qualificacao em contato que JA EXISTIA: so completa buraco -----------
  // O caso que obriga isto a existir: o lead falou no WhatsApp primeiro (o
  // contato nasceu em zapi-webhook, sem nenhum campo de qualificacao) e SO
  // DEPOIS preencheu o formulario. Sem este bloco, as respostas que ele acabou
  // de dar seriam jogadas fora.
  //
  // SO PREENCHE O QUE ESTA NULL, nunca sobrescreve. Um campo ja respondido pode
  // ter sido corrigido a mao pelo vendedor depois da conversa, e o formulario e
  // a fonte mais fraca das duas: quem falou com a pessoa sabe mais que o select
  // que ela clicou. O contrario apaga trabalho humano.
  if (status === 'existing') {
    const fill: Record<string, string> = {};
    for (const [col, value] of Object.entries(e.qualification)) {
      if (value !== null && (contact as Record<string, unknown>)[col] == null) fill[col] = value;
    }
    if (Object.keys(fill).length > 0) {
      const { error: fillError } = await supabase
        .from('contacts')
        .update(fill)
        .eq('id', contact!.id)
        // service_role bypassa RLS: o escopo de tenant e este `.eq`, nao a policy.
        .eq('tenant_id', e.tenantId);

      // Falha aqui NAO derruba o lead: o contato existe, o card existe, e o que
      // se perde e um campo de perfil.
      if (fillError) {
        console.error(`${log} erro completando qualificacao:`, `code=${codigoDe(fillError)}`);
      } else {
        console.log(`${log} qualificacao completada em contato existente: ${Object.keys(fill).join(', ')}`);
      }
    }
  }

  // ---- o deal que o TRIGGER criou -------------------------------------------
  // `ad_platform` e `external_lead_id` entram no SELECT porque decidem se o
  // UPDATE de atribuicao pode escrever — ver o bloco seguinte.
  const { data: deal } = await supabase
    .from('deals')
    .select('id, ad_platform, external_lead_id')
    .eq('contact_id', contact!.id)
    .eq('tenant_id', e.tenantId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!deal) {
    console.warn(`${log} contato ${contact!.id} sem deal — tenant ${e.tenantId} provavelmente nao tem estagio ativo em pipeline_stages`);
  }

  // ---- a atribuicao entra no card por UPDATE --------------------------------
  if (deal && Object.keys(e.attribution).length > 0) {
    // As duas condicoes `.is(..., null)` sao a guarda do "segundo toque":
    // escrevem so em card que ainda nao tem dono. Elas vao NA CONSULTA e nao num
    // `if` sobre a linha que acabamos de ler — entre o SELECT acima e este
    // UPDATE cabe outra entrega, e no `if` as duas passariam. No WHERE, o banco
    // decide, e o perdedor atualiza zero linhas.
    const { data: updated, error: attrError } = await supabase
      .from('deals')
      .update(e.attribution)
      .eq('id', deal.id)
      // service_role bypassa RLS: este `.eq` e o que impede escrever no card de
      // outro cliente. Nao existe policy nos protegendo aqui.
      .eq('tenant_id', e.tenantId)
      .is('ad_platform', null)
      .is('external_lead_id', null)
      .select('id');

    if (attrError) {
      // 23505 = corrida no indice unico (tenant_id, external_lead_id): duas
      // entregas do mesmo lead da origem chegaram juntas e esta perdeu. O card
      // do vencedor e a resposta certa — nao ha nada a criar nem a corrigir.
      if (attrError.code === '23505' && e.externalLeadId) {
        const { data: winner } = await supabase
          .from('deals')
          .select('id')
          .eq('tenant_id', e.tenantId)
          .eq('external_lead_id', e.externalLeadId)
          .maybeSingle();
        if (winner) {
          console.log(`${log} corrida em external_lead_id=${e.externalLeadId} — vencedor deal=${winner.id}`);
          return { ok: true, status: 'existing', contactId: contact!.id, dealId: winner.id, deduplicado: true };
        }
      }
      // Qualquer outra falha NAO derruba o lead: o card ja esta no funil e o
      // vendedor tem o que atender. O que se perde e a linha do relatorio, e ela
      // fica no log com o codigo do erro e os NOMES dos campos (H07: valores e
      // objeto de erro fora do log); os valores seguem no corpo da LP.
      console.error(
        `${log} atribuicao NAO gravada no deal ${deal.id} (lead entrou mesmo assim):`,
        `code=${codigoDe(attrError)}`, `campos=${Object.keys(e.attribution).join(",")}`,
      );
    } else if (!updated || updated.length === 0) {
      // Card ja tinha atribuicao. Nao e erro: e o contato existente voltando por
      // outra campanha, e o trigger nao criou card novo para ela.
      console.warn(
        `${log} deal ${deal.id} ja tinha atribuicao — nova NAO aplicada ` +
        `(contato existente, segundo toque sem card proprio): campos=${Object.keys(e.attribution).join(",")}`,
      );
    } else {
      console.log(`${log} atribuicao gravada no deal ${deal.id}: ${Object.keys(e.attribution).join(', ')}`);
    }
  }

  // ---- ABORDAGEM: conversa + primeira fala + fila com 30s -------------------
  // POR ULTIMO, de proposito. Se qualquer coisa daqui falhar, o lead JA esta no
  // funil e o vendedor tem o que atender — o que se perde e a Nina falar
  // primeiro, e isso volta NOMEADO no retorno (`abordagem.enfileirada = false`)
  // em vez de virar silencio. Foi o defeito que o zapi-webhook:544-549 pagou:
  // gravar a mensagem, nao enfileirar, e reportar sucesso.
  let abordagem: Extract<LeadGravado, { ok: true }>['abordagem'] | undefined;
  if (e.abordagem) {
    abordagem = await abordar(supabase, e, contact!.id, ownerId, ownerSettings, log);
  }

  console.log(`${log} status=${status} contact=${contact!.id} deal=${deal?.id ?? 'nenhum'}`);

  return { ok: true, status, contactId: contact!.id, dealId: deal?.id ?? null, deduplicado: false, abordagem };
}

/**
 * Monta o estado que o resto do sistema exige para a Nina responder, e nada
 * mais: conversa, a primeira fala, e a linha da fila com `process_after` no
 * futuro. Nao envia mensagem e nao chama o orquestrador — quem faz isso e a
 * cadeia que ja existe (`message-grouper` -> `nina-orchestrator`).
 */
async function abordar(
  supabase: any,
  e: LeadEntrada,
  contactId: string,
  ownerId: string,
  settings: { whatsapp_provider?: string | null; zapi_instance_id?: string | null; whatsapp_phone_number_id?: string | null } | null,
  log: string,
): Promise<Extract<LeadGravado, { ok: true }>['abordagem']> {
  // CANAL: `message_grouping_queue.phone_number_id` e NOT NULL, e o unico valor
  // honesto ali e o canal que vai enviar. Sem canal configurado nao ha abordagem
  // possivel — e dizer isso agora e melhor que enfileirar algo que morre depois
  // no whatsapp-sender.
  const canal = settings?.whatsapp_provider === 'zapi'
    ? settings?.zapi_instance_id?.trim()
    : settings?.whatsapp_phone_number_id?.trim();

  if (!canal) {
    console.error(`${log} ABORDAGEM NAO FEITA: tenant ${e.tenantId} sem canal de WhatsApp configurado (provider=${settings?.whatsapp_provider ?? '-'}). Lead entrou, Nina nao vai falar.`);
    return { enfileirada: false, conversationId: null, messageId: null, processAfter: null, detail: 'sem canal de whatsapp configurado' };
  }

  // ---- conversa: reusa a ativa, cria se nao houver ---------------------------
  // e58: `_shared/conversa-ativa.ts` — a ativa mais recente (nunca falha com 2+
  // ativas); erro de banco na leitura NAO cria conversa; insert em 23505 (dois
  // envios do mesmo formulario, com o indice unico da parte 3) rele a vencedora.
  const rc = await conversaAtivaOuNova(supabase, { tenantId: e.tenantId, contactId, ownerId, colunas: 'id, status' });
  if ('erro' in rc) {
    console.error(`${log} ABORDAGEM NAO FEITA: ${rc.erro === 'leitura_falhou' ? 'erro lendo a conversa' : 'erro criando conversa'}:`, `code=${rc.codigo}`);
    const detail = rc.erro === 'leitura_falhou' ? 'leitura de conversa falhou' : 'insert de conversa falhou';
    return { enfileirada: false, conversationId: null, messageId: null, processAfter: null, detail };
  }
  const conversation = rc.conversa;

  // ---- a primeira fala -------------------------------------------------------
  // `from_type: 'user'` porque foi o LEAD que produziu este conteudo — ele
  // preencheu o formulario. Nao e licenca poetica: o orquestrador mapeia
  // `from_type === 'user'` para o papel `user` do modelo
  // (nina-orchestrator:849), e a API da Anthropic exige que o historico comece
  // em `user`. Gravar como 'nina' faria a chamada nascer invalida.
  //
  // `whatsapp_message_id` fica NULL: esta mensagem nao veio do WhatsApp e
  // inventar um id de provedor poluiria a chave de deduplicacao do inbound.
  const conteudo = montarConteudoAbordagem(e);

  const { data: mensagem, error: msgError } = await supabase
    .from('messages')
    .insert({
      conversation_id: conversation.id,
      content: conteudo,
      type: 'text',
      from_type: 'user',
      status: 'sent',
      user_id: ownerId,
      tenant_id: e.tenantId,
      sent_at: new Date().toISOString(),
      metadata: { abordagem: true, origem: e.origem, origem_nome: e.abordagem?.origemNome ?? null },
    })
    .select('id')
    .single();

  if (msgError) {
    console.error(`${log} ABORDAGEM NAO FEITA: erro gravando a primeira fala:`, `code=${codigoDe(msgError)}`);
    return { enfileirada: false, conversationId: conversation.id, messageId: null, processAfter: null, detail: 'insert da mensagem falhou' };
  }

  await supabase
    .from('conversations')
    .update({ last_message_at: new Date().toISOString() })
    .eq('id', conversation.id);

  // CONVERSA JA DO VENDEDOR: a mensagem fica (o formulario preenchido e
  // informacao real, e o vendedor tem que ver), mas a Nina NAO entra. Quem
  // barraria de todo jeito e o proprio grouper (`conversation.status === 'nina'`,
  // message-grouper:209) — enfileirar aqui seria contar com a guarda do outro
  // lado e deixar linha na fila que nunca produz nada.
  if (conversation.status !== 'nina') {
    console.log(`${log} abordagem: conversa ${conversation.id} esta em status=${conversation.status} — mensagem gravada, Nina NAO aborda.`);
    return { enfileirada: false, conversationId: conversation.id, messageId: mensagem.id, processAfter: null, detail: `conversa em status=${conversation.status}` };
  }

  // ---- a fila, com o atraso ---------------------------------------------------
  const processAfter = new Date(Date.now() + ABORDAGEM_DELAY_SEGUNDOS * 1000).toISOString();

  const { error: filaError } = await supabase
    .from('message_grouping_queue')
    .insert({
      // NOT NULL na tabela, e nao ha id de provedor aqui. Derivado do id da
      // mensagem para ser unico e rastreavel de volta numa consulta.
      whatsapp_message_id: `form-${mensagem.id}`,
      phone_number_id: canal,
      message_id: mensagem.id,
      tenant_id: e.tenantId,
      // `message_data.from` NAO E DECORATIVO: e por ele que o grouper agrupa
      // (message-grouper:63-66) e, faltando, ele marca a linha como processada e
      // a descarta em silencio (:51-56 acontece ANTES do agrupamento).
      message_data: { from: e.phone, type: 'text', provider: 'formulario', origem: e.origem },
      contacts_data: { profile: { name: e.name } },
      process_after: processAfter,
    });

  if (filaError) {
    console.error(
      `${log} MENSAGEM GRAVADA E NAO ENFILEIRADA — a Nina nao vai abordar este lead.`,
      'message_id:', mensagem.id, `code=${codigoDe(filaError)}`,
    );
    return { enfileirada: false, conversationId: conversation.id, messageId: mensagem.id, processAfter: null, detail: 'insert na fila de agrupamento falhou' };
  }

  // ---- um toque no grouper, que faz o resto ----------------------------------
  // Ele nao vai achar nada pronto (o `process_after` esta no futuro) e vai se
  // reagendar sozinho. Falha aqui NAO e fatal: a linha da fila esta gravada, e
  // qualquer proxima invocacao do grouper — por outra mensagem de qualquer lead,
  // ou pelo varredor do Passo 7 quando existir — a encontra.
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const r = await fetch(`${supabaseUrl}/functions/v1/message-grouper`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${supabaseServiceKey}` },
      body: JSON.stringify({ triggered_by: e.origem }),
      signal: AbortSignal.timeout(TEMPO_LIMITE.edgeMs), // 17/11, _shared/tempo-limite.ts
    });
    if (!r.ok) {
      console.error(`${log} message-grouper respondeu ${r.status} — linha da fila continua valida:`, (await r.text()).slice(0, 300));
    }
  } catch (err) {
    console.error(`${log} falha chamando message-grouper — linha da fila continua valida:`, err instanceof Error ? err.message : String(err));
  }

  console.log(`${log} abordagem enfileirada: conversa=${conversation.id} mensagem=${mensagem.id} process_after=${processAfter}`);
  return { enfileirada: true, conversationId: conversation.id, messageId: mensagem.id, processAfter };
}