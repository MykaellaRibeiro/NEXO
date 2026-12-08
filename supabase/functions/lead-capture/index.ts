import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
// Forma canonica de `contacts.phone_number` — a regra do nono digito e o motivo
// de ela ser compartilhada estao no cabecalho do modulo. Ver tambem :82-92.
import { normalizarTelefoneBR } from "../_shared/telefone.ts";
// SEG-1b: o mesmo hash da §8 88 (sha256(valor | TRACKING_IP_SALT | dia)), sem copiar.
import { hashDoIp, ipDaRequisicao } from "../tracking-redirect/logica.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// ============================================================================
// LEAD-CAPTURE — formulario de landing page -> lead no funil do cliente certo
// ============================================================================
// B10a, item (d) da lista do Pessoa B. Quem chama e o HTML de uma LP da Wolf, que
// nao tem como emitir JWT do Supabase — por isso `verify_jwt = false` em
// config.toml, do lado dos dois webhooks.
//
// A TRANCA E O CODIGO DE RASTREIO, E SO ELE. Nao ha usuario logado, entao nao ha
// `auth.uid()`, nao ha `is_tenant_member` e a RLS nao participa: este endpoint
// roda com a service_role DO PROPRIO AMBIENTE (nunca uma chave vinda do
// chamador) e portanto BYPASSA RLS. O que impede um POST de criar lead no
// cliente errado e uma regra so, e ela vale para TODO insert daqui:
//   o `tenant_id` usado e o que `lead_capture_codes` devolveu para aquele
//   codigo — NUNCA um valor vindo do corpo. O corpo nao tem como falar de
//   tenant; se um dia tiver, e bug.
//
// 404 GENERICO PARA CODIGO INVALIDO — QUEBRA DELIBERADA DA CONVENCAO VIZINHA.
// `zapi-webhook` e `whatsapp-webhook` devolvem HTTP 200 com `{status:'...'}`
// para todo desfecho de negocio (zapi-webhook:642, e :311 devolve 200 ate para
// `not_in_test_allowlist`); 500 e so excecao. Aqui NAO se segue isso, e o motivo
// e que este endpoint e o unico dos tres que qualquer pessoa na internet pode
// chamar em volume. Codigo que nao existe, codigo inativo e codigo com typo
// respondem TODOS o mesmo 404 com o mesmo corpo: qualquer diferenca entre eles
// transformaria o endpoint em oraculo de "este codigo de rastreio existe?", que
// e o passo anterior a despejar lead falso no funil de um cliente especifico.
// Por isso tambem nao ha mensagem descritiva no 404 e nao ha eco do codigo na
// resposta — o codigo aparece so no log da function.
//
// O DEAL NAO E CRIADO AQUI, DE PROPOSITO. Existe trigger vivo
// `auto_create_deal_on_contact AFTER INSERT ON contacts`
// (20260304184800:30-34 -> corpo em 20260715032159:43-58, SECURITY DEFINER):
// ele mesmo acha o primeiro estagio (`is_active` + tenant, `ORDER BY position`)
// e insere o deal. Inserir deal aqui daria DOIS cards por lead. O que este
// endpoint faz e LER o deal que o trigger criou, para devolver o id.
// Se o tenant nao tiver nenhum estagio ativo, o trigger faz `RETURN NEW` sem
// criar nada: o contato existe, `deal_id` volta ausente, e isso vira warning no
// log em vez de silencio.
//
// ---------------------------------------------------------------------------
// B10c — ATRIBUICAO DE ANUNCIO: COMO ELA CHEGA NO DEAL QUE O TRIGGER CRIOU
// ---------------------------------------------------------------------------
// O trigger insere o deal a partir de `contacts` e COPIA SO title/contact_id/
// stage_id/user_id/tenant_id (20260715032159:52-53). Ele nao conhece campo de
// anuncio e nao tem de onde tirar: os dados de atribuicao chegam no corpo do
// POST, nao na linha do contato.
//
// Tres caminhos foram considerados; o escolhido e o (1):
//   (1) ESCOLHIDO — UPDATE no deal depois do insert do contato. O endpoint ja
//       precisava LER esse deal para devolver o `deal_id`, entao a linha ja
//       esta na mao: vira `.update()` no mesmo id, escopado por tenant_id.
//       Zero mudanca de trigger, zero coluna nova em contacts, nada de caminho
//       paralelo ao que ja existe.
//   (2) RECUSADO — replicar as colunas de anuncio em `contacts` para o trigger
//       copiar. Poria atribuicao em duas tabelas e criaria a segunda verdade
//       sobre de qual anuncio veio o lead; e atribuicao e do EVENTO, nao da
//       pessoa (ver migration 20260826160000:12-17).
//   (3) RECUSADO — inserir o deal aqui com atribuicao e desligar o trigger para
//       este caminho. E exatamente o caminho paralelo que o projeto proibe, e
//       duplicaria a regra de "qual e o primeiro estagio".
//
// O CUSTO DO (1), DITO POR ESCRITO: existe uma janela de milissegundos em que o
// card ja esta no funil sem atribuicao. Nenhuma tela le estas colunas hoje e o
// insight roda em lote, entao a janela nao tem observador — mas ela existe, e
// se um dia algo reagir ao card no instante da criacao, isto e o que quebra.
//
// SEGUNDO TOQUE NAO GERA CARD, E ISSO NAO E BUG DESTE ENDPOINT: o trigger e
// AFTER INSERT ON contacts. Contato que ja existia (veio pelo WhatsApp, ou
// preencheu a LP semana passada) nao gera deal novo, entao um lead vindo de
// OUTRA campanha nao tem card proprio onde gravar a atribuicao nova. Por isso o
// UPDATE so escreve em card AINDA SEM ATRIBUICAO: sobrescrever apagaria o
// anuncio que de fato gerou o card e falsearia o relatorio. Quando o card ja
// tem dono, o endpoint registra no log e nao mexe.
// ============================================================================

// A NORMALIZACAO SAIU DAQUI em 29/08, para `_shared/telefone.ts`. Esta funcao
// era o unico normalizador do repo e vivia no unico caminho que NAO recebe
// WhatsApp — os dois webhooks gravavam a string do provedor como veio. Faltava
// o nono digito: '(81) 9993-1299' virava `5500000000000` e a mesma pessoa
// chegando pelo WhatsApp como `5500000000000` abria um SEGUNDO contato, com
// segunda conversa e segundo card. Esta medido no banco (o par "Pessoa A"), e
// com a abordagem de LP passou a produzir duas Ninas para o mesmo lead.
//
// A regra do nono digito e o motivo de o comprimento ser testado antes do
// primeiro digito estao no cabecalho do modulo. O comportamento para numero
// estrangeiro nao mudou: `null` aqui continua virando `400 phone_invalid`.
// O import esta no topo do arquivo.

// Campo de texto OPCIONAL do corpo. Ausente, nao-string e string so de espaco
// viram todos `null` — a mesma linha, repetida 15 vezes, era o que ia acontecer
// com os campos novos. `''` do formulario (select que ninguem escolheu) tem de
// virar NULL e nao string vazia, senao a coluna fica com "preenchido com nada".
const optText = (raw: unknown): string | null => {
  const v = typeof raw === 'string' ? raw.trim() : '';
  return v === '' ? null : v;
};

// utm_source -> ad_platform. So roda quando a LP NAO mandou `ad_platform`
// explicito; valor explicito sempre ganha.
//
// O caso real: LP com UTM configurada e sem integracao de lead form manda
// `utm_source=facebook` e nada mais. Sem esta derivacao, `ad_platform` fica
// NULL nesses leads e o insight nao consegue nem separar Meta de Google.
//
// meta/facebook/instagram -> 'meta' porque sao UMA plataforma de anuncio, com
// UM gerenciador e UMA linha de gasto em meta_campaigns: separa-los faria o
// relatorio dividir a mesma campanha em tres. Fora dessas, o proprio valor —
// inventar mapeamento para plataforma que ainda nao existe aqui seria chute.
//
// SEMPRE EM MINUSCULAS, inclusive no caso "proprio valor": `ad_platform` e
// chave de agrupamento, e 'Google' vs 'google' viraria duas plataformas no
// GROUP BY. Normalizar na escrita, nao em toda leitura futura.
function derivePlatform(utmSource: string | null): string | null {
  if (!utmSource) return null;
  const s = utmSource.toLowerCase();
  if (s === 'meta' || s === 'facebook' || s === 'instagram') return 'meta';
  if (s === 'google') return 'google';
  return s;
}

// O CODIGO DE RASTREIO E O UNICO DADO QUE RESOLVE O TENANT, E ELE VEM DO CORPO
// DE UM POST PUBLICO — entao ele nao pode chegar cru num operador de PADRAO.
//
// `.ilike` continua sendo o operador certo: a unicidade e sobre `lower(code)`
// (20260826140000:34-35) porque o codigo e copiado e colado em HTML de
// formulario, onde a caixa muda sem aviso. Trocar por `.eq` fecharia o curinga
// e quebraria essa decisao junto. O que se conserta e o VALOR, nao o operador:
// ILIKE sem metacaractere nenhum E igualdade case-insensitive.
//
// QUATRO CARACTERES, e o quarto so aparece por MEDICAO contra o projeto real:
//   \   escape do proprio LIKE — primeiro da lista, senao reescaparia os que
//       esta funcao insere
//   %   qualquer sequencia
//   _   qualquer caractere
//   *   ALIAS DE `%` NO POSTGREST (nao no Postgres): a camada REST troca `*`
//       por `%` ANTES de o SQL existir. Medido em 27/08 contra o projeto de
//       construcao: `code=ilike.*` devolveu as duas linhas da tabela, igual a
//       `code=ilike.%`. Escapar so os tres primeiros deixaria `code:"*"`
//       abrindo a tabela inteira — o buraco continuaria aberto com cara de
//       consertado.
//
// EFEITO COLATERAL DITO POR ESCRITO: como o `*` e traduzido pela camada REST,
// `\*` chega ao Postgres como `\%` — ou seja, um codigo que CONTENHA um `*`
// literal deixa de ser alcancavel por esta consulta. Conferido antes de subir
// (27/08): as 2 linhas de `lead_capture_codes` nao tem `%`, `_`, `*` nem `\`.
// Se um dia um codigo com `*` for cadastrado, ele nao resolve tenant nenhum e a
// LP recebe o 404 generico — o formato de `code` e texto livre de proposito
// (20260826140000:14-16), entao isto e restricao nova e precisa ser decidida
// junto com o formato final, nao descoberta no suporte.
function escapeLikeValue(raw: string): string {
  return raw.replace(/[\\%_*]/g, (ch) => `\\${ch}`);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

  // Um corpo so para as tres recusas de codigo — ver o cabecalho.
  const notFound = () => json({ error: 'not_found' }, 404);

  if (req.method !== 'POST') {
    return json({ error: 'method_not_allowed' }, 405);
  }

  try {
    const body = await req.json().catch(() => null);

    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    if (!code) {
      console.warn('[LeadCapture] corpo sem code');
      return notFound();
    }

    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name) {
      return json({ error: 'name_required' }, 400);
    }

    const phone = normalizarTelefoneBR(body?.phone);
    if (!phone) {
      console.warn('[LeadCapture] telefone invalido para code=%s', code);
      return json({ error: 'phone_invalid', detail: 'telefone deve ter DDD (10 ou 11 digitos) ou vir em E.164 com 55' }, 400);
    }

    const emailRaw = optText(body?.email);
    const email = emailRaw ? emailRaw.toLowerCase() : null;
    const city = optText(body?.city);
    const state = optText(body?.state);

    // ---- B10c: atribuicao e qualificacao — TUDO OPCIONAL --------------------
    // NENHUM destes campos recusa lead, e isso e regra de produto: LP sem UTM
    // configurada e o caso comum. Um `return 400` aqui trocaria "lead sem saber
    // a campanha" por "lead nenhum", que e estritamente pior. Nao ha validacao
    // de formato tambem — sao identificadores de terceiro, cada plataforma com
    // o seu, e recusar por formato seria adivinhar o do proximo.
    const utmSource = optText(body?.utm_source);
    const utmCampaign = optText(body?.utm_campaign);
    // utm_medium / utm_term / utm_content sao ACEITOS pelo contrato e HOJE NAO
    // TEM ONDE SER GRAVADOS — nao existe coluna para eles em deals, e a
    // migration deste passo nao criou (o pedido listou so as colunas ad_*).
    // Lidos aqui de proposito, para aparecerem no log: nao ha silencio, ha
    // registro de que o dado chegou e foi descartado. Se virarem coluna, e uma
    // migration e tres linhas no UPDATE la embaixo.
    const utmMedium = optText(body?.utm_medium);
    const utmTerm = optText(body?.utm_term);
    const utmContent = optText(body?.utm_content);

    const externalLeadId = optText(body?.external_lead_id);

    // Valor explicito ganha da derivacao — quem manda `ad_platform` sabe mais
    // sobre a origem do que o utm_source de um link que passou por encurtador.
    const adPlatform = optText(body?.ad_platform) ?? derivePlatform(utmSource);
    const adCampaignId = optText(body?.ad_campaign_id);
    // `utm_campaign` como FALLBACK SO DO NOME, nunca do id: e o unico nome de
    // campanha que uma LP com UTM tem para dar, e sem isto o lead de LP com UTM
    // fica com atribuicao vazia de ponta a ponta. Cair em `ad_campaign_id`
    // seria pior que NULL — envenenaria o JOIN com meta_campaigns.campaign_id
    // com um valor que nunca vai casar.
    const adCampaignName = optText(body?.ad_campaign_name) ?? utmCampaign;
    const adSetId = optText(body?.ad_set_id);
    const adId = optText(body?.ad_id);
    const adFormId = optText(body?.ad_form_id);

    // Qualificacao: da PESSOA, entao vai em contacts. Texto livre, sem CHECK no
    // banco (ver 20260826160000:2). O que a LP mandar, entra como veio.
    const qualification: Record<string, string | null> = {
      employee_count_range: optText(body?.employee_count_range),
      monthly_revenue_range: optText(body?.monthly_revenue_range),
      marketing_investment_range: optText(body?.marketing_investment_range),
      business_type: optText(body?.business_type),
    };

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    // ---- resolucao do tenant: a unica coisa que autoriza este POST -----------
    // `.ilike` COM O VALOR ESCAPADO faz a comparacao case-insensitive que o
    // indice `lead_capture_codes_code_uniq` (lower(code)) sustenta — sem o
    // escape ele fazia comparacao de PADRAO, e o padrao vinha do corpo do POST
    // (ver `escapeLikeValue`). `is_active` entra na consulta, nao num `if`
    // depois: codigo desativado e indistinguivel de codigo inexistente,
    // inclusive no tempo de resposta.
    //
    // O QUE ESTE ESCAPE NAO FECHA, e nao deve dar impressao de fechar: continua
    // possivel distinguir codigo VALIDO (200) de invalido (404) — e inerente,
    // porque o endpoint tem de criar o lead. O que ele tira e a BUSCA: sem
    // curinga nao da mais para varrer o espaco de codigos com `a%`, `b%`, so
    // para adivinhar um por vez, e cada acerto cria um lead visivel no funil.
    // A taxa de tentativa e limitada logo abaixo (SEG-1b), antes desta consulta.
    // W05: empresa arquivada (`tenants.deleted_at`) entra no mesmo filtro (join
    // interno): o codigo dela cai no MESMO 404 generico de codigo inexistente.
    //
    // SEG-1b: ate 10 tentativas por IP e 3 por telefone em 10 min, contadas ANTES
    // de ler o codigo (e isso que freia quem tenta adivinhar). So hashes vao ao
    // banco. Sem sal, sem hash e sem limite; erro da RPC tambem nao bloqueia: um
    // lead perdido por falha do contador e pior que um lead a mais.
    const sal = Deno.env.get('TRACKING_IP_SALT') ?? null;
    const agora = new Date();
    const [ipHash, telefoneHash] = await Promise.all([
      hashDoIp(ipDaRequisicao(req.headers), sal, agora),
      hashDoIp(phone, sal, agora),
    ]);
    if (ipHash || telefoneHash) {
      const { data: limite, error: limiteError } = await supabase.rpc('registrar_tentativa_lead_capture', {
        p_ip_hash: ipHash,
        p_telefone_hash: telefoneHash,
      });
      if (limiteError) {
        // Texto fixo para o monitoramento achar; sem IP e sem telefone.
        console.error(`[LeadCapture] lead_capture_limite_indisponivel motivo=rpc codigo=${limiteError.code ?? 'sem_codigo'}`);
      } else if (limite !== 'ok') {
        console.warn(`[LeadCapture] tentativa recusada motivo=${limite}`);
        return json({ error: 'too_many_requests' }, 429);
      }
    } else {
      console.error('[LeadCapture] lead_capture_limite_indisponivel motivo=sem_sal');
    }

    const { data: codeRow, error: codeError } = await supabase
      .from('lead_capture_codes')
      .select('id, tenant_id, lp_name, tenants!inner(deleted_at)')
      .ilike('code', escapeLikeValue(code))
      .eq('is_active', true)
      .is('tenants.deleted_at', null)
      .maybeSingle();


    if (codeError) {
      console.error('[LeadCapture] erro lendo lead_capture_codes:', JSON.stringify(codeError));
      return json({ error: 'internal_error' }, 500);
    }
    if (!codeRow) {
      console.warn(`[LeadCapture] codigo recusado: "${code}" (inexistente ou inativo)`);
      return notFound();
    }

    const tenantId: string = codeRow.tenant_id;

    console.log(
      `[LeadCapture] code="${code}" lp="${codeRow.lp_name ?? '-'}" tenant=${tenantId} ` +
      `platform=${adPlatform ?? '-'} campaign=${adCampaignId ?? adCampaignName ?? '-'} ext=${externalLeadId ?? '-'}` +
      // utm_medium/term/content nao tem coluna: aparecem SO aqui. Ver :180-186.
      (utmMedium || utmTerm || utmContent
        ? ` | utm sem coluna (descartados): medium=${utmMedium ?? '-'} term=${utmTerm ?? '-'} content=${utmContent ?? '-'}`
        : '')
    );

    // ---- ESCRITA: delegada ao ESCRITOR UNICO --------------------------------
    // Contato, card e atribuicao sairam daqui em 29/08 para
    // `_shared/gravar-lead.ts`, porque a meta-leadgen-webhook (B10b peca 2)
    // grava exatamente a mesma coisa a partir de outra origem — e dois
    // escritores da mesma tabela divergem no primeiro conserto que so um lado
    // recebe. O que fica NESTA function e o que e dela: a autorizacao pelo
    // codigo de rastreio, a normalizacao do corpo do POST, e a traducao do
    // resultado para o contrato HTTP da LP. E por isso que o modulo devolve
    // objeto e nao `Response`: a LP responde 500 num erro interno, e o webhook
    // da Meta vai responder 200 com linha no log, porque 5xx faz a Meta
    // reentregar.
    const { gravarLead } = await import("../_shared/gravar-lead.ts");

    const attribution: Record<string, string> = {};
    if (adPlatform) attribution.ad_platform = adPlatform;
    if (adCampaignId) attribution.ad_campaign_id = adCampaignId;
    if (adCampaignName) attribution.ad_campaign_name = adCampaignName;
    if (adSetId) attribution.ad_set_id = adSetId;
    if (adId) attribution.ad_id = adId;
    if (adFormId) attribution.ad_form_id = adFormId;
    if (externalLeadId) attribution.external_lead_id = externalLeadId;

    const gravado = await gravarLead(supabase, {
      tenantId,
      phone,
      name,
      email,
      city,
      state,
      source: 'landing_page',
      // D21: o codigo da LP que trouxe o contato (first-touch, so na criacao).
      leadCaptureCodeId: codeRow.id,
      qualification,
      attribution,
      externalLeadId,
      origem: 'LeadCapture',
      // A NINA ABORDA. Decisao do dono do produto em 29/08: quem preenche o
      // formulario as vezes nao clica no botao de WhatsApp da pagina de
      // obrigado, e o lead esfria com o card parado — e a LP ja prometeu
      // contato por WhatsApp. O atraso de ~30s e o mecanismo estao no cabecalho
      // de `_shared/gravar-lead.ts`, junto da falha conhecida.
      //
      // `lp_name` vai como nome da origem porque e o que a LP tem: a frase sai
      // "Vim pelo formulário da <lp_name>". Null aqui produz a frase sem nome,
      // nunca um nome inventado.
      abordagem: { origemNome: codeRow.lp_name ?? null },
    });

    // Os dois motivos de falha viram o MESMO 500 que a LP ja recebia. `sem_dono`
    // continua sendo configuracao do cliente e nao erro de quem preencheu — o
    // log nominal do modulo e que diz qual foi. Nenhum vocabulario novo no
    // contrato da LP.
    if (!gravado.ok) {
      return json({ error: 'internal_error' }, 500);
    }

    // `?? undefined` de proposito: sem card, a chave `deal_id` some do JSON,
    // exatamente como antes. `deal_id: null` seria mudanca de contrato.
    return json({ status: gravado.status, deal_id: gravado.dealId ?? undefined });
  } catch (err) {
    console.error('[LeadCapture] erro inesperado:', err instanceof Error ? err.message : String(err));
    return json({ error: 'internal_error' }, 500);
  }
});
