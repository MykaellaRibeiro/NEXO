import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { nextBusinessSlot } from "../_shared/next-business-slot.ts";
import { TEMPO_LIMITE } from "../_shared/tempo-limite.ts";
import {
  ANTHROPIC_API_URL_PADRAO,
  EMPRESAS_COM_RASCUNHO,
  MAX_RASCUNHOS_POR_HORA,
  PRAZO_DOS_RASCUNHOS_MS,
  gerarRascunhoHumano,
} from "../_shared/followup-humano.ts";

/**
 * A VARREDURA DO FOLLOW-UP. (Passo 2 de 5.)
 *
 * Roda de 15 em 15 min (E97-C1, 27/11; antes de hora em hora), acha as conversas cujo follow-up venceu, decide se AGORA
 * da para falar, e enfileira o turno. Ela NAO escreve texto e NAO chama o modelo:
 * quem faz isso e o `nina-orchestrator`, que continua sendo o dono unico da
 * montagem de prompt. Aqui so se decide QUEM e QUANDO.
 *
 * ---------------------------------------------------------------------------
 * POR QUE FUNCTION PROPRIA, E NAO UMA PORTA NOVA NO ORQUESTRADOR
 * ---------------------------------------------------------------------------
 * O orquestrador tem uma porta so, de `service_role`. Enfiar nela um segundo
 * envelope (segredo de cron) mudaria o contrato de quem ja a chama — foi
 * exatamente o que se recusou a fazer na `meta-ads-sync` quando a alternativa era
 * `verify_jwt = false`. Aqui a porta nova nasce sozinha, e o orquestrador
 * continua sendo chamado do jeito que sempre foi: POST com a service_role, igual
 * ao `message-grouper:310-317`.
 *
 * ---------------------------------------------------------------------------
 * O SEGREDO DA PORTA
 * ---------------------------------------------------------------------------
 * `x-cron-secret` conferido contra `FOLLOWUP_CRON_SECRET`, seguindo o precedente
 * da `meta-ads-sync:526-565`. O agendador NAO carrega service_role: quem pegar
 * este segredo consegue disparar uma varredura de follow-up, nao ler o banco.
 *
 * O gateway do Supabase exige um `Authorization` antes de a function rodar, entao
 * o agendador manda a chave PUBLICAVEL ali (e publica, ja vai no bundle do front,
 * e nao autoriza nada nesta porta) mais o `x-cron-secret`. Sem isso, 401 do
 * gateway e o codigo aqui nunca executa.
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

/**
 * Comparacao de tempo constante. Copia deliberada de `meta-ads-sync:170-178`:
 * unificar as duas em `_shared` obrigaria a redeployar a `meta-ads-sync`, que
 * esta funcionando e nao tem nada a ganhar hoje. Registrado como pendencia —
 * quando aquela function for tocada por outro motivo, as duas viram uma.
 */
function segredoConfere(recebido: string, esperado: string): boolean {
  const enc = new TextEncoder();
  const a = enc.encode(recebido);
  const b = enc.encode(esperado);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/**
 * Quantas conversas por varredura.
 *
 * Nao e performance: e o teto do estrago de um bug. Se a condicao de disparo
 * estiver errada, este e o numero de leads que recebem mensagem indevida antes de
 * alguem ver. E97-C2: 7 por varredura de 15 em 15 min = 28 por hora, o mesmo teto
 * de antes (25 por varredura de hora em hora).
 * A fila nao se perde: quem nao entrou nesta volta entra na proxima, porque
 * `followup_next_at` continua vencido.
 */
const LOTE = 7;

// Vencimento com mais de 7 dias de atraso EXPIRA: o relogio da conversa e
// zerado e nada sai. Sem a trava, ligar o follow-up (ou a IA, ou devolver uma
// conversa do handoff) mandaria mensagem para lead parado ha semanas.
const VENCIMENTO_MAXIMO_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * §8 142 (e) · API OFICIAL: SO DENTRO DA JANELA DE 24h.
 *
 * Na Cloud API (Meta), mais de 24h desde a ultima mensagem do lead a Meta recusa
 * texto livre (erro 131047) e so aceita modelo de mensagem, que ainda nao existe
 * aqui. Entao, em empresa `cloud_api`, o follow-up so sai se a ultima mensagem DO
 * WHATSAPP do lead tiver menos de 24h. "Do WhatsApp" = `whatsapp_message_id`
 * preenchido: a mensagem que o formulario grava como `user` (gravar-lead.ts:572)
 * nao veio do WhatsApp e nao abre janela.
 *
 * "Empresa cloud_api" = API oficial de fato (`ehCloudApi`, abaixo): provider
 * cloud_api E credencial da Meta. Sem credencial a regra nao se aplica (13/11).
 */
const HORA_MS = 60 * 60 * 1000;
const JANELA_CLOUD_API_MS = 24 * HORA_MS;

/**
 * API OFICIAL: O FOLLOW-UP VENCE NA ULTIMA MENSAGEM DO LEAD PELO WHATSAPP + 22h
 * (tech lead, 13/11 e 14/11). A varredura roda de 15 em 15 min (`7,22,37,52 * * * *`),
 * entao o vencimento em lead + 22h e enfileirado entre 22h e 22h15 (era ate 23h); a folga ate a
 * janela fechar (24h) e a folga do orquestrador e da fila de envio. Com o
 * vencimento em 23h ele saia entre 23h e 24h, e a Meta recusava (AUDITORIA-B
 * 14/11, 5.1). Intervalo maior: o vencimento e antecipado para o limite
 * (passo 0b). Intervalo menor: fica. Expediente: respeitado so se o proximo
 * horario cair ate o limite; senao adia para o limite e, chegado ele, sai fora
 * do expediente mesmo (passo 3). 2o e 3o follow-up so com resposta do lead
 * depois do anterior: a resposta zera `followup_count` (trigger
 * `followup_relogio`), entao contador >= 1 aqui = lead calado (passo 2c).
 */
const LIMITE_CLOUD_API_MS = 22 * HORA_MS;

/** Mesmo default da trigger `followup_relogio` (20260926120000:105) quando a empresa nao tem intervalo. */
const INTERVALO_PADRAO_HORAS = 26;

/**
 * "E API OFICIAL" — a regra unica (tech lead, 13/11), a mesma de
 * `nina_settings_public.whatsapp_api_oficial` (20261113200000): provider cloud_api E
 * phone_number_id E token. O provider sozinho nao serve: o default da coluna e
 * cloud_api para quem nunca configurou (empresa de QR ainda sem conexao). Le so os
 * booleanos gerados `tem_*` (mesma expressao da view), nunca o token.
 */
const COLUNAS_DA_API_OFICIAL = 'whatsapp_provider, tem_whatsapp_phone_number_id, tem_whatsapp_access_token';
function ehCloudApi(s: any): boolean {
  return s?.whatsapp_provider === 'cloud_api'
    && s?.tem_whatsapp_phone_number_id === true
    && s?.tem_whatsapp_access_token === true;
}

/** Hora (ms) da ultima mensagem do lead pelo WhatsApp; `em: null` = nenhuma; `null` = erro de leitura (ja logado). */
async function ultimaDoLeadPeloWhatsapp(supabase: any, conversationId: string, tenantId: string): Promise<{ em: number | null } | null> {
  const { data, error } = await supabase
    .from('messages')
    .select('created_at')
    .eq('conversation_id', conversationId)
    .eq('tenant_id', tenantId)
    .eq('from_type', 'user')
    .not('whatsapp_message_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error(`[FollowupSweeper] falha ao ler a ultima mensagem do lead de ${conversationId}: codigo=${error.code ?? '?'}`);
    return null;
  }
  return { em: data?.created_at ? new Date(data.created_at).getTime() : null };
}

/**
 * O LEAD CHEGOU A RESPONDER ALGUMA VEZ?
 *
 * NAO e "existe mensagem `user` nesta conversa" — essa pergunta responde SIM para
 * todo mundo, e responderia errado nos dois fluxos:
 *
 *   - no fluxo de entrada, e o lead que ABRE a conversa pelo WhatsApp, entao ele
 *     sempre tem ao menos uma mensagem `user`;
 *   - no fluxo de abordagem, o conteudo do formulario tambem e gravado como
 *     `from_type: 'user'` (gravar-lead.ts:573), porque foi o lead que o
 *     preencheu — e porque a API exige que o historico comece em `user`.
 *
 * A pergunta certa e: houve fala do lead DEPOIS da primeira fala da Nina. E isso
 * que separa "nunca me respondeu" de "conversou e sumiu", que e a diferenca entre
 * os dois motivos de perda.
 *
 * Sem nenhuma mensagem da Nina, a resposta e "nunca respondeu" — nao houve o que
 * responder. Na pratica isso quase nao ocorre, porque o relogio do follow-up so
 * anda quando uma mensagem da Nina e gravada.
 */
async function leadJaRespondeu(supabase: any, conversationId: string, tenantId: string): Promise<boolean> {
  const { data: primeiraNina } = await supabase
    .from('messages')
    .select('created_at')
    .eq('conversation_id', conversationId)
    .eq('tenant_id', tenantId)
    .eq('from_type', 'nina')
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (!primeiraNina) return false;

  const { data: respostaDoLead } = await supabase
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('tenant_id', tenantId)
    .eq('from_type', 'user')
    .gt('created_at', primeiraNina.created_at)
    .limit(1)
    .maybeSingle();

  return !!respostaDoLead;
}

/**
 * FECHA O CARD EM PERDIDO depois do ultimo follow-up sem resposta.
 *
 * >>> ORDEM: O MOVIMENTO DO CARD VEM PRIMEIRO, E ELE E O PROPRIO CLAIM. <<<
 *
 * Era o contrario, e o contrario tinha um buraco: zerava-se `followup_next_at`
 * ANTES de mover o card, entao qualquer recusa na escrita do deal (a FK do motivo,
 * uma policy, o card ja movido) deixava a conversa SEM RELOGIO e o card SEM
 * FECHAR — as duas coisas erradas ao mesmo tempo, e em silencio, porque a funcao
 * devolvia 'corrida_perdida' como se fosse desfecho normal.
 *
 * O UPDATE do deal ja e single-winner por conta propria: a trava `p_stage_id_lido`
 * da RPC (§8 46) so casa enquanto o card estiver onde foi lido, e duas varreduras simultaneas
 * disputam essa linha — a segunda reavalia o WHERE depois do commit da primeira e
 * casa zero linhas. Ele nao precisava de um claim antes dele; precisava vir antes
 * do resto.
 *
 * E se o zeramento do relogio falhar DEPOIS do card fechado, cura sozinho: a
 * varredura seguinte le o deal ja em Perdido, cai no ramo de estagio nao gerido
 * (secao 4 do loop) e zera o vencimento ali. Nenhuma transacao a mais.
 *
 * §8 46 · UMA RPC FECHA: `fechar_deal_perdido_sistema` (SECURITY DEFINER, so
 * service_role; 20261110071500) acha a etapa Perdido pelo `kind` — nunca pelo
 * titulo —, o motivo pela `system_key` e faz o UPDATE com a trava da etapa lida,
 * no mesmo nucleo do `close_deal` da tela. Aqui fica so a ESCOLHA da chave.
 * Retornos: 'fechado', 'corrida_perdida', 'sem_etapa' (= 'sem_estagio_perdido' do
 * resumo) e 'sem_motivo' (= 'sem_motivo_cadastrado'). Sem etapa ou sem motivo: nao
 * move nada e loga alto.
 *
 * O MOTIVO AGORA E REFERENCIA, NAO STRING. Antes gravavam-se as literais
 * 'Sem resposta' / 'Sem interesse' em `lost_reason`. Com a lista fechada por
 * tenant, o motivo e procurado por `system_key` — a chave estavel, que NAO muda
 * quando o cliente renomeia o rotulo na tela de Configuracoes. Gravar a literal
 * aqui passaria a ser recusado pela FK no primeiro rename.
 */
async function fecharComoPerdido(
  supabase: any,
  conversa: any,
  deal: { id: string; stage_id: string },
  cfg: any,
  jaRespondeu: boolean,
): Promise<'fechado' | 'sem_estagio_perdido' | 'sem_motivo_cadastrado' | 'corrida_perdida'> {
  // A CHAVE, e nao o rotulo: o cliente pode ter renomeado "Sem resposta" para
  // "Nao retornou" na tela de Configuracoes, e o fechamento tem que continuar
  // funcionando. `system_key` e o que nao muda.
  //
  // `jaRespondeu` chega por parametro e NAO e recalculado aqui: e a mesma
  // avaliacao que o chamador ja fez para carimbar o turno de follow-up. A regra
  // mora num lugar so (`leadJaRespondeu`) e roda uma vez por conversa por
  // varredura — as duas pontas leem o mesmo resultado, nao duas contas do mesmo
  // numero livres para divergir.
  const systemKey = jaRespondeu ? 'sem_interesse' : 'sem_resposta';

  // >>> ESTA RPC E O CLAIM. <<< `p_stage_id_lido` repete a elegibilidade no WHERE:
  // entre a leitura la em cima e esta escrita cabe outro escritor — o vendedor
  // arrastando o card, ou uma segunda varredura. Quem perde a corrida recebe
  // 'corrida_perdida', e isso e sucesso, nao erro. O motivo e procurado DENTRO da
  // RPC pela chave; `lost_reason` (texto) continua derivado pelo trigger.
  const { data: desfecho, error: erroFechar } = await supabase.rpc('fechar_deal_perdido_sistema', {
    p_tenant_id: conversa.tenant_id,
    p_deal_id: deal.id,
    p_stage_id_lido: deal.stage_id,
    p_system_key: systemKey,
  });

  if (erroFechar) {
    // So o codigo (H07). 42501 = empresa arquivada entre a leitura e o fechamento:
    // conta como corrida perdida no resumo, e o codigo no log distingue.
    console.error(`[FollowupSweeper] falha ao fechar o deal ${deal.id}: codigo=${erroFechar.code ?? '?'}`);
    return 'corrida_perdida';
  }

  if (desfecho === 'sem_etapa') {
    console.error(
      `[FollowupSweeper] tenant ${conversa.tenant_id} nao tem etapa Perdido (kind 'lost') — ` +
      `conversa ${conversa.id} esgotou ${conversa.followup_count} follow-ups e o card NAO foi fechado. ` +
      `Cadastro faltando, nao erro de codigo.`
    );
    return 'sem_estagio_perdido';
  }

  if (desfecho === 'sem_motivo') {
    // Os dois de fabrica sao semeados para todo tenant e protegidos contra DELETE
    // por trigger, entao chegar aqui significa banco em estado que a migration
    // nao previu — nao um cliente que apagou.
    console.error(
      `[FollowupSweeper] tenant ${conversa.tenant_id} nao tem o motivo de perda de fabrica '${systemKey}' — ` +
      `conversa ${conversa.id} esgotou ${conversa.followup_count} follow-ups e o card NAO foi fechado. ` +
      `A semeadura (seed_tenant_defaults) ou o backfill de 20260916210000 nao alcancou este tenant.`
    );
    return 'sem_motivo_cadastrado';
  }

  if (desfecho !== 'fechado') {
    console.log(
      `[FollowupSweeper] deal ${deal.id} saiu do estagio entre a leitura e o fechamento ` +
      `(outro escritor chegou antes) — nao fechado (${desfecho}). Nao e erro.`
    );
    return 'corrida_perdida';
  }

  // O CARD JA ESTA FECHADO. Só agora o relogio sai do caminho — e se esta escrita
  // falhar, a varredura seguinte a faz pelo ramo de estagio nao gerido.
  const { error: erroRelogio } = await supabase
    .from('conversations')
    .update({ followup_next_at: null })
    .eq('id', conversa.id)
    .eq('tenant_id', conversa.tenant_id);

  if (erroRelogio) {
    console.error(
      `[FollowupSweeper] deal ${deal.id} FECHADO, mas o relogio da conversa ${conversa.id} nao foi zerado: ` +
      `codigo=${erroRelogio.code ?? '?'} — a proxima varredura zera pelo ramo de estagio nao gerido.`
    );
  }

  console.log(
    `[FollowupSweeper] conversa ${conversa.id}: ${conversa.followup_count}/${cfg.followup_max_attempts} ` +
    `follow-ups sem resposta — deal ${deal.id} fechado em Perdido com motivo '${systemKey}'.`
  );
  return 'fechado';
}

// ============================================================================
// FOLLOW-UP COM A VENDEDORA (regra da Pessoa A, 24/11) — MODO OBSERVACAO
// ============================================================================
// Ate 2 follow-ups quando a conversa esta com a equipe (status 'human'), a
// vendedora falou por ultimo e o cliente nao respondeu: o 1o vence na ultima
// mensagem dela + 1 h, o 2o na MESMA mensagem + 5 h (relogio corrido; Pessoa A
// 27/11); fora do expediente sai na abertura do proximo horario comercial (a
// varredura de 15 em 15 min pega na primeira rodada dentro dele).
// Nunca em negocio Ganho/Perdido (deal mais recente do contato, como no resto
// deste arquivo); so em empresa com follow-up E IA ligados (as `ativas` do
// passo 0a); API oficial so dentro da janela de 24h (§8 142 e, mesma regra).
//
// O RELOGIO e do banco (20261127150000): `followup_relogio` abre a espera na
// mensagem da vendedora (`followup_humano_desde`), zera na do cliente e na da
// Nina com a conversa em 'nina', e `mark_conversation_handoff` zera na volta
// para a IA. Aqui so se decide QUEM e QUANDO.
//
// MODO OBSERVACAO: este passo NAO faz claim, NAO enfileira, NAO envia e NAO
// muda a conversa: conta no resumo (`humano_*`) e loga conversa e tenant de quem
// sairia. e97 parte 2 (24/11): nas empresas de EMPRESAS_COM_RASCUNHO
// (_shared/followup-humano.ts; hoje so o QA) grava o RASCUNHO do texto em
// `followup_humano_rascunhos` (modelo + a conferencia do v85), um por conversa,
// espera e tentativa, no maximo MAX_RASCUNHOS_POR_HORA rascunhos por hora (E97-C2) e por
// rodada e nenhuma nova depois de PRAZO_DOS_RASCUNHOS_MS. Nada vai para a
// send_queue nem para a nina_processing_queue. Colunas e contadores separados do
// follow-up da IA: este caminho nunca fecha card nem conta recuperacao.
// Prazo de cada tentativa, contado de `followup_humano_desde` (a ultima mensagem da vendedora):
// indice 0 = 1o follow-up, indice 1 = 2o. O tamanho da lista e o maximo.
const PRAZOS_HUMANO_MS = [1 * HORA_MS, 5 * HORA_MS] as const;
const MAX_FOLLOWUP_HUMANO = PRAZOS_HUMANO_MS.length;
// Revisao do PR #4 (24/11): a leitura e em paginas de LOTE por `id` (cursor DENTRO da rodada),
// ate esgotar ou MAX_PAGINAS_HUMANO. Antes lia so as LOTE esperas mais antigas: as puladas sem
// escrita (negocio fechado, sem negocio, fora da janela de 24h, elegivel em observacao) voltavam
// ao topo toda hora e as outras nunca eram vistas. A propria leitura ja tira o que nao muda na
// rodada: empresa fora do expediente agora e espera vencida ha mais de 7 dias (o conjunto fica
// limitado a 7 dias de esperas das empresas abertas).
const MAX_PAGINAS_HUMANO = 20;

/** Quando vence a espera: 1o = desde + 1 h; 2o = desde + 5 h. `null` = nada a vencer (maximo 2). */
// deno-lint-ignore no-explicit-any
function vencimentoHumano(c: any): number | null {
  const contador = Number(c?.followup_humano_count ?? 0);
  if (!Number.isInteger(contador) || contador < 0 || contador >= MAX_FOLLOWUP_HUMANO) return null;
  const t = c?.followup_humano_desde ? new Date(c.followup_humano_desde).getTime() : NaN;
  return Number.isFinite(t) ? t + PRAZOS_HUMANO_MS[contador] : null;
}

// deno-lint-ignore no-explicit-any
async function observarFollowupHumano(supabase: any, agora: Date, ativas: any[], resumo: Record<string, number>): Promise<void> {
  const tenants: string[] = ativas.map((r: any) => r.tenant_id).filter(Boolean);
  if (tenants.length === 0) return;

  // service_role: a lista de empresas vem do passo 0a (do banco) e cada leitura
  // abaixo leva o `tenant_id` (da lista ou da propria linha lida).
  // 1. Configuracao e horario de TODAS as empresas do 0a, antes de ler conversa: empresa fora do
  //    expediente agora nem entra na leitura (o 1o sai na abertura, na primeira rodada dentro dele).
  const [{ data: cfgs, error: erroCfg }, { data: horas, error: erroHoras }] = await Promise.all([
    supabase.from('nina_settings').select(`tenant_id, timezone, ${COLUNAS_DA_API_OFICIAL}`).in('tenant_id', tenants),
    supabase.from('nina_business_hours').select('tenant_id, weekday, opens_at, closes_at').eq('is_closed', false).in('tenant_id', tenants),
  ]);
  if (erroCfg || erroHoras) {
    console.error(`[FollowupSweeper] follow-up com a vendedora: falha ao ler configuracao: codigo=${(erroCfg ?? erroHoras)?.code ?? '?'}`);
    resumo.humano_erros++;
    return;
  }
  const cfgPorTenant = new Map<string, any>((cfgs || []).map((r: any) => [r.tenant_id, r]));
  const diasPorTenant = new Map<string, Array<{ weekday: number; opens: string; closes: string }>>();
  for (const h of horas || []) {
    const lista = diasPorTenant.get(h.tenant_id) || [];
    lista.push({ weekday: h.weekday, opens: h.opens_at, closes: h.closes_at });
    diasPorTenant.set(h.tenant_id, lista);
  }
  const abertas: string[] = [];
  for (const t of tenants) {
    let slot = null;
    try {
      slot = nextBusinessSlot(agora, { timezone: cfgPorTenant.get(t)?.timezone || 'America/Sao_Paulo', days: diasPorTenant.get(t) || [] });
    } catch {
      console.error(`[FollowupSweeper] follow-up com a vendedora: expediente invalido no tenant ${t}: codigo=expediente_invalido`);
      resumo.humano_erros++;
      continue;
    }
    if (slot) { resumo.humano_empresas_fora_do_expediente++; continue; }
    abertas.push(t);
  }
  if (abertas.length === 0) return;

  // 2. As esperas vencidas (e de no maximo 7 dias) das empresas abertas, em paginas por `id`.
  // Os dois prazos contam de `followup_humano_desde`: um corte e um piso por tentativa.
  const corte = (i: number) => new Date(agora.getTime() - PRAZOS_HUMANO_MS[i]).toISOString();
  const piso = (i: number) => new Date(agora.getTime() - PRAZOS_HUMANO_MS[i] - VENCIMENTO_MAXIMO_MS).toISOString();
  const vencidas: any[] = [];
  let cursor: string | null = null;
  for (let pagina = 0; pagina < MAX_PAGINAS_HUMANO; pagina++) {
    let consulta = supabase
      .from('conversations')
      .select('id, tenant_id, contact_id, followup_humano_desde, followup_humano_count, followup_humano_last_sent_at, tenants!inner(deleted_at)')
      .is('tenants.deleted_at', null)
      .in('tenant_id', abertas)
      .eq('status', 'human')
      .or(`and(followup_humano_count.eq.0,followup_humano_desde.lte.${corte(0)},followup_humano_desde.gte.${piso(0)}),` +
        `and(followup_humano_count.eq.1,followup_humano_desde.lte.${corte(1)},followup_humano_desde.gte.${piso(1)})`);
    if (cursor) consulta = consulta.gt('id', cursor);
    const { data, error } = await consulta.order('id', { ascending: true }).limit(LOTE);
    if (error) {
      console.error(`[FollowupSweeper] follow-up com a vendedora: falha ao ler conversas: codigo=${error.code ?? '?'}`);
      resumo.humano_erros++;
      return;
    }
    const linhas = data || [];
    vencidas.push(...linhas.filter((c: any) => {
      const v = vencimentoHumano(c);
      return v !== null && v <= agora.getTime();
    }));
    if (linhas.length < LOTE) break;
    cursor = linhas[linhas.length - 1].id;
    if (pagina === MAX_PAGINAS_HUMANO - 1) {
      // nunca aconteceu; se acontecer, o resto fica para a proxima rodada (aparece no resumo)
      resumo.humano_leitura_no_limite = 1;
      console.error(`[FollowupSweeper] follow-up com a vendedora: ${MAX_PAGINAS_HUMANO} paginas lidas, resto na proxima rodada: codigo=leitura_no_limite`);
    }
  }
  resumo.humano_candidatas = vencidas.length;
  if (vencidas.length === 0) return;

  const inicio = Date.now();
  let chamadasAoModelo = 0;
  // E97-C2: teto de rascunhos por HORA. Conta os gravados na ultima hora nas empresas da lista
  // (com tenant_id); so le se alguma candidata e de la. Erro na contagem = nenhum rascunho.
  let rascunhosRestantes = 0;
  if (vencidas.some((c: any) => EMPRESAS_COM_RASCUNHO.has(c.tenant_id))) {
    const { data: recentes, error: erroRecentes } = await supabase
      .from('followup_humano_rascunhos')
      .select('id')
      .in('tenant_id', [...EMPRESAS_COM_RASCUNHO])
      .gte('created_at', new Date(agora.getTime() - HORA_MS).toISOString())
      .limit(MAX_RASCUNHOS_POR_HORA);
    if (erroRecentes) {
      console.error(`[FollowupSweeper] rascunho com a vendedora: falha ao contar a ultima hora: codigo=${erroRecentes.code ?? '?'}`);
      resumo.humano_rascunhos_erros++;
    } else {
      rascunhosRestantes = Math.max(0, MAX_RASCUNHOS_POR_HORA - (recentes || []).length);
    }
  }
  for (const c of vencidas) {
    const vencimento = vencimentoHumano(c)!;
    // Mesma trava de 7 dias do follow-up da IA (a leitura ja tem o piso; aqui e a guarda).
    if (agora.getTime() - vencimento > VENCIMENTO_MAXIMO_MS) { resumo.humano_expiradas++; continue; }

    const cfg = cfgPorTenant.get(c.tenant_id);

    const { data: deal, error: erroDeal } = await supabase
      .from('deals')
      .select('id, won_at, lost_at')
      .eq('contact_id', c.contact_id)
      .eq('tenant_id', c.tenant_id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (erroDeal) {
      console.error(`[FollowupSweeper] follow-up com a vendedora: falha ao ler deal de ${c.contact_id}: codigo=${erroDeal.code ?? '?'}`);
      resumo.humano_erros++;
      continue;
    }
    if (!deal) { resumo.humano_puladas_sem_deal++; continue; }
    if (deal.won_at || deal.lost_at) { resumo.humano_puladas_ganho_perdido++; continue; }

    if (ehCloudApi(cfg)) {
      const ultima = await ultimaDoLeadPeloWhatsapp(supabase, c.id, c.tenant_id);
      if (!ultima) { resumo.humano_erros++; continue; }
      if (ultima.em === null || agora.getTime() - ultima.em >= JANELA_CLOUD_API_MS) { resumo.humano_puladas_fora_da_janela_24h++; continue; }
    }

    resumo.humano_elegiveis++;
    const tentativa = Number(c.followup_humano_count ?? 0) + 1;
    console.log(
      `[FollowupSweeper] follow-up com a vendedora ${tentativa}/${MAX_FOLLOWUP_HUMANO} ` +
      `elegivel (observacao, nada enviado): conversa ${c.id} tenant ${c.tenant_id}`,
    );

    // e97 parte 2: o rascunho, so nas empresas liberadas. service_role: o tenant
    // vai em toda leitura e na gravacao (gerarRascunhoHumano).
    if (!EMPRESAS_COM_RASCUNHO.has(c.tenant_id)) continue;
    if (chamadasAoModelo >= rascunhosRestantes || Date.now() - inicio > PRAZO_DOS_RASCUNHOS_MS) {
      resumo.humano_rascunhos_adiados++;
      continue;
    }
    const chave = Deno.env.get('ANTHROPIC_API_KEY');
    if (!chave) {
      console.error(`[FollowupSweeper] rascunho com a vendedora: codigo=sem_chave conversa ${c.id} tenant ${c.tenant_id}`);
      resumo.humano_rascunhos_erros++;
      continue;
    }
    const r = await gerarRascunhoHumano({
      supabase, anthropicApiKey: chave, anthropicApiUrl: Deno.env.get('ANTHROPIC_API_URL') ?? ANTHROPIC_API_URL_PADRAO,
      tenantId: c.tenant_id, conversationId: c.id, tentativa,
      desde: c.followup_humano_desde, agora,
    });
    if (r.chamouModelo) chamadasAoModelo++;
    if (r.resultado === 'gravado') {
      resumo.humano_rascunhos_gravados++;
      console.log(`[FollowupSweeper] rascunho com a vendedora gravado (nada enviado): ${r.desfecho} conversa ${c.id} tenant ${c.tenant_id}`);
    } else if (r.resultado === 'ja_existia') {
      resumo.humano_rascunhos_ja_existiam++;
    } else if (r.resultado === 'sem_fala_do_cliente') {
      resumo.humano_rascunhos_sem_fala_do_cliente++;
    } else {
      resumo.humano_rascunhos_erros++;
      console.error(`[FollowupSweeper] rascunho com a vendedora: codigo=${r.codigo} conversa ${c.id} tenant ${c.tenant_id}`);
    }
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  // ---- A PORTA -------------------------------------------------------------
  const cronHeader = req.headers.get('x-cron-secret');
  if (cronHeader === null) {
    return json({ error: 'Unauthorized' }, 401);
  }

  const esperado = Deno.env.get('FOLLOWUP_CRON_SECRET')?.trim();
  if (!esperado) {
    // Segredo nao configurado NAO vira porta aberta. E dizer isso e melhor que um
    // 401, que mandaria procurar o segredo errado do outro lado.
    console.error('[FollowupSweeper] chamada sem FOLLOWUP_CRON_SECRET configurado');
    return json({ error: 'cron_secret_nao_configurado' }, 503);
  }
  if (!segredoConfere(cronHeader.trim(), esperado)) {
    console.warn('[FollowupSweeper] segredo invalido');
    return json({ error: 'Unauthorized' }, 401);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  // DAQUI PARA BAIXO RODA COM service_role, QUE BYPASSA RLS. Toda leitura e toda
  // escrita levam `tenant_id` explicito, e o `tenant_id` vem SEMPRE da linha lida
  // do banco — nunca do corpo da requisicao, que esta porta nem le.
  const agora = new Date();
  const agoraIso = agora.toISOString();

  const resumo = {
    candidatas: 0,
    adiadas_fora_do_expediente: 0,
    puladas_toggle_desligado: 0,
    puladas_ia_pausada: 0,
    vencimento_expirado: 0,
    puladas_estagio_nao_gerido: 0,
    puladas_sem_deal: 0,
    fechadas_perdido: 0,
    sem_estagio_perdido: 0,
    sem_motivo_cadastrado: 0,
    enfileiradas: 0,
    corridas_perdidas: 0,
    puladas_fora_da_janela_24h: 0,
    antecipadas_limite_22h: 0,
    adiadas_ate_o_limite_22h: 0,
    fora_do_expediente_no_limite_22h: 0,
    aguardando_resposta_janela: 0,
    perdidas_pela_janela_24h: 0,
    // Follow-up com a vendedora (observacao): so numeros.
    humano_candidatas: 0,
    humano_elegiveis: 0,
    humano_empresas_fora_do_expediente: 0,
    humano_leitura_no_limite: 0,
    humano_puladas_ganho_perdido: 0,
    humano_puladas_sem_deal: 0,
    humano_puladas_fora_da_janela_24h: 0,
    humano_expiradas: 0,
    humano_erros: 0,
    humano_rascunhos_gravados: 0,
    humano_rascunhos_ja_existiam: 0,
    humano_rascunhos_sem_fala_do_cliente: 0,
    humano_rascunhos_adiados: 0,
    humano_rascunhos_erros: 0,
  };

  try {
    // ---- 0a. EMPRESAS COM FOLLOW-UP E IA LIGADOS ------------------------------
    // So elas entram no lote (passo 1). Sem este filtro o passo 1 lia os 25
    // vencimentos mais antigos de TODAS as empresas; as de follow-up desligado
    // sao puladas sem escrita (o vencimento fica, de proposito), entao 25 delas
    // travavam a varredura nas mesmas linhas toda hora (AUDITORIA-B 14/11, 5.3).
    // O passo 2 rele a configuracao e mantem os pulos, para quem mudou entre as
    // duas leituras.
    const { data: ativas, error: erroAtivas } = await supabase
      .from('nina_settings')
      .select(`tenant_id, followup_delay_hours, ${COLUNAS_DA_API_OFICIAL}`)
      .eq('followup_enabled', true)
      .eq('is_active', true)
      .eq('auto_response_enabled', true);
    if (erroAtivas) {
      console.error(`[FollowupSweeper] falha ao ler as empresas com follow-up ligado: codigo=${erroAtivas.code ?? '?'}`);
      return json({ error: 'erro_ao_ler_settings' }, 500);
    }
    const tenantsAtivos: string[] = (ativas || []).map((r: any) => r.tenant_id).filter(Boolean);
    if (tenantsAtivos.length === 0) {
      return json({ ok: true, ...resumo });
    }

    // ---- 0b. API OFICIAL: ANTECIPA O VENCIMENTO PARA O LIMITE DE 22h ----------
    // O vencimento e gravado pela trigger como ultima fala da Nina + intervalo, e
    // a leitura do passo 1 so ve o que ja venceu. Em empresa cloud_api com
    // intervalo maior que 22h, o vencimento futuro de quem tem a ultima fala do
    // lead ha 22h ou mais e trazido para (ultima fala do lead + 22h) — ja vencido,
    // entra no passo 1 desta mesma varredura. So o contador 0 (o 2o/3o nao sai
    // sem resposta, passo 2c).
    //
    // Quem e olhado: vencimento futuro ate (agora + intervalo - 22h), isto e,
    // fala da Nina ha 22h ou mais; a Nina responde ao lead, entao e a mesma
    // fronteira. Se a Nina respondeu bem depois do lead (fila atrasada), a
    // conversa so entra aqui com a janela de 24h ja fechada: o follow-up esta
    // perdido. Tira o vencimento (se ainda for o lido) e conta em
    // `perdidas_pela_janela_24h` — so o numero, nenhum dado do lead (5.2).
    // Erro de leitura aqui nao derruba a varredura: loga o codigo e segue.
    for (const s of (ativas || []).filter((r: any) => ehCloudApi(r))) {
      const intervaloHoras = Number(s.followup_delay_hours ?? INTERVALO_PADRAO_HORAS);
      if (!(intervaloHoras * HORA_MS > LIMITE_CLOUD_API_MS)) continue; // o vencimento ja cai antes do limite
      const ate = new Date(agora.getTime() + intervaloHoras * HORA_MS - LIMITE_CLOUD_API_MS).toISOString();
      const { data: futuras, error: erroFuturas } = await supabase
        .from('conversations')
        .select('id, followup_next_at, tenants!inner(deleted_at)')
        .is('tenants.deleted_at', null)
        .eq('tenant_id', s.tenant_id)
        .eq('status', 'nina')
        // e72: nunca teve handoff, ou voltou para a IA depois do ultimo (coluna gerada).
        .eq('followup_liberado', true)
        .eq('followup_count', 0)
        .gt('followup_next_at', agoraIso)
        .lte('followup_next_at', ate)
        .order('followup_next_at', { ascending: true })
        .limit(LOTE);
      if (erroFuturas) {
        console.error(`[FollowupSweeper] falha ao ler vencimentos futuros do tenant ${s.tenant_id}: codigo=${erroFuturas.code ?? '?'}`);
        continue;
      }
      for (const f of futuras || []) {
        const ultima = await ultimaDoLeadPeloWhatsapp(supabase, f.id, s.tenant_id);
        if (!ultima || ultima.em === null) continue; // erro (logado) ou sem fala do lead: o passo 5b decide no vencimento
        const limite = ultima.em + LIMITE_CLOUD_API_MS;
        if (limite > agora.getTime()) continue; // ainda nao chegou ao limite
        if (agora.getTime() - ultima.em >= JANELA_CLOUD_API_MS) {
          const { data: perdeu, error: erroPerdeu } = await supabase
            .from('conversations')
            .update({ followup_next_at: null })
            .eq('id', f.id)
            .eq('tenant_id', s.tenant_id)
            .eq('followup_next_at', f.followup_next_at)
            .select('id');
          if (erroPerdeu) console.error(`[FollowupSweeper] falha ao tirar o vencimento de ${f.id}: codigo=${erroPerdeu.code ?? '?'}`);
          else if (perdeu && perdeu.length > 0) resumo.perdidas_pela_janela_24h++;
          continue;
        }
        const { data: antecipou, error: erroAntecipar } = await supabase
          .from('conversations')
          .update({ followup_next_at: new Date(limite).toISOString() })
          .eq('id', f.id)
          .eq('tenant_id', s.tenant_id)
          .eq('followup_next_at', f.followup_next_at)
          .select('id');
        if (erroAntecipar) console.error(`[FollowupSweeper] falha ao antecipar ${f.id}: codigo=${erroAntecipar.code ?? '?'}`);
        else if (antecipou && antecipou.length > 0) resumo.antecipadas_limite_22h++;
      }
    }

    // ---- 0c. FOLLOW-UP COM A VENDEDORA (observacao) ----------------------------
    // Antes do passo 1, que sai cedo quando nao ha vencimento da IA. Erro aqui nao
    // derruba o follow-up da IA: loga o codigo e segue.
    try {
      await observarFollowupHumano(supabase, agora, ativas || [], resumo);
    } catch {
      console.error('[FollowupSweeper] follow-up com a vendedora: excecao: codigo=excecao_humano');
      resumo.humano_erros++;
    }

    // ---- 1. CANDIDATAS ------------------------------------------------------
    // As tres condicoes de disparo que moram na conversa. A quarta (estagio do
    // deal gerido pela IA) e conferida adiante, porque mora no deal e muda sem
    // passar por aqui.
    // W05: empresa arquivada (`tenants.deleted_at`) fica fora JA NA LEITURA (join
    // interno), para nao ocupar o lote de quem esta ativa. Idem empresa com
    // follow-up ou IA desligados (passo 0a).
    const { data: vencidas, error: erroVencidas } = await supabase
      .from('conversations')
      .select('id, tenant_id, contact_id, followup_count, followup_next_at, tenants!inner(deleted_at)')
      .is('tenants.deleted_at', null)
      .in('tenant_id', tenantsAtivos)
      .eq('status', 'nina')
      // e72: `followup_liberado` (gerada: handoff_at is null or ia_retomada_em > handoff_at)
      // em vez de `handoff_at IS NULL` — conversa devolvida para a IA volta ao follow-up.
      .eq('followup_liberado', true)
      .not('followup_next_at', 'is', null)
      .lte('followup_next_at', agoraIso)
      .order('followup_next_at', { ascending: true })
      .limit(LOTE);

    if (erroVencidas) {
      console.error(`[FollowupSweeper] falha ao ler conversas vencidas: codigo=${erroVencidas.code ?? '?'}`);
      return json({ error: 'erro_ao_ler_conversas' }, 500);
    }

    const candidatas = vencidas || [];
    resumo.candidatas = candidatas.length;

    if (candidatas.length === 0) {
      return json({ ok: true, ...resumo });
    }

    // ---- 2. CONFIGURACAO DOS TENANTS ENVOLVIDOS -----------------------------
    // Uma ida so para todos os tenants do lote, em vez de uma por conversa.
    const tenantIds = [...new Set(candidatas.map((c: any) => c.tenant_id).filter(Boolean))];
    const { data: settingsRows, error: erroSettings } = await supabase
      .from('nina_settings')
      .select(`tenant_id, followup_enabled, followup_max_attempts, followup_delay_hours, timezone, is_active, auto_response_enabled, ${COLUNAS_DA_API_OFICIAL}`)
      .in('tenant_id', tenantIds);

    if (erroSettings) {
      console.error(`[FollowupSweeper] falha ao ler nina_settings: codigo=${erroSettings.code ?? '?'}`);
      return json({ error: 'erro_ao_ler_settings' }, 500);
    }

    const porTenant = new Map<string, any>((settingsRows || []).map((s: any) => [s.tenant_id, s]));

    // ---- 2b. O EXPEDIENTE, UMA LINHA POR DIA --------------------------------
    // `business_hours_start/end/days` sairam do select acima: as tres viraram
    // CACHE derivado de `nina_business_hours` (20260917120000) e achatam o sabado
    // no horario da semana. Ler o cache aqui faria a varredura mandar follow-up
    // num sabado as 15h para quem fecha as 13h.
    //
    // Uma ida so para o lote inteiro, no mesmo espirito do select de settings, e
    // so os dias ABERTOS — dia ausente e dia fechado.
    const { data: horarioRows, error: erroHorario } = await supabase
      .from('nina_business_hours')
      .select('tenant_id, weekday, opens_at, closes_at')
      .eq('is_closed', false)
      .in('tenant_id', tenantIds);

    if (erroHorario) {
      console.error(`[FollowupSweeper] falha ao ler nina_business_hours: codigo=${erroHorario.code ?? '?'}`);
      return json({ error: 'erro_ao_ler_horario' }, 500);
    }

    const diasPorTenant = new Map<string, Array<{ weekday: number; opens: string; closes: string }>>();
    for (const h of horarioRows || []) {
      const lista = diasPorTenant.get(h.tenant_id) || [];
      lista.push({ weekday: h.weekday, opens: h.opens_at, closes: h.closes_at });
      diasPorTenant.set(h.tenant_id, lista);
    }

    let enfileirouAlgo = false;

    for (const conversa of candidatas) {
      const cfg = porTenant.get(conversa.tenant_id);

      // TOGGLE DESLIGADO (ou tenant sem configuracao) — nao apaga o vencimento.
      // O relogio segue correndo e, no dia em que alguem ligar, a conversa entra
      // na varredura seguinte sem precisar de mensagem nova.
      if (!cfg || cfg.followup_enabled !== true) {
        resumo.puladas_toggle_desligado++;
        continue;
      }

      // IA PAUSADA (`is_active` ou `auto_response_enabled` desligado): nada de
      // expediente, claim nem fechamento. Sem isto o claim subia o contador e
      // enfileirava um follow-up que o orquestrador descarta (nina-orchestrator
      // :321 e :510) — e no limite o card fechava em Perdido sem nenhum follow-up
      // ter saido. O vencimento fica, como no toggle: quando a IA voltar, a
      // conversa entra na varredura seguinte.
      if (cfg.is_active !== true || cfg.auto_response_enabled !== true) {
        resumo.puladas_ia_pausada++;
        continue;
      }

      // TRAVA DE 7 DIAS — antes do expediente, que empurraria o vencimento para
      // a frente e "renovaria" um lead antigo. Zera so se o vencimento ainda for
      // o lido (outro escritor que mexeu antes vence). Nada enviado nem fechado.
      if (agora.getTime() - new Date(conversa.followup_next_at).getTime() > VENCIMENTO_MAXIMO_MS) {
        const { data: expirou, error: erroExpirar } = await supabase
          .from('conversations')
          .update({ followup_next_at: null })
          .eq('id', conversa.id)
          .eq('tenant_id', conversa.tenant_id)
          .eq('followup_next_at', conversa.followup_next_at)
          .select('id');
        if (erroExpirar) {
          console.error(`[FollowupSweeper] falha ao expirar o vencimento de ${conversa.id}: codigo=${erroExpirar.code ?? '?'}`);
        } else if (expirou && expirou.length > 0) {
          resumo.vencimento_expirado++;
        }
        continue;
      }

      // ---- 2c. API OFICIAL: 2o/3o FOLLOW-UP SO COM RESPOSTA DO LEAD ---------
      // Contador >= 1 = o anterior saiu e o lead nao respondeu (a resposta zera o
      // contador). Nada sai e o vencimento sai do caminho (se ainda for o lido);
      // a proxima fala do lead recomeca do 1o. Com `followup_max_attempts` >= 2 o
      // contador para em 1 e o card NAO fecha em Perdido por silencio: fica
      // aberto para o vendedor (decisao do tech lead, 14/11, AUDITORIA-B 5.4).
      const cloudApi = ehCloudApi(cfg);
      const contador = conversa.followup_count ?? 0;
      if (cloudApi && contador >= 1 && contador < cfg.followup_max_attempts) {
        const { error: erroAguardar } = await supabase
          .from('conversations')
          .update({ followup_next_at: null })
          .eq('id', conversa.id)
          .eq('tenant_id', conversa.tenant_id)
          .eq('followup_next_at', conversa.followup_next_at);
        if (erroAguardar) console.error(`[FollowupSweeper] falha ao tirar o vencimento de ${conversa.id}: codigo=${erroAguardar.code ?? '?'}`);
        resumo.aguardando_resposta_janela++;
        continue;
      }

      // A ULTIMA FALA DO LEAD PELO WHATSAPP (so cloud_api): da o limite de 22h do
      // passo 3 e a janela de 24h do passo 5b. Uma leitura so para os dois.
      let limiteMs: number | null = null;
      let dentroDaJanela = true;
      if (cloudApi) {
        const ultima = await ultimaDoLeadPeloWhatsapp(supabase, conversa.id, conversa.tenant_id);
        if (!ultima) continue; // erro ja logado; o vencimento fica para a proxima
        dentroDaJanela = ultima.em !== null && agora.getTime() - ultima.em < JANELA_CLOUD_API_MS;
        if (dentroDaJanela) limiteMs = ultima.em! + LIMITE_CLOUD_API_MS;
      }

      // ---- 3. EXPEDIENTE ----------------------------------------------------
      // `nextBusinessSlot` devolve `null` quando estamos DENTRO do expediente —
      // e so entao se fala com o lead. Fora dele, a resposta e o proximo horario
      // util, e o vencimento e reescrito para la: nao se manda follow-up as 3h
      // da manha, e nao se perde a conversa.
      let slot = null;
      try {
        slot = nextBusinessSlot(agora, {
          timezone: cfg.timezone || 'America/Sao_Paulo',
          days: diasPorTenant.get(conversa.tenant_id) || [],
        });
      } catch {
        // Fuso invalido, horario fora de formato, ou NENHUM dia aberto — este
        // ultimo passou a lancar em vez de cair num seg-sex 09-18 escrito no
        // codigo. Nao adianta insistir a cada rodada com a mesma configuracao
        // quebrada. Pula e loga com o tenant, que e o dado que permite consertar.
        // O vencimento fica: no dia em que o cadastro for corrigido, a conversa
        // entra na varredura seguinte sem precisar de mensagem nova.
        // So o codigo fixo: a mensagem da excecao nao vai para o log (5.7).
        console.error(`[FollowupSweeper] configuracao de expediente invalida no tenant ${conversa.tenant_id}: codigo=expediente_invalido`);
        continue;
      }

      // cloud_api: o expediente so vale se o proximo horario cair ate o limite de
      // 22h. Se cair depois, adia para o limite; chegado o limite, sai agora, fora
      // do expediente mesmo (pedido do tech lead, 13/11).
      let adiarPara: Date | null = slot ? slot.at : null;
      let contadorDoAdiamento: 'adiadas_fora_do_expediente' | 'adiadas_ate_o_limite_22h' = 'adiadas_fora_do_expediente';
      if (slot && limiteMs !== null && slot.at.getTime() > limiteMs) {
        adiarPara = agora.getTime() < limiteMs ? new Date(limiteMs) : null;
        if (adiarPara) contadorDoAdiamento = 'adiadas_ate_o_limite_22h';
        else resumo.fora_do_expediente_no_limite_22h++;
      }

      if (adiarPara) {
        const { error: erroAdiar } = await supabase
          .from('conversations')
          .update({ followup_next_at: adiarPara.toISOString() })
          .eq('id', conversa.id)
          .eq('tenant_id', conversa.tenant_id);

        if (erroAdiar) {
          console.error(`[FollowupSweeper] falha ao adiar ${conversa.id}: codigo=${erroAdiar.code ?? '?'}`);
          continue;
        }
        resumo[contadorDoAdiamento]++;
        continue;
      }

      // ---- 4. O DEAL PRECISA ESTAR EM ESTAGIO GERIDO PELA IA ----------------
      // Mesmo criterio do resto do sistema para "o deal desta conversa": o MAIS
      // RECENTE do contato, sem filtro de estagio.
      const { data: deal, error: erroDeal } = await supabase
        .from('deals')
        .select('id, stage_id')
        .eq('contact_id', conversa.contact_id)
        .eq('tenant_id', conversa.tenant_id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (erroDeal) {
        console.error(`[FollowupSweeper] falha ao ler deal de ${conversa.contact_id}: codigo=${erroDeal.code ?? '?'}`);
        continue;
      }

      if (!deal) {
        // Contato sem deal: nao ha funil para dizer que este lead ainda e da IA.
        // Nao se cobra quem o sistema nao sabe classificar.
        resumo.puladas_sem_deal++;
        continue;
      }

      const { data: estagio, error: erroEstagio } = await supabase
        .from('pipeline_stages')
        .select('id, title, is_ai_managed, is_system')
        .eq('id', deal.stage_id)
        .eq('tenant_id', conversa.tenant_id)
        .maybeSingle();

      if (erroEstagio) {
        console.error(`[FollowupSweeper] falha ao ler estagio de ${deal.id}: codigo=${erroEstagio.code ?? '?'}`);
        continue;
      }

      if (!estagio || estagio.is_ai_managed !== true) {
        // O card ja passou para a mao do vendedor (ou e terminal). A Nina nao
        // cobra lead que nao e mais dela. Vencimento fora do caminho.
        await supabase
          .from('conversations')
          .update({ followup_next_at: null })
          .eq('id', conversa.id)
          .eq('tenant_id', conversa.tenant_id);
        resumo.puladas_estagio_nao_gerido++;
        continue;
      }

      // ---- 5. LIMITE ATINGIDO: O CARD FECHA EM PERDIDO ----------------------
      //
      // DEPOIS do teste de estagio, e nao antes: fechar como perdido um deal que
      // o vendedor ja puxou para Proposta seria desfazer trabalho humano com base
      // num silencio que talvez nem seja mais silencio. So fecha o que ainda
      // estava com a IA.
      //
      // O contador guarda quantos JA sairam. Chegar aqui com ele no maximo
      // significa que o ultimo follow-up saiu, o prazo venceu de novo e o lead
      // continuou calado.
      // A REGRA AVALIADA UMA VEZ, PARA AS DUAS PONTAS.
      //
      // "O lead chegou a responder?" decide duas coisas distintas e que nao podem
      // discordar: o motivo com que o card fecha no fim da cadencia
      // ('sem_interesse' vs 'sem_resposta') e o TIPO de mensagem que a Nina
      // escreve neste turno — retomar o que ele disse, ou abrir com uma dor que o
      // produto resolve. Calcular nos dois lugares seria a mesma regra em duas
      // caixas, e a primeira divergencia apareceria como Nina "retomando" uma
      // conversa que nunca existiu.
      //
      // Custa duas consultas por follow-up, num evento que acontece no maximo
      // LOTE vezes por rodada e uma vez por lead por rodada.
      const jaRespondeu = await leadJaRespondeu(supabase, conversa.id, conversa.tenant_id);

      if (conversa.followup_count >= cfg.followup_max_attempts) {
        const fechou = await fecharComoPerdido(supabase, conversa, deal, cfg, jaRespondeu);
        if (fechou === 'fechado') resumo.fechadas_perdido++;
        else if (fechou === 'sem_estagio_perdido') resumo.sem_estagio_perdido++;
        else if (fechou === 'sem_motivo_cadastrado') resumo.sem_motivo_cadastrado++;
        else resumo.corridas_perdidas++;
        continue;
      }

      // ---- 5b. API OFICIAL: SO DENTRO DA JANELA DE 24h (§8 142 e) -----------
      // Antes do claim: fora da janela nada e enfileirado e o contador nao sobe.
      // O vencimento SAI do caminho (com a condicao de ainda ser o lido): a janela
      // so reabre com mensagem nova do lead, que ja recomeca o relogio pela
      // trigger — e um vencimento parado aqui ocuparia o lote (LOTE) de hora em
      // hora. O fechamento em Perdido (acima) nao manda mensagem e segue igual.
      if (cloudApi) {
        if (!dentroDaJanela) {
          const { error: erroJanela } = await supabase
            .from('conversations')
            .update({ followup_next_at: null })
            .eq('id', conversa.id)
            .eq('tenant_id', conversa.tenant_id)
            .eq('followup_next_at', conversa.followup_next_at);
          if (erroJanela) console.error(`[FollowupSweeper] falha ao tirar o vencimento de ${conversa.id}: codigo=${erroJanela.code ?? '?'}`);
          resumo.puladas_fora_da_janela_24h++;
          continue;
        }
      }

      // ---- 6. O CLAIM ------------------------------------------------------
      // ATOMICO PELO `lte`, e nao pelo valor que escrevo. Duas varreduras
      // simultaneas leem `followup_count = 0` e as duas tentam gravar 1 — mas o
      // UPDATE so casa linha enquanto `followup_next_at` ainda estiver vencido, e
      // o vencedor o zera na mesma statement. A segunda casa ZERO linhas e
      // desiste. E o mesmo remedio do claim do `message-grouper`, que ja esta
      // provado em producao: quem decide nao e quem leu primeiro, e quem escreveu
      // primeiro.
      const novoCount = (conversa.followup_count ?? 0) + 1;
      const { data: ganhou, error: erroClaim } = await supabase
        .from('conversations')
        .update({
          followup_count: novoCount,
          followup_next_at: null,
          followup_last_sent_at: agoraIso,
        })
        .eq('id', conversa.id)
        .eq('tenant_id', conversa.tenant_id)
        .not('followup_next_at', 'is', null)
        .lte('followup_next_at', agoraIso)
        .select('id');

      if (erroClaim) {
        console.error(`[FollowupSweeper] falha no claim de ${conversa.id}: codigo=${erroClaim.code ?? '?'}`);
        continue;
      }

      if (!ganhou || ganhou.length === 0) {
        // Outra varredura pegou primeiro, ou o lead respondeu entre a leitura e
        // esta escrita (a trigger zera `followup_next_at`). Nao e erro: e o
        // desfecho certo dos dois casos.
        resumo.corridas_perdidas++;
        continue;
      }

      // ---- 7. O TURNO VAI PARA A FILA --------------------------------------
      // `message_id` NULO: follow-up e turno SEM mensagem nova do lead. O
      // marcador esta em `context_data`, e e por ele que o orquestrador vai saber
      // que este turno e uma retomada (passo 3).
      const { error: erroFila } = await supabase
        .from('nina_processing_queue')
        .insert({
          conversation_id: conversa.id,
          contact_id: conversa.contact_id,
          tenant_id: conversa.tenant_id,
          message_id: null,
          status: 'pending',
          scheduled_for: agoraIso,
          context_data: {
            kind: 'followup',
            attempt: novoCount,
            max_attempts: cfg.followup_max_attempts,
            delay_hours: cfg.followup_delay_hours,
            due_at: conversa.followup_next_at,
            // O ORQUESTRADOR NAO RECALCULA ISTO. E o unico jeito de ele saber se
            // ha o que retomar: sem o carimbo, so lhe restaria deduzir da janela
            // de 20 mensagens que ele carrega, que erra exatamente na conversa
            // longa — onde o follow-up mais importa.
            lead_ja_respondeu: jaRespondeu,
          },
        });

      if (erroFila) {
        // O claim ja aconteceu. Devolver o vencimento e o certo: sem isso a
        // tentativa teria sido contada sem nada ter sido dito ao lead. SO se a
        // linha ainda estiver como o claim a deixou (contador novo, sem
        // vencimento): se o lead respondeu no meio, a trigger `followup_relogio`
        // ja zerou o contador, e devolver o vencimento antigo mandaria um
        // follow-up indevido. Nesse caso nada volta e nada sai.
        console.error(`[FollowupSweeper] falha ao enfileirar ${conversa.id} — desfazendo o claim: codigo=${erroFila.code ?? '?'}`);
        const { error: erroDesfazer } = await supabase
          .from('conversations')
          .update({
            followup_count: conversa.followup_count ?? 0,
            followup_next_at: conversa.followup_next_at,
            followup_last_sent_at: null,
          })
          .eq('id', conversa.id)
          .eq('tenant_id', conversa.tenant_id)
          .eq('followup_count', novoCount)
          .is('followup_next_at', null);
        if (erroDesfazer) console.error(`[FollowupSweeper] falha ao desfazer o claim de ${conversa.id}: codigo=${erroDesfazer.code ?? '?'}`);
        continue;
      }

      resumo.enfileiradas++;
      enfileirouAlgo = true;
      console.log(
        `[FollowupSweeper] conversa ${conversa.id} (tenant ${conversa.tenant_id}): ` +
        `follow-up ${novoCount}/${cfg.followup_max_attempts} enfileirado.`
      );
    }

    // ---- 8. ACORDA O ORQUESTRADOR ------------------------------------------
    // UMA chamada para o lote inteiro, e nao uma por conversa: ele varre a fila
    // sozinho (`claim_nina_processing_batch`). Mesmo formato do
    // `message-grouper:310-317` — nao ha envelope novo.
    if (enfileirouAlgo) {
      await fetch(`${supabaseUrl}/functions/v1/nina-orchestrator`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${supabaseServiceKey}`,
        },
        body: JSON.stringify({ triggered_by: 'followup-sweeper' }),
        signal: AbortSignal.timeout(TEMPO_LIMITE.edgeMs), // 17/11, _shared/tempo-limite.ts
      }).catch(() => console.error('[FollowupSweeper] falha ao acordar o orquestrador: codigo=fetch_falhou'));
    }

    console.log('[FollowupSweeper] varredura concluida:', JSON.stringify(resumo));
    return json({ ok: true, ...resumo });

  } catch {
    // Codigo fixo no log e na resposta ao cron: nem a mensagem da excecao nem o
    // objeto (podem carregar dado de linha lida) saem daqui (5.7).
    console.error('[FollowupSweeper] excecao na varredura: codigo=excecao_na_varredura');
    return json({ error: 'excecao_na_varredura' }, 500);
  }
});
