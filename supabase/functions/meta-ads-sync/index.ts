import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { z } from "https://esm.sh/zod@3.24.1";
import { abrirRodada, fecharRodada, fechamentoDaSync } from "./rodada.ts";
import { normalizarConta } from "./conta.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// ============================================================================
// META ADS SYNC — UMA CONTA POR TENANT, E SO ELA.
// ============================================================================
// O passo B1 mediu o formato real da Graph v21.0; o B4 passou a gravar; o B4c
// endureceu os cinco pontos abaixo. As decisoes que sobrevivem da medicao:
// ausencia de `daily_budget` e normal (orcamento no ad set); `paging.next`
// existe; `created_time` vem com offset -0700; `thumbnail_url` expira.
//
// O TOKEN E DE AGENCIA — na medicao ele enxergou 25+ contas de TERCEIROS. Nao
// existe chamada a /me/adaccounts: a function so toca a conta que o tenant
// aponta (`nina_settings.meta_ad_account_id`), e essa conta e GRAVADA em toda
// linha e faz parte da chave do upsert. Sem isso, trocar a conta do tenant
// misturaria dois conjuntos na mesma chave, sem erro e sem sinal.
//
// APONTAR NAO E TER DIREITO (B17, achado de 27/08): 251 linhas gravadas de uma
// conta que nao era do cliente, porque a function obedecia ao que
// `nina_settings` dizia sem perguntar de quem a conta era. Com o token de
// plataforma, `tenant_ad_accounts` e consultada ANTES do primeiro fetch (:297) e
// a sync morre em 403 se a conta nao estiver vinculada. As linhas antigas nao
// sao tocadas — esta guarda impede novas, limpeza e decisao separada.
//
// AUTENTICACAO: TRES PORTAS, e daqui para baixo tudo roda com service_role, que
// BYPASSA RLS. As tabelas meta_campaigns/meta_ads nao tem policy de escrita para
// usuario nenhum: quem escreve e ESTE codigo, e a tranca e o porteiro la
// embaixo. `tenant_id` gravado vem SEMPRE do request validado, nunca de qualquer
// campo vindo da Meta.
//
//   1. service_role (`requireServiceRole`) — `tenant_id` do corpo. `sync-meta.sh`.
//   2. JWT de usuario — `tenant_id` do corpo, provado por `has_tenant_role`
//      (owner|admin). A tela: botao de sync e o claim da conta.
//   3. `x-cron-secret` (`SYNC_CRON_SECRET`) — autoriza SO DISPARAR, nao escolhe
//      tenant: roda a fila dos elegiveis em sequencia, dentro de um orcamento de
//      tempo (ver ORCAMENTO_CRON_MS). O segredo e proprio desta porta justamente
//      para que o agendador NAO carregue service_role: quem pegar o segredo
//      consegue sincronizar anuncios, nao ler o banco.
//
// O QUE ESTA SYNC NAO FAZ, de proposito: nao deleta campanha nem anuncio. Anuncio
// que sumiu da Meta continua na tabela com o synced_at antigo — remocao e decisao
// futura. A UNICA exclusao e a de linha de janela que nao voltou (e80, abaixo), e
// nao vale para `maximum`: o total de todo o periodo mantem o gasto da campanha
// que sumiu da Meta.
//
// TRES TABELAS, e a terceira tem regra de leitura propria: alem de
// `meta_campaigns` e `meta_ads`, esta function escreve
// `meta_campaign_window_insights` — seis totais por campanha, um por janela
// (20260831160000 + 20260923080000). Campanha sem veiculacao na janela nao vem
// da Meta; desde a e80 a linha antiga dela e APAGADA quando a janela volta sem
// erro e grava — em today, 7d, 14d, 30d e 90d, e NUNCA em `maximum`. Janela que
// falhou nao apaga nada, entao a linha antiga dela ainda persiste com o carimbo
// velho; o mesmo vale para o `maximum` de campanha que sumiu — o filtro de "linha
// corrente" (`synced_at` maximo da janela, COMMENT da tabela) segue valendo para
// quem le.
//
// ----------------------------------------------------------------------------
// DIVIDA CONHECIDA: `last_30d` EXISTE EM DOIS LUGARES
// ----------------------------------------------------------------------------
// As colunas `spend/impressions/clicks/leads` de `meta_campaigns` vem do bloco
// de insights ANINHADO em `campQs`, e a linha `date_preset = 'last_30d'` de
// `meta_campaign_window_insights` vem da chamada dedicada. Sao DOIS FETCHES da
// mesma verdade, em instantes diferentes da mesma rodada: e o "dois escritores
// divergentes" declarado deste projeto, e eles PODEM discordar.
//
// Nao foi resolvido aqui porque retirar o bloco aninhado deixaria
// `meta_campaigns.spend` sem fonte, e e ele que a tela de Marketing le hoje
// (`api.ts`, `fetchMetaCampaigns`). A retirada e o passo seguinte, quando o
// front passar a ler a tabela de janelas.
//
// O QUE SE GANHA QUANDO ISSO FOR FEITO, e o motivo de valer a pena: sem o
// `insights.date_preset(){...}` aninhado, `campQs` deixa de ser a chamada
// FRAGIL — ela volta a ser uma listagem de campos simples, sem subconsulta por
// campanha — e o `PAGE_LIMIT_CAMPAIGNS` para de precisar ficar em 25. O 25 nao e
// um numero de gosto: e o preco da expansao pesada, explicado em :90-103.
// ============================================================================

// >>> UNICO lugar com a versao da Graph API. <<<
const GRAPH_VERSION = 'v21.0';
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;

// Host aceito ao seguir `paging.next`. A Meta devolve a URL da proxima pagina
// pronta, e segui-la as cegas e confiar num destino que veio de fora: uma
// resposta adulterada (ou um redirect futuro dela) faria esta function levar o
// token de agencia do cliente para outro host. Comparado por igualdade exata —
// `endsWith('.facebook.com')` aceitaria `graph.facebook.com.exemplo.net`.
const GRAPH_HOST = 'graph.facebook.com';

// Intervalo minimo entre duas TENTATIVAS de sync do mesmo tenant.
//
// 15 MINUTOS, E O NUMERO E DECLARADAMENTE UM PALPITE INFORMADO. O que foi
// medido de verdade e uma coisa so: duas syncs em sequencia imediata tomam 403
// `code 4` da Meta. Nao ha medicao da curva de decaimento do score de rate
// limit por conta — a Meta nao a publica de forma util e ninguem aqui a mediu.
//
// 15 e escolhido por caber entre duas coisas conhecidas: e MUITO maior que a
// janela de colisao que precisa cobrir (o disparo no claim, um duplo-clique, e
// um tick de cron caindo junto — segundos, nao minutos), e MUITO menor que a
// cadencia de cron que faz sentido para dado de anuncio (6h), entao nunca
// bloqueia uma rodada agendada legitima.
//
// `meta_sync_last_attempt_at` e justamente o que torna isso mensuravel: com o
// carimbo no banco da para cruzar tentativa com 403 e trocar o palpite por
// numero. Ate la, e um teto conservador, nao uma constante derivada.
const INTERVALO_MINIMO_MIN = 15;

// So a fila da porta de cron (B7.1): conta com rodada de ORIGEM CRON ha menos disto fica fora do dia — disparo extra
// nao chama a Meta. Conta desde a ultima rodada do CRON (`meta_sync_runs.triggered_by = 'cron'`, e80), e nao desde
// qualquer tentativa: sync manual feita de tarde nao pode fazer a empresa pular a rodada das 03:00.
const JANELA_CRON_H = 20;

// e80: janelas em que a linha de campanha que nao voltou e apagada. `maximum` fica de fora de proposito: e o total de
// todo o periodo, e o gasto de campanha que sumiu da Meta continua sendo gasto da empresa.
const JANELAS_QUE_APAGAM = ['today', 'last_7d', 'last_14d', 'last_30d', 'last_90d'];

// Porta 2 (B2.4): corpo obrigatorio e quem pode disparar. Ver o comentario da porta no handler.
const CorpoPortaJwt = z.object({ tenant_id: z.string().uuid() });
const PAPEIS_QUE_SINCRONIZAM = ['owner', 'admin'];

// ============================================================================
// ORCAMENTO DE TEMPO DA PORTA DE CRON — 40s, DERIVADO DE MEDICAO (era 90s)
// ============================================================================
// O TETO QUE MORDE NAO E O WALL CLOCK, E O `Request idle timeout: 150s`: se a
// function nao RESPONDER em 150s, o gateway devolve 504 e o corpo se perde
// (docs de limites de Edge Functions). Ele nao muda com o plano — o wall clock
// (150s no Free, 400s nos pagos) so entraria em jogo se a resposta ja tivesse
// saido. Como o retorno desta porta e POR TENANT, ele so sai no fim do laco.
//
// MEDIDO EM 10/09/2026, com `scripts/sync-meta.sh` contra as contas reais:
//   act_302982081570123 — 914 anuncios, 84 campanhas: 36,9s
//   act_327655694580404 — 0 anuncios (falha na pagina 1), 165 campanhas: 28,5s
// Os dois numeros incluem o RTT da maquina que mediu, entao do lado da function
// sao alguns segundos a menos. Os cinco elegiveis em sequencia dao ~160s — ACIMA
// dos 150s. E por isso que existe orcamento, e nao um laco que tenta os cinco.
//
// A ARITMETICA DO 40 (B7.2): o corte e conferido ANTES de iniciar tenant novo,
// entao o pior caso e "passou no corte em 39,9s e o tenant seguinte foi o pior".
// O pior tenant deixou de ser ~37s: o /ads ganhou prazo proprio de 60s
// (PRAZO_ADS_MS), e campanhas + janelas somam ~25s (a conta que falhou na pagina
// 1 levou 28,5s inteira). ~85s de pior tenant + 40s = ~125s, com ~25s de folga
// sob os 150s — a mesma folga que o 90 tinha com o pior tenant antigo. Com 90 o
// pior caso viraria ~175s: 504 e o retorno de todos os tenants perdido. O
// numero nao e gosto, e a folga.
//
// NENHUM TENANT FICA PELA METADE: o corte nao interrompe trabalho em curso, so
// deixa de comecar o proximo. Quem sobrou sai em `remaining`, e o agendador
// chama de novo ate `remaining: 0` — com ~35s por tenant sao 1 ou 2 por chamada,
// entao os cinco elegiveis pedem mais chamadas que antes.
//
// O CURSOR E A GUARDA DE INTERVALO, e nao uma coluna nova: a fila vem ordenada
// pelo `meta_sync_last_attempt_at` mais VELHO (nulos na frente), e a guarda
// recusa quem acabou de rodar. Duas chamadas seguidas convergem sem estado
// nenhum para guardar — e a ordenacao e o que garante progresso mesmo se o
// agendador chamar uma vez so.
const ORCAMENTO_CRON_MS = 40_000;

/**
 * Desfecho de UM tenant, para que as tres portas compartilhem o mesmo corpo de
 * sync sem que nenhuma delas mude o que as outras devolvem.
 *
 * `payload` e o corpo EXATO que as portas 1 e 2 ja devolviam antes desta
 * refatoracao — por isso ele viaja pronto, com `status`, em vez de virar um
 * codigo que cada porta traduz de novo. Traduzir duas vezes e como as duas
 * respostas passariam a divergir com o tempo.
 *
 *   recusa  — nao houve conversa com a Meta: config, permissao ou leitura de
 *             banco. Para o cron isto E falha do tenant: `ad_account_not_allowed`
 *             e conta apontada que o tenant nao tem direito de ler.
 *   guarda  — 429 da guarda de intervalo. NAO e falha: significa que o dado
 *             acabou de ser sincronizado por outro disparador.
 *   sync    — rodou. `ok` segue a regra que ja existia (:860-862), preservada e
 *             nao recriada: perna interrompida, janela caida ou upsert falhado.
 */
type ResultadoTenant =
  | { tipo: 'recusa'; payload: Record<string, unknown>; status: number }
  | { tipo: 'guarda'; payload: Record<string, unknown> }
  | { tipo: 'sync'; ok: boolean; parcial: boolean; payload: Record<string, unknown> };

/**
 * Comparacao de tempo constante para o segredo do cron.
 *
 * `!==` sai no primeiro byte diferente, e a diferenca entre "errou no 1o byte" e
 * "errou no 30o" e mensuravel pela rede com repeticao suficiente. A
 * `requireServiceRole` usa `!==` e continua assim de proposito: la o segredo e a
 * chave do projeto, que nao nasce naquela porta e vaza por muitos outros
 * caminhos se vazar. Aqui o segredo existe SO para esta porta e e o unico
 * obstaculo dela — e o que sobra da comparacao e so o TAMANHO, nao o conteudo.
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

// Tamanho de pagina, SEPARADO POR ENDPOINT. Era uma constante so, 25 para os
// dois, e foi ela que produziu o defeito medido em 28/08: `meta_ads` tinha
// exatamente 250 linhas de act_284482659371672 — que e MAX_PAGES(10) x 25 —
// enquanto a conta tem 751 anuncios na Meta. A tela de Marketing mostrava um
// terco da lista como se fosse a lista inteira, e o aviso `teto_paginas` saia
// em toda rodada sem ninguem ver (a sync nao tem invocador: nem cron, nem
// botao, e o front nao a chama porque ela e `requireServiceRole`).
//
// OS DOIS NUMEROS SAO DIFERENTES PORQUE AS DUAS CHAMADAS TEM PESO DIFERENTE:
//
//   ANUNCIOS (`adsQs`) pedem `creative{...}` com modificador de miniatura —
//   expansao leve: um campo por anuncio, sem consulta agregada — e sao as 751
//   linhas que faltavam. A 100 por pagina a conta inteira cabe em 8 paginas,
//   dentro do teto.
//
//   CAMPANHAS (`campQs`) pedem `insights.date_preset(){...}`, ou seja UMA
//   consulta de insight por campanha: expansao PESADA. E sao 45, que ja cabiam
//   em 2 paginas de 25. Subir aqui nao traria uma linha a mais e exporia a
//   chamada fragil — com payload pesado a Graph pode encolher a pagina, ou
//   RECUSAR com erro em vez de encolher, e recusa na primeira pagina marca
//   `failed` e zera o upsert de campanhas (fetchAllPages). Fica em 25 de
//   proposito: nao ha nada a ganhar e ha o que perder.
const PAGE_LIMIT_CAMPAIGNS = 25;
const PAGE_LIMIT_ADS = 100;

// ----------------------------------------------------------------------------
// /ads EM CONTA GRANDE (B7.2): escada de limit, teto por volume e prazo
// ----------------------------------------------------------------------------
// Em conta grande, /ads responde HTTP 500 `code 1` ("reduce the amount of
// data") JA NA PAGINA 1 com limit 100 — o `[ads] meta_error http=500 code=1` de
// 03/09. Campanhas e janelas gravavam e `meta_ads` ficava em zero. A escada desce 100 -> 50 -> 25 e
// SO no `code 1`: e o unico erro que a propria Meta diz que se resolve pedindo
// menos. O 403 `code 4` e rate limit, e repetir e exatamente o que o agrava; os
// demais nao melhoram com pagina menor. Cada degrau recomeca do zero, e so o
// resultado do ultimo degrau e gravado — somar degraus duplicaria `ad_id` no
// mesmo upsert, que o Postgres recusa.
//
// TETO POR VOLUME, E NAO POR PAGINA, so aqui: com MAX_PAGES fixo, o limit 25
// derrubaria o teto de 1000 para 250 anuncios em silencio. As paginas saem de
// `ceil(MAX_ADS / limit)` — 10, 20, 40. Campanhas e janelas seguem em MAX_PAGES.
//
// PRAZO DE 60s DO /ads INTEIRO, contado da 1a chamada e somando os degraus, com
// timeout REAL por chamada (`min(15s, o que sobra do prazo)`): sem ele, conferir
// o prazo entre paginas nao impede uma chamada presa de segurar a sync. E o
// prazo que fixa o pior tenant da porta de cron — ver ORCAMENTO_CRON_MS.
//
// ESTOURAR TETO OU PRAZO, ou esgotar a escada no `code 1`, NAO e erro engolido
// nem sucesso: o que veio e gravado, `ok` cai e a resposta sai com
// `parcial: true`. Timeout NAO desce a escada: pagina menor nao faz a Meta
// responder mais rapido, e o prazo ja foi.
const ADS_LIMITS = [PAGE_LIMIT_ADS, 50, 25] as const;
const MAX_ADS = 1000;
const PRAZO_ADS_MS = 60_000;
const TIMEOUT_CHAMADA_ADS_MS = 15_000;

// Teto de paginacao POR ENDPOINT. Com os limites acima o teto efetivo passa a
// ser 1000 anuncios (10 x 100) e 250 campanhas (10 x 25) — folga confortavel
// para a conta medida em 28/08: 751 anuncios e 45 campanhas.
//
// NAO LEIA 1000 COMO GARANTIA: e o MELHOR caso. A Graph pode devolver menos que
// o `limit` pedido e ainda assim mandar `paging.next`; o laco segue o cursor
// corretamente, mas o teto real vira 10 x (o que ela devolver), nao 10 x 100.
// Quem avisa e o `teto_paginas` (em fetchAllPages), que dispara quando a
// paginacao para com `next` ainda pendente. Se uma sync trouxer menos que os
// 751, e nesse warning que esta o motivo — nao falha calada.
//
// FILTRAR NA ORIGEM (por `effective_status`, por exemplo) fica para quando
// alguma conta passar de 1000. Nao e ajuste de numero: muda o que a tela
// SIGNIFICA — deixa de ser "os anuncios da conta" e vira "os que a sync achou
// que interessavam" — e isso e decisao de produto, nao desta camada.
const MAX_PAGES = 10;

// Janela pedida para os insights. Pedimos `last_30d`, mas o que e GRAVADO e o
// periodo que a Meta devolve (`date_start`/`date_stop`) — se ela ajustar ou
// ignorar o preset, a tabela mostra o que valeu, nao o que foi pedido.
const INSIGHTS_PRESET = 'last_30d';

// A chave que conta LEAD dentro de `actions`. Medida na conta Cliente F em 31/08,
// nao escolhida por leitura de doc:
//
//   [CP10] Form Nativo, spend 1807.47 -> lead = 36 e
//   onsite_conversion.lead_grouped = 36, identicos. E
//   cost_per_action_type[lead] = 50.2075 = 1807.47 / 36 — o CPL da Meta E gasto
//   dividido por leads, o que e a razao de ele NAO ser gravado (deriva na
//   leitura, junto de ctr e cpc).
//
//   [CP15], spend 167.75 -> lead = 1, onsite_web_lead = 1 e
//   offsite_conversion.fb_pixel_lead = 1. Diz "Form Nativo" no nome e o lead
//   veio do PIXEL. As tres entradas sao O MESMO lead: somar tudo que tem "lead"
//   no nome o contaria tres vezes.
//
// `lead` e a unica presente nos dois casos, bate com `lead_grouped` no form
// nativo e nao duplica quando a origem e pixel.
//
// A CONSTANTE E LIDA DUAS VEZES: e o valor procurado em `actions` e o valor
// GRAVADO em `leads_action_type`. Uma string so, para a coluna nunca poder
// afirmar uma procedencia diferente da que o codigo de fato usou.
const LEADS_ACTION_TYPE = 'lead';

// e92 (b) (24/11): "conversas iniciadas" no WhatsApp/Messenger vindas do anúncio. Chave PADRÃO da
// Meta, NÃO medida numa conta nossa (sem token nem conector na hora; decisão do tech lead): a
// coluna `conversas_iniciadas` nasce nula e a sync loga os action_type distintos de cada conta
// (`[MetaAdsSync] action_types conta=...`, só os nomes) para conferir o nome real contra o
// Gerenciador de Anúncios da Cliente E. Se o nome for outro, troca-se só esta constante.
const CONVERSAS_ACTION_TYPE = 'onsite_conversion.messaging_conversation_started_7d';

// ----------------------------------------------------------------------------
// AS SEIS JANELAS FIXAS — filtro de periodo sem serie diaria
// ----------------------------------------------------------------------------
// Uma chamada ao endpoint DEDICADO por janela, e nao seis blocos aninhados em
// /campaigns: `insights` repetido varias vezes no mesmo `fields` colidiria na
// chave da resposta. No endpoint dedicado, `level=campaign` SEM `time_increment`
// devolve UMA LINHA POR CAMPANHA — 15 a 45 linhas, no TOPO, que e onde
// `fetchAllPages` pagina corretamente (ele so segue `body.paging.next` do topo,
// :236). Cada chamada e mais LEVE que o bloco aninhado de `campQs`, que faz uma
// subconsulta de insight por campanha: sao seis, mas planas.
//
// MEDIDO EM 31/08 na conta act_556822737143106, antes de escrever isto:
// `maximum` e SINCRONO (veio `data`, nao `report_run_id`), 15 campanhas em UMA
// pagina, `date_start` 2024-12-06 em todas — quase 2 anos, a retencao nao
// mordeu. `last_7d` tambem sincrono, e devolveu 3 campanhas, nao 15: campanha
// sem veiculacao na janela NAO VEM. Isso desenha a regra de "linha corrente" que
// esta no comentario da tabela e repetida no upsert la embaixo.
//
// `last_14d` esta aqui por um motivo so, e vale registrar: 14d menos 7d da os
// sete dias ANTERIORES por subtracao, entao a pilula de variacao deixa de
// depender da serie diaria. Vale para spend/impressions/clicks/leads, que sao
// aditivas — razao (CTR/CPC/CPM) se recalcula dos componentes, nunca se subtrai.
//
// A ORDEM IMPORTA POUCO mas nao e aleatoria: da janela mais barata para a mais
// cara. Se uma rodada for interrompida por tempo, o que sobrevive e o periodo
// curto, que e o que a tela olha todo dia.
//
// >>> `last_60d` NAO EXISTE, E ISSO FOI MEDIDO — nao reponha. <<<
// A primeira rodada real (01/09) pediu SEIS janelas. Cinco gravaram e
// `last_60d` respondeu HTTP 400 / error_code 100 / OAuthException, que e
// PARAMETRO INVALIDO — nao permissao, nao limite. As outras cinco passaram na
// MESMA rodada, com o mesmo token e a mesma conta, inclusive `maximum` e
// `last_14d`. O enum de `date_preset` da Meta pula de `last_30d` para
// `last_90d`: existe `last_28d`, nao existe `last_60d`.
//
// Dava para pedir 60 dias com `time_range={since,until}`, que o endpoint aceita.
// Foi RECUSADO por invariante: isso obrigaria esta function a CALCULAR uma data,
// e fuso horario neste projeto vem da config do workspace, nunca do servidor —
// esta function roda em UTC. Se 60 dias fizer falta, vem junto com a serie
// diaria, que vai ter de tratar fuso de qualquer forma.
//
// O CHECK da tabela tambem lista as janelas vigentes (20260923080000), entao
// repor o valor aqui nao passaria calado: a Graph recusa a chamada e o banco
// recusa a linha.
//
// ----------------------------------------------------------------------------
// `today` — A UNICA JANELA ABERTA, e ela PRIMEIRA na lista
// ----------------------------------------------------------------------------
// Entrou porque o filtro de periodo do resto do produto tem "Hoje" e as outras
// quatro nao cobrem o dia corrente: a armadilha do dia corrente, medida em 01/09
// e escrita no COMMENT da tabela (20260901120000), e justamente que os presets
// FECHADOS param no dia anterior. Sem `today` a tela nao tem de onde tirar hoje.
//
// NAO E `time_range`, e essa e a diferenca que a faz caber: `today` e um valor do
// enum de `date_preset` da Meta, entao esta function NAO CALCULA data nenhuma. E
// o mesmo motivo que barrou `last_60d` — calcular data aqui quebraria o
// invariante de fuso, porque esta function roda em UTC e o fuso vem da config do
// workspace. Pedir um preset nao calcula nada: QUEM decide o limite do dia e a
// Meta, no fuso da CONTA DE ANUNCIOS. Esse fuso pode diferir do fuso do
// workspace, e na virada do dia as duas visoes divergem por algumas horas — e
// esperado, esta registrado em docs/ e nao e defeito desta function.
//
// PRIMEIRA NA ORDEM, e a ordem ja era declarada (da mais barata para a mais
// cara): `today` e um dia de dado, a janela mais barata que existe. A regra de
// que a rodada interrompida por tempo preserva o periodo curto — o que a tela
// olha todo dia — passa a valer para ela em primeiro lugar.
//
// CUSTO: uma SEXTA chamada por tenant por rodada. Ela e plana (level=campaign,
// sem time_increment) como as outras cinco, e as medicoes de 10/09 que fixaram
// ORCAMENTO_CRON_MS ja incluiam cinco dessas; a sexta e a mais barata das seis.
// Quem mexer no orcamento continua tendo de subtrair o tenant mais lento de 150s
// primeiro — ver o bloco de ORCAMENTO_CRON_MS.
const INSIGHT_WINDOWS = ['today', 'last_7d', 'last_14d', 'last_30d', 'last_90d', 'maximum'] as const;

// Pagina das chamadas de insight. 100 e folgado: a conta medida tem 15 campanhas
// e a maior citada tem 45, entao UMA pagina basta e o teto de MAX_PAGES nunca e
// exercitado. Nao herda o 25 de `PAGE_LIMIT_CAMPAIGNS` porque o motivo daquele
// numero — a expansao aninhada pesada — nao existe aqui: a linha e plana.
const PAGE_LIMIT_INSIGHTS = 100;

// ----------------------------------------------------------------------------
// WARNINGS: DIAGNOSTICO SEM CORPO DA META
// ----------------------------------------------------------------------------
// Desde o B7 r1 o corpo do erro NAO vai mais nem para o log: `graphGet` loga so
// path, http, code, type e fbtrace_id. O corpo tambem nao sai na RESPOSTA ao
// chamador, pelo mesmo motivo: a Meta ECOA o valor recebido dentro de
// `error.message` (foi assim que "Malformed access token COLE-O-TOKEN..."
// apareceu), entao devolver `message` ou o texto cru e um caminho por onde um
// token real vaza para quem chamou a function. Sobem so os campos que
// identificam a falha sem citar o que foi enviado.
type Warning = {
  step: string;
  kind: 'meta_error' | 'paging_host_inesperado' | 'resposta_invalida' | 'teto_paginas' | 'upsert_falhou' | 'ads_parcial' | 'delete_falhou' | 'janelas_vazias_suspeitas';
  http_status?: number | null;
  error_code?: unknown;
  error_type?: unknown;
  fbtrace_id?: unknown;
  host?: string;
  // So no caminho de /ads (B7.2): o degrau da escada em que isto aconteceu.
  limit?: number;
  // So em `ads_parcial`: paginas que VIERAM, e por que a leitura parou.
  paginas_lidas?: number;
  // Em `janelas_vazias_suspeitas` (e80): por que a trava segurou a limpeza.
  motivo?: 'teto_volume' | 'prazo' | 'conta_tinha_linhas' | 'contagem_falhou';
  // `detail` e texto NOSSO. Nunca recebe corpo nem mensagem da Meta.
  detail?: string;
};

/**
 * `body.error` da Graph, so com os campos que esta function le. `message` fica
 * de fora de proposito: a Meta ecoa nela o que recebeu (ver Warning acima).
 */
type MetaGraphError = {
  code?: number;
  type?: string;
  fbtrace_id?: string;
};

type FetchResult = {
  items: any[];
  pages: number;
  /** Interrompeu antes do fim (erro HTTP, host inesperado, corpo invalido na 1a pagina). */
  failed: boolean;
  /** `error.code` da Graph na pagina que falhou; null se nao foi erro com codigo. */
  metaErrorCode: number | null;
  /** So em /ads: parou por limite DESTA function, nao por erro da Meta. */
  interrompido: 'teto_volume' | 'prazo' | null;
};

/** So o caminho de /ads passa isto para `fetchAllPages` — ver ADS_LIMITS. */
type LimitesAds = {
  tenantId: string;
  limit: number;
  maxPages: number;
  /** Instante (Date.now) em que o prazo do /ads inteiro acaba. */
  prazoAt: number;
};

/**
 * Um GET na Graph API. Token em `Authorization: Bearer`, NUNCA em query string.
 *
 * Em status != 200 o log leva SO path (sem query), http, `error.code`,
 * `error.type` e `fbtrace_id` (B7 r1). Nunca o corpo, a query nem
 * `error.message`: a Meta ecoa nela o que recebeu, e `paging.next` pode trazer
 * credencial na query. O warning e montado pelo chamador, com os mesmos campos.
 *
 * `timeoutMs` so e passado pelo caminho de /ads (B7.2). Sem ele a chamada e a
 * mesma de antes, sem `signal`. Com ele, o abort cobre tambem a leitura do
 * corpo, e sai como `timedOut: true` — quem decide o que fazer e o chamador.
 */
async function graphGet(url: string, token: string, timeoutMs?: number): Promise<{ status: number | null; body: any; parseOk: boolean; timedOut: boolean }> {
  let status: number | null = null;
  let raw = '';
  let timedOut = false;
  let falhaRede: string | null = null;
  try {
    const init: RequestInit = { method: 'GET', headers: { 'Authorization': `Bearer ${token}` } };
    if (timeoutMs !== undefined) init.signal = AbortSignal.timeout(timeoutMs);
    const res = await fetch(url, init);
    status = res.status;
    raw = await res.text();
  } catch (err) {
    // `AbortSignal.timeout` rejeita com DOMException `TimeoutError`.
    timedOut = err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError');
    // So o NOME do erro vai para o log: a mensagem de erro de rede cita a URL com query.
    falhaRede = err instanceof Error ? err.name : 'erro_desconhecido';
    // W06: nem a `message` no `raw` (vira `body` e pode chegar a warning/resposta):
    // o erro de rede cita a URL, e um `paging.next` pode trazer `access_token`.
    raw = `fetch_sem_resposta (${falhaRede})`;
  }

  let body: any;
  let parseOk = true;
  try { body = JSON.parse(raw); } catch { body = raw; parseOk = false; }

  if (status !== 200) {
    const err: MetaGraphError | undefined = (parseOk && body && typeof body === 'object') ? body.error : undefined;
    console.error(JSON.stringify({
      evento: 'meta_graph_erro',
      path: new URL(url).pathname,
      http: status,
      code: err?.code ?? null,
      type: err?.type ?? null,
      fbtrace_id: err?.fbtrace_id ?? null,
      ...(falhaRede ? { falha: falhaRede } : {}),
    }));
  }

  return { status, body, parseOk, timedOut };
}

/**
 * `paging.next` so e seguido se for https E do host da Graph.
 *
 * Devolve a URL a seguir, ou null. Host diferente vira warning com o HOST e sem
 * a URL: a URL de paginacao pode carregar credencial em query string, e um
 * warning que a ecoa inteira a entrega ao chamador.
 */
function nextUrlSeguro(next: unknown, step: string, warnings: Warning[]): string | null {
  if (typeof next !== 'string' || next === '') return null;

  let parsed: URL;
  try {
    parsed = new URL(next);
  } catch {
    warnings.push({ step, kind: 'paging_host_inesperado', detail: 'paging.next nao e URL valida — paginacao interrompida' });
    console.warn(`[MetaAdsSync] ${step}: paging.next nao parseia como URL — parando a paginacao`);
    return null;
  }

  if (parsed.protocol !== 'https:' || parsed.host !== GRAPH_HOST) {
    warnings.push({ step, kind: 'paging_host_inesperado', host: parsed.host, detail: `paging.next aponta para host/protocolo inesperado (esperado https em ${GRAPH_HOST}) — nao seguido` });
    console.warn(`[MetaAdsSync] ${step}: paging.next com host=${parsed.host} protocolo=${parsed.protocol} — NAO seguido`);
    return null;
  }

  return next;
}

/**
 * Segue paging.next validado ate MAX_PAGES.
 *
 * Com `ads` (so o caminho de /ads, B7.2): o teto vira `ads.maxPages`, cada
 * chamada leva timeout de `min(TIMEOUT_CHAMADA_ADS_MS, o que sobra do prazo)`, e
 * teto ou prazo estourado para a leitura com `interrompido` + warning
 * `ads_parcial`. Sem `ads`, o comportamento e o de antes.
 */
async function fetchAllPages(step: string, firstUrl: string, token: string, warnings: Warning[], ads?: LimitesAds): Promise<FetchResult> {
  const items: any[] = [];
  let url: string | null = firstUrl;
  let pages = 0;
  let lidas = 0;
  let failed = false;
  let metaErrorCode: number | null = null;
  let interrompido: FetchResult['interrompido'] = null;
  const maxPages = ads ? ads.maxPages : MAX_PAGES;

  while (url && pages < maxPages) {
    let timeoutMs: number | undefined;
    if (ads) {
      const restante = ads.prazoAt - Date.now();
      if (restante <= 0) { interrompido = 'prazo'; break; }
      timeoutMs = Math.min(TIMEOUT_CHAMADA_ADS_MS, restante);
    }

    const { status, body, parseOk, timedOut } = await graphGet(url, token, timeoutMs);
    pages++;

    if (ads && timedOut) {
      console.error(JSON.stringify({ evento: 'meta_ads_timeout', tenant_id: ads.tenantId, limit: ads.limit, pagina: pages, timeout_ms: timeoutMs }));
      interrompido = 'prazo';
      break;
    }

    if (status !== 200) {
      failed = true;
      // Sem `message` e sem corpo cru — ver o comentario do tipo Warning.
      const err: MetaGraphError | undefined = (body && typeof body === 'object') ? body.error : undefined;
      metaErrorCode = typeof err?.code === 'number' ? err.code : null;
      warnings.push({
        step,
        kind: 'meta_error',
        http_status: status,
        error_code: err?.code ?? null,
        error_type: err?.type ?? null,
        fbtrace_id: err?.fbtrace_id ?? null,
        limit: ads?.limit,
        // O `code 1` do /ads mantem as paginas ja lidas (logo abaixo): o texto
        // nao pode dizer que nada sera gravado.
        detail: ads && metaErrorCode === 1
          ? `pagina ${pages} respondeu code 1 — as ${lidas} pagina(s) anteriores ficam: no ultimo degrau da escada sao gravadas como parcial, antes dele o proximo degrau le de novo; campos estruturados no log da function`
          : `pagina ${pages} nao respondeu 200 — nada que este endpoint trouxe nesta sync sera gravado; campos estruturados no log da function`,
      });
      // ENDPOINT FALHO NAO GRAVA (B7 r1): o que veio antes da pagina que falhou
      // e um pedaco sem sinal de que e pedaco. So o `code 1` DO /ads fica fora da
      // regra: la ele desce a escada, e so no ultimo degrau vira `parcial`. Em
      // campanhas e janelas nao ha escada, entao `code 1` e falha como as outras (B7 r2).
      if (!ads || metaErrorCode !== 1) items.length = 0;
      break;
    }

    // 200 INVALIDO DEIXA DE SER SUCESSO VAZIO.
    // Antes, `Array.isArray(body?.data) ? body.data : []` transformava corpo
    // ilegivel ou sem `data` em "zero entidades, tudo bem" — e a sync reportava
    // ok com a tabela intacta. Zero linhas so e valido quando a Meta disse `[]`
    // de verdade; um `data` ausente e falha DAQUELE endpoint.
    const motivo = !parseOk
      ? 'resposta 200 que nao parseia como JSON'
      : (!Array.isArray(body?.data) ? 'resposta 200 sem o campo `data` como array' : null);

    if (motivo) {
      warnings.push({
        step,
        kind: 'resposta_invalida',
        http_status: status,
        detail: `${motivo} na pagina ${pages} — nada que este endpoint trouxe nesta sync sera gravado; corpo NAO foi logado`,
      });
      console.error(`[MetaAdsSync] ${step}: ${motivo} na pagina ${pages}`);
      // Em QUALQUER pagina (B7 r1): mesma regra do erro HTTP acima.
      failed = true;
      items.length = 0;
      break;
    }

    items.push(...body.data);
    lidas++;
    url = nextUrlSeguro(body?.paging?.next, step, warnings);
  }

  if (ads) {
    if (url && lidas >= maxPages) interrompido = 'teto_volume';
    if (interrompido) {
      failed = true;
      warnings.push({
        step,
        kind: 'ads_parcial',
        motivo: interrompido,
        limit: ads.limit,
        paginas_lidas: lidas,
        detail: interrompido === 'prazo'
          ? `prazo de ${PRAZO_ADS_MS}ms do /ads estourado — o que veio foi gravado, o resto NAO veio nesta sync`
          : `teto de ${MAX_ADS} anuncios (${maxPages} paginas de ${ads.limit}) atingido — ha mais anuncios na Meta que NAO vieram nesta sync`,
      });
      console.warn(JSON.stringify({ evento: 'meta_ads_parcial', tenant_id: ads.tenantId, limit: ads.limit, paginas_lidas: lidas, motivo: interrompido }));
    }
  } else if (url && pages >= MAX_PAGES) {
    warnings.push({ step, kind: 'teto_paginas', detail: `teto de ${MAX_PAGES} paginas atingido — ha mais dados na Meta que NAO vieram nesta sync` });
    console.warn(`[MetaAdsSync] ${step}: teto de ${MAX_PAGES} paginas atingido`);
  }

  console.log(`[MetaAdsSync] ${step}: ${items.length} entidades em ${pages} pagina(s)`);
  if (items.length > 0) {
    // Id e NOMES das chaves, nunca valores (B7 r2): `thumbnail_url` e URL assinada com query.
    const primeira = items[0] ?? {};
    console.log(`[MetaAdsSync] ${step}: primeira entidade id=${primeira.id ?? primeira.campaign_id ?? '-'} chaves=${Object.keys(primeira).join(',')}`);
  }

  return { items, pages, failed, metaErrorCode, interrompido };
}

/** "10000" -> 10000; ausente/invalido -> null. A Meta manda numeros como string. */
function toNum(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** 'YYYY-MM-DD' -> a propria string; qualquer outra coisa -> null. */
function toDate(v: unknown): string | null {
  return (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) ? v : null;
}

/**
 * Contagem de UMA acao num insight, lida de `actions[action_type === tipo]` (leads com
 * LEADS_ACTION_TYPE; conversas iniciadas com CONVERSAS_ACTION_TYPE, e92).
 *
 * `actions` NAO e escalar como spend: e array de `{action_type, value}`, com
 * `value` em string, e a Meta OMITE a entrada quando a contagem e zero (mesma
 * economia do `daily_budget` ausente medida no B1).
 *
 * OS TRES ESTADOS SAO DIFERENTES, e o zero e o que exige cuidado:
 *
 *   null  — nao ha insight, ou `actions` veio numa forma que nao sabemos ler.
 *           E o mesmo estado de spend/impressions/clicks NULL: ausencia de dado.
 *   0     — o insight VEIO e nao havia acao `lead` nele. Isso e medicao: a Meta
 *           reportou a janela e nao houve lead. Nao e zero inventado.
 *   n > 0 — a contagem que a Meta reportou para a chave.
 *
 * `actions` AUSENTE dentro de um insight presente tambem e 0, pelo mesmo
 * motivo: a Meta so lista o que aconteceu. Ja `actions` presente mas nao-array
 * e forma que nao entendemos, e forma que nao entendemos vira null, nunca zero.
 */
function contarAcao(ins: any, tipo: string): number | null {
  if (!ins) return null;
  if (ins.actions === undefined || ins.actions === null) return 0;
  if (!Array.isArray(ins.actions)) return null;

  const entrada = ins.actions.find((a: any) => a?.action_type === tipo);
  if (!entrada) return 0;

  // `value` ilegivel nao vira 0: a entrada EXISTE, entao houve lead, e gravar
  // zero afirmaria o contrario do que a Meta disse.
  return toNum(entrada.value);
}

/** String nao vazia -> ela mesma; qualquer outra coisa -> null. */
function textoOuNull(v: unknown): string | null {
  return (typeof v === 'string' && v !== '') ? v : null;
}

/**
 * `meta_ads.format` (B7.3), a partir do `creative` que o /ads ja expande.
 *
 * `video_id` presente TAMBEM e video, qualquer que seja o `object_type`: e o
 * id do video que a tela vai precisar, e ele so existe em criativo de video.
 * Carrossel nao e `object_type` — cai em 'other', junto de SHARE, STATUS etc.
 * Sem `creative` na resposta -> null: ausencia de dado, nao "outro formato".
 */
function formatoCriativo(creative: unknown): 'image' | 'video' | 'other' | null {
  if (!creative || typeof creative !== 'object') return null;
  const { object_type, video_id } = creative as { object_type?: unknown; video_id?: unknown };
  if (object_type === 'VIDEO' || textoOuNull(video_id) !== null) return 'video';
  if (object_type === 'PHOTO') return 'image';
  return 'other';
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });

  try {
    // O corpo e parseado UMA vez, antes das duas portas: `req.json()` consome o
    // stream e nao da para ler de novo.
    const parsedBody = await req.json().catch(() => null);

    // ========================================================================
    // TRES PORTAS
    // ========================================================================
    // PORTA 1 — service_role. IDENTICA ao que era: chave literal comparada por
    // igualdade (_shared/auth.ts:170-180), `tenant_id` do corpo. E o caminho do
    // `scripts/sync-meta.sh`, e nada nele muda.
    //
    // PORTA 2 — JWT de usuario, para a tela poder disparar a sync depois de
    // escolher a conta. Ate aqui o front nao podia chama-la (index.ts:85).
    //
    // PORTA 3 — SEGREDO PROPRIO DO CRON (`x-cron-secret`), e ela AUTORIZA SO
    // DISPARAR A SYNC. E o ponto inteiro do desenho: o agendador nao carrega
    // service_role, entao vazar o segredo do cron da a quem o pegou o poder de
    // sincronizar anuncios — nao o de ler o banco. Nao ha service_role em lugar
    // novo, nao ha nada no Vault, e o banco nao ganhou coluna.
    //
    // ELA NAO ACEITA `tenant_id` DO CORPO. Se aceitasse, o segredo do cron
    // passaria a escolher DE QUEM e a sync, e deixaria de ser "so disparar" —
    // seria uma porta de service_role com outro nome. A lista de quem sincronizar
    // sai do banco, ordenada pela guarda (ver ORCAMENTO_CRON_MS).
    //
    // ORDEM: a porta 3 e decidida PELA PRESENCA DO HEADER, antes das outras
    // duas. Requisicao com `x-cron-secret` acerta ou toma 401 ali mesmo — nunca
    // escorrega para a porta 2, onde cairia em `resolveTenantContext` e tomaria
    // um 401 de motivo errado. Sem o header, as portas 1 e 2 rodam exatamente
    // como antes: nenhuma linha delas mudou.
    //
    // O `requireServiceRole` devolve 401 quando o token nao e a chave; esse 401
    // e DESCARTADO de proposito para tentar a porta 2. Ele nao tem efeito
    // colateral — so compara strings —, entao usa-lo como teste e barato e
    // mantem UMA implementacao da regra de service_role.
    const cronHeader = req.headers.get('x-cron-secret');

    let tenantId = '';
    let porta: 'service_role' | 'jwt' | 'cron';

    if (cronHeader !== null) {
      const esperado = Deno.env.get('SYNC_CRON_SECRET')?.trim();
      if (!esperado) {
        // Segredo nao configurado NAO vira porta aberta. Sem ele a porta nao
        // existe, e dizer isso e melhor que um 401 que faria procurar o segredo
        // errado do outro lado.
        console.error('[MetaAdsSync] porta de cron chamada sem SYNC_CRON_SECRET configurado');
        return json({ error: 'cron_secret_nao_configurado' }, 503);
      }
      if (!segredoConfere(cronHeader.trim(), esperado)) {
        console.warn('[MetaAdsSync] porta de cron: segredo invalido');
        return json({ error: 'Unauthorized' }, 401);
      }
      porta = 'cron';
    } else {
      const { requireServiceRole } = await import("../_shared/auth.ts");
      const naoEhServiceRole = requireServiceRole(req, corsHeaders);

      if (!naoEhServiceRole) {
        porta = 'service_role';
        tenantId = parsedBody?.tenant_id;
        if (!tenantId || typeof tenantId !== 'string') {
          return json({ error: 'tenant_id_missing' }, 400);
        }
      } else {
        porta = 'jwt';
        // B2.4 — o `tenant_id` do CORPO e o SELETOR (a empresa ativa na tela);
        // `has_tenant_role` e a PROVA. Derivar da filiacao dava 400 para quem tem
        // 2+ empresas, e o botao de sync morria justamente para a agencia.
        //
        // OWNER E ADMIN, NAO QUALQUER MEMBRO: a sync gasta cota da Meta no token
        // de plataforma, que e de todos os clientes. Agent e viewer leem a tela;
        // disparar a Meta nao e leitura.
        //
        // O RPC vai pelo cliente COM O JWT DO CHAMADOR, sem `_user_id`: o default
        // `auth.uid()` e o proprio usuario, e nao da para perguntar por outro. No
        // `supabase` de service_role o `auth.uid()` seria nulo.
        //
        // Tenant inexistente, nao-membro, papel sem permissao e JWT que o
        // PostgREST recusa dao a MESMA resposta: um 403 que diferenciasse viraria
        // sonda de quais tenants existem e quem e membro de qual.
        const bearer = req.headers.get('authorization')?.replace('Bearer ', '').trim();
        if (!bearer) return json({ error: 'unauthorized' }, 401);

        const corpo = CorpoPortaJwt.safeParse(parsedBody);
        if (!corpo.success) {
          return json({ error: 'tenant_id_invalido', detail: 'envie no corpo o tenant_id (uuid) da empresa ativa' }, 400);
        }

        const userClient = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY')!, {
          global: { headers: { Authorization: `Bearer ${bearer}` } },
          auth: { persistSession: false },
        });
        const { data: pode, error: papelErr } = await userClient.rpc('has_tenant_role', {
          _tenant_id: corpo.data.tenant_id,
          _roles: PAPEIS_QUE_SINCRONIZAM,
        });
        if (papelErr || pode !== true) {
          console.warn(`[MetaAdsSync] porta jwt recusada para tenant=${corpo.data.tenant_id}${papelErr ? ` (rpc: codigo=${papelErr.code ?? '?'})` : ''}`);
          return json({ error: 'forbidden' }, 403);
        }
        tenantId = corpo.data.tenant_id;
      }
    }

    console.log(`[MetaAdsSync] porta=${porta}${porta === 'cron' ? '' : ` tenant=${tenantId}`}`);

    // ==========================================================================
    // O CORPO DA SYNC DE UM TENANT — UMA IMPLEMENTACAO, TRES PORTAS
    // ==========================================================================
    // Era este mesmo codigo em linha reta dentro do handler, quando so havia um
    // tenant por requisicao. Virou funcao porque a porta 3 roda um LACO, e a
    // alternativa seria um segundo caminho para a mesma sync — que e exatamente
    // o "caminho paralelo ao que ja existe" que este projeto nao aceita.
    //
    // O QUE NAO MUDOU, e a razao de `payload` viajar pronto: cada `return` daqui
    // carrega o corpo e o status que as portas 1 e 2 JA devolviam, byte por byte.
    // A refatoracao move codigo, nao muda resposta.
    // W06: a sync e de UMA CONTA (`accountPath`, ja normalizada `act_<num>`), nao
    // de um tenant. A conta vem de `tenant_ad_accounts` (fonte unica): o cron
    // escolhe pela fila de contas, e as portas 1 e 2 sincronizam as contas ativas
    // da empresa (ou a pedida). `nina_settings.meta_ad_account_id` e o token
    // proprio da empresa (`meta_access_token`) foram aposentados: so o token da
    // PLATAFORMA (secret), que nunca vai para log nem para resposta.
    const sincronizarConta = async (tenantId: string, accountPath: string): Promise<ResultadoTenant> => {
    console.log(`[MetaAdsSync] tenant=${tenantId} conta=${accountPath} graph=${GRAPH_VERSION}`);

    const token = Deno.env.get('PLATFORM_META_ACCESS_TOKEN')?.trim();
    if (!token) {
      console.error(`[MetaAdsSync] sem token: PLATFORM_META_ACCESS_TOKEN ausente, tenant=${tenantId}`);
      return { tipo: 'recusa', payload: { error: 'meta_token_missing' }, status: 400 };
    }

    // ---- A CONTA E DESTE TENANT? (B17 peca 3) --------------------------------
    // ACHADO QUE ORIGINA ESTA GUARDA (banco, 27/08): o tenant de teste tinha 251
    // linhas em `meta_campaigns` com `ad_account_id = act_221697049` enquanto o
    // configurado em `nina_settings` era act_284482659371672. A sync gravou dado
    // de uma conta que nao era do cliente e nada reclamou — porque ninguem
    // perguntava de quem era a conta. `nina_settings.meta_ad_account_id` diz o que
    // o tenant APONTA; `tenant_ad_accounts` diz o que ele TEM DIREITO. Enquanto o
    // token de plataforma alcancar 100 contas, so a segunda pergunta protege.
    //
    // AQUI, E NAO NA LEITURA DE `rawAccountId`: e o `accountPath` normalizado que
    // vai para a URL e para a coluna `ad_account_id` das duas tabelas — validar o
    // valor cru deixaria a linha sem prefixo escapar por diferenca de FORMATO, e
    // nao por direito. Comparacao direta de string, sem helper novo: os dois lados
    // sao `act_<num>` (o CHECK de 20260827120000 recusa outra forma).
    //
    // POSICAO: antes do primeiro fetch (:359) e muito antes dos dois upserts
    // (:403, :430). Retornando aqui nao ha chamada a Meta, nao ha warning e nao ha
    // UMA linha gravada — e nao existe caminho de fallback para cair.
    //
    // W06: sem override, a pergunta vale SEMPRE, e a conta precisa estar ATIVA
    // (`disconnected_at is null`): desconectada pela Wolf nao sincroniza mais.
    {
      const { data: allowedRow, error: allowedError } = await supabase
        .from('tenant_ad_accounts')
        .select('ad_account_id')
        .eq('tenant_id', tenantId)
        .eq('ad_account_id', accountPath)
        .is('disconnected_at', null)
        .maybeSingle();

      // FALHA FECHADA, igual a meta-list-adaccounts (:246-249): sem a whitelist
      // nao sabemos de quem e a conta, e "nao sabemos" nao pode virar "sincronize
      // assim mesmo". Foi esse default que gravou as 251 linhas.
      if (allowedError) {
        console.error(`[MetaAdsSync] erro lendo tenant_ad_accounts: codigo=${allowedError.code ?? '?'}`);
        return { tipo: 'recusa', payload: { error: 'whitelist_read_failed' }, status: 500 };
      }

      if (!allowedRow) {
        console.error(`[MetaAdsSync] conta ${accountPath} NAO vinculada a tenant=${tenantId} — sync interrompida, nada gravado`);
        return {
          tipo: 'recusa',
          payload: {
            error: 'ad_account_not_allowed',
            detail: 'a conta não está conectada a este tenant (ou foi desconectada)',
          },
          status: 403,
        };
      }

      console.log(`[MetaAdsSync] conta ${accountPath} vinculada ao tenant — segue`);
    }

    // ---- GUARDA DE INTERVALO -------------------------------------------------
    // A partir daqui comeca a falar com a Meta. Duas rodadas seguidas para a
    // mesma conta tomam 403 `code 4` (rate limit) — e agora ha DOIS
    // disparadores: a tela, no claim, e o cron. Sem esta guarda, os dois
    // correndo juntos e o 403 garantido.
    //
    // NAO E "ler e depois decidir": e UM `UPDATE` condicional. O `.eq` +
    // `.or(...)` viram um WHERE so, e o Postgres trava a linha — de duas
    // chamadas simultaneas, a primeira afeta 1 linha e a segunda afeta 0,
    // porque quando ela chega o carimbo ja e novo. Ler antes e escrever depois
    // teria a janela entre as duas coisas, que e exatamente onde as duas
    // passariam.
    //
    // GRAVA A TENTATIVA, NAO O SUCESSO, e grava ANTES da primeira chamada. Uma
    // rodada que falhe na Meta consome a janela de propósito: tentar de novo em
    // seguida e o comportamento que produz o rate limit.
    //
    // FICA DEPOIS das validacoes de configuracao (settings, token, conta) de
    // proposito: elas nao falam com a Meta, e falhar nelas nao deve queimar a
    // janela do tenant. A atomicidade nao depende dessa ordem — duas chamadas
    // que passem juntas pelas validacoes ainda disputam este UPDATE, e so uma
    // ganha.
    // W06: a guarda e POR CONTA (`tenant_ad_accounts`), nao mais por tenant.
    const cutoff = new Date(Date.now() - INTERVALO_MINIMO_MIN * 60_000).toISOString();
    const { data: janela, error: janelaError } = await supabase
      .from('tenant_ad_accounts')
      .update({ meta_sync_last_attempt_at: new Date().toISOString() })
      .eq('tenant_id', tenantId)
      .eq('ad_account_id', accountPath)
      .is('disconnected_at', null)
      .or(`meta_sync_last_attempt_at.is.null,meta_sync_last_attempt_at.lt.${cutoff}`)
      .select('meta_sync_last_attempt_at')
      .maybeSingle();

    if (janelaError) {
      // W06: so o `code` do erro de banco, nunca `message`/`details`.
      console.error(`[MetaAdsSync] erro na guarda de intervalo: codigo=${janelaError.code ?? '?'}`);
      return { tipo: 'recusa', payload: { error: 'sync_guard_failed', detail: `guarda_falhou (codigo ${janelaError.code ?? '?'})` }, status: 500 };
    }

    if (!janela) {
      // Zero linhas: ou outra rodada pegou a janela, ou a ultima foi ha menos de
      // INTERVALO_MINIMO_MIN. Nao distinguimos os dois de proposito — a resposta
      // e a mesma, "agora nao", e inventar a diferenca exigiria uma segunda
      // leitura que ja nasceria desatualizada.
      console.log(`[MetaAdsSync] recusada pela guarda: tentativa ha menos de ${INTERVALO_MINIMO_MIN}min, tenant=${tenantId} conta=${accountPath}`);
      return {
        tipo: 'guarda',
        payload: {
          error: 'sync_muito_recente',
          detail: `a ultima tentativa foi ha menos de ${INTERVALO_MINIMO_MIN} minutos`,
          intervalo_minimo_min: INTERVALO_MINIMO_MIN,
        },
      };
    }

    // D09: daqui ate o fim e o corpo da sync de UM tenant, numa funcao local para
    // a rodada de `meta_sync_runs` fechar com o desfecho, inclusive na excecao
    // (ver o fim de `sincronizarConta`).
    const corpoDaSync = async (): Promise<ResultadoTenant> => {
    const warnings: Warning[] = [];

    // ---- campanhas -----------------------------------------------------------
    // `insights.date_preset(last_30d){...}` em vez de `insights{...}`: sem preset
    // a Meta escolhe a janela, e numero sem periodo nao tem significado. Pedimos
    // tambem `date_start`/`date_stop` para GRAVAR o periodo que ela devolveu.
    // Quando a campanha nao tem metrica no periodo, `insights` vem AUSENTE — as
    // quatro colunas ficam NULL, sem quebrar a sync.
    //
    // `actions` ENTRA NO BLOCO QUE JA EXISTE, e nao numa chamada nova: leads sao
    // um campo do MESMO insight que ja traz spend/impressions/clicks, na mesma
    // janela. Uma chamada a `/{conta}/insights` daria o mesmo numero e criaria um
    // segundo caminho para o mesmo dado — e dois caminhos para um dado so e como
    // se produz divergencia silenciosa entre duas colunas da mesma linha.
    //
    // `cost_per_action_type` NAO e pedido. A medicao da Cliente F mostrou que ele e
    // spend / leads ate a quarta casa (CP10: 50.2075 = 1807.47 / 36), entao pedi-lo
    // seria trazer da rede um numero que ja temos como derivar — e grava-lo seria
    // um terceiro escritor da mesma verdade.
    //
    // PESO: `actions` e o unico campo de valor variavel deste bloco (um array por
    // campanha, uma entrada por tipo de acao). E o motivo de PAGE_LIMIT_CAMPAIGNS
    // continuar em 25 e nao subir junto: ver o bloco :59-72.
    const campQs = new URLSearchParams({
      fields: `id,name,status,effective_status,objective,daily_budget,created_time,insights.date_preset(${INSIGHTS_PRESET}){spend,impressions,clicks,actions,date_start,date_stop}`,
      limit: String(PAGE_LIMIT_CAMPAIGNS),
    });
    const campaigns = await fetchAllPages('campaigns', `${GRAPH_BASE}/${accountPath}/campaigns?${campQs}`, token, warnings);

    // ---- anuncios ------------------------------------------------------------
    const adsQs = new URLSearchParams({
      // MINIATURA EM 480, NAO NO NATIVO DE 64. `thumbnail_url` sem modificador
      // vem 64x64 e pixela ao ser esticada na grade de anuncios. Os
      // modificadores vao ANINHADOS no proprio campo `creative` — medido em
      // 29/08 com scripts/medir-creative.mjs contra a conta real: a forma
      // aninhada funciona, o parametro de topo (`thumbnail_width=320` na query)
      // e IGNORADO e devolve 64, e a escada satura em 1080 (pedir 1440 devolve
      // 1080). 480 e a escolha do front: previa grande numa grade de 24 cards.
      //
      // Nao e sub-consulta nova por objeto — e parametro de renderizacao de um
      // campo que ja estava sendo expandido. O que muda no corpo e o caminho da
      // URL do CDN (`p64x64` -> `p480x480`), nao o numero de campos por anuncio,
      // entao o peso da pagina segue governado por `limit`, e nao o contrario.
      // Os parenteses e chaves passam percent-encodados pelo `URLSearchParams`,
      // como ja acontece com `insights.date_preset(){...}` em `campQs`.
      //
      // `object_type` e `video_id` (B7.3) sao campos escalares do MESMO creative
      // — sem subconsulta, sem chamada extra. `object_story_spec` fica de fora
      // de proposito: pesaria a pagina no endpoint que ja toma `code 1`.
      fields: 'id,name,status,effective_status,campaign_id,creative.thumbnail_width(480).thumbnail_height(480){id,thumbnail_url,object_type,video_id}',
      limit: String(PAGE_LIMIT_ADS),
    });

    // A ESCADA DE LIMIT (ver ADS_LIMITS). Cada degrau junta os proprios warnings
    // num array SO DELE: os de um degrau abandonado vao para o log estruturado e
    // nao para a resposta — um `ok: true` no 50 nao pode sair carregando o
    // `code 1` do 100. So os do ultimo degrau entram em `warnings`.
    const prazoAdsAt = Date.now() + PRAZO_ADS_MS;
    const buscarAds = async (limit: number): Promise<{ r: FetchResult; w: Warning[] }> => {
      const w: Warning[] = [];
      adsQs.set('limit', String(limit));
      const r = await fetchAllPages('ads', `${GRAPH_BASE}/${accountPath}/ads?${adsQs}`, token, w, {
        tenantId, limit, maxPages: Math.ceil(MAX_ADS / limit), prazoAt: prazoAdsAt,
      });
      if (r.failed) {
        console.warn(JSON.stringify({ evento: 'meta_ads_degrau_falhou', tenant_id: tenantId, limit, paginas: r.pages, code: r.metaErrorCode, interrompido: r.interrompido, warnings: w }));
      }
      return { r, w };
    };

    let degrau = await buscarAds(ADS_LIMITS[0]);
    for (const limit of ADS_LIMITS.slice(1)) {
      if (!(degrau.r.failed && degrau.r.metaErrorCode === 1)) break;
      degrau = await buscarAds(limit);
    }
    warnings.push(...degrau.w);
    const ads = degrau.r;
    // Parcial = o /ads parou por limite (teto/prazo) ou esgotou a escada no
    // `code 1`. Nao substitui o `ok`, que cai do mesmo jeito: diz POR QUE caiu.
    const parcial = ads.interrompido !== null || (ads.failed && ads.metaErrorCode === 1);

    // ---- gravacao ------------------------------------------------------------
    // UPSERT pelas UNIQUE (tenant_id, ad_account_id, campaign_id) e
    // (tenant_id, ad_account_id, ad_id): roda de novo quantas vezes for, sem
    // duplicar e sem deletar. `tenant_id` e `ad_account_id` sao SEMPRE os do
    // request/config validados — nenhum campo da Meta decide de quem e a linha.
    const syncedAt = new Date().toISOString();
    let campaignsUpserted = 0;
    let adsUpserted = 0;

    if (campaigns.items.length > 0) {
      const rows = campaigns.items.map((c: any) => {
        const ins = c.insights?.data?.[0];
        const leads = contarAcao(ins, LEADS_ACTION_TYPE);
        return {
          tenant_id: tenantId,
          ad_account_id: accountPath,
          campaign_id: c.id,
          name: c.name ?? null,
          status: c.status ?? null,
          effective_status: c.effective_status ?? null,
          objective: c.objective ?? null,
          // Como veio, com offset (-0700); timestamptz normaliza na entrada.
          created_time: c.created_time ?? null,
          daily_budget: toNum(c.daily_budget),
          spend: toNum(ins?.spend),
          impressions: toNum(ins?.impressions),
          clicks: toNum(ins?.clicks),
          leads,
          // A PROCEDENCIA do numero, gravada junto dele. Nao e configuracao:
          // nada le esta coluna para decidir nada. Existe porque as chaves
          // candidatas convivem na MESMA resposta com valores diferentes (a CP15
          // da Cliente F tem tres), e sem ela um `leads` errado fica plausivel.
          // NULL quando leads e NULL — sem insight nao houve chave lida.
          leads_action_type: leads === null ? null : LEADS_ACTION_TYPE,
          // O periodo que a META devolveu, nao o preset que pedimos.
          insights_date_start: toDate(ins?.date_start),
          insights_date_stop: toDate(ins?.date_stop),
          synced_at: syncedAt,
        };
      });

      const { error } = await supabase
        .from('meta_campaigns')
        .upsert(rows, { onConflict: 'tenant_id,ad_account_id,campaign_id' });

      if (error) {
        console.error(`[MetaAdsSync] upsert meta_campaigns falhou: codigo=${error.code ?? '?'}`);
        warnings.push({ step: 'campaigns', kind: 'upsert_falhou', detail: `upsert_campanhas_falhou (codigo ${error.code ?? '?'})` });
      } else {
        campaignsUpserted = rows.length;
      }
    }

    if (ads.items.length > 0) {
      const rows = ads.items.map((a: any) => ({
        tenant_id: tenantId,
        ad_account_id: accountPath,
        ad_id: a.id,
        name: a.name ?? null,
        status: a.status ?? null,
        effective_status: a.effective_status ?? null,
        campaign_id: a.campaign_id ?? null,
        creative_id: a.creative?.id ?? null,
        // URL assinada do CDN — EXPIRA (oe=). O duravel e creative_id.
        thumbnail_url: a.creative?.thumbnail_url ?? null,
        format: formatoCriativo(a.creative),
        video_id: textoOuNull(a.creative?.video_id),
        synced_at: syncedAt,
      }));

      const { error } = await supabase
        .from('meta_ads')
        .upsert(rows, { onConflict: 'tenant_id,ad_account_id,ad_id' });

      if (error) {
        console.error(`[MetaAdsSync] upsert meta_ads falhou: codigo=${error.code ?? '?'}`);
        warnings.push({ step: 'ads', kind: 'upsert_falhou', detail: `upsert_anuncios_falhou (codigo ${error.code ?? '?'})` });
      } else {
        adsUpserted = rows.length;
      }
    }

    // ---- as seis janelas ------------------------------------------------------
    // ATOMICIDADE: NAO E ATOMICO, E OBSERVAVEL POR JANELA. Sao seis chamadas, e
    // a decisao de desenho e nao esconder a falha parcial:
    //
    //   * cada janela grava LOGO APOS o proprio fetch, com o MESMO `syncedAt`
    //     desta invocacao. Uma janela que falha nao bloqueia as outras quatro e
    //     nao desfaz as que ja gravaram: ela fica com a linha ANTERIOR e um
    //     `synced_at` mais VELHO, e e esse carimbo que denuncia a idade.
    //   * e por isso que a tabela e linha-por-janela e nao seis grupos de
    //     colunas: numa linha so, com um `synced_at` so, metade fresca e metade
    //     velha seria indistinguivel. A idade e por janela porque a linha e.
    //   * nada de rollback. Desfazer quatro janelas boas por causa de uma ruim
    //     trocaria dado parcial — e datado — por dado nenhum.
    //
    // LINHA AUSENTE NAO E ZERO. `last_7d` devolveu 3 de 15 campanhas na medicao:
    // campanha sem veiculacao na janela nao vem. Aqui nao se inventa zero para a
    // campanha que nao veio: nao ter linha e a informacao. Por isso (e80) a linha
    // da rodada passada dessa campanha e APAGADA depois do laco — antes ela
    // persistia e os relatorios que somam a janela inteira contavam campanha
    // parada (Cliente A: 7 dias com 154,87 em vez de 136,90).
    const janelas: Array<{ date_preset: string; linhas: number; paginas: number; falhou: boolean; apagadas: number }> = [];
    // e92 (b): os action_type distintos que a Meta devolveu nas janelas desta conta, para conferir
    // o nome real de "conversas iniciadas". Só o NOME (sem valor, campanha ou empresa); nome fora
    // do formato da Meta vira `formato_inesperado`, para texto livre nunca chegar ao log.
    const tiposDeAcao = new Set<string>();

    for (const preset of INSIGHT_WINDOWS) {
      const qs = new URLSearchParams({
        level: 'campaign',
        date_preset: preset,
        // `campaign_id` e obrigatorio: e a chave do upsert. `campaign_name` NAO
        // e pedido — o nome ja vive em `meta_campaigns` e duplicar texto que
        // muda seria criar duas versoes do mesmo nome.
        fields: 'campaign_id,spend,impressions,clicks,reach,frequency,actions,date_start,date_stop',
        limit: String(PAGE_LIMIT_INSIGHTS),
      });

      const step = `insights:${preset}`;
      const janela = await fetchAllPages(step, `${GRAPH_BASE}/${accountPath}/insights?${qs}`, token, warnings);

      if (janela.failed) {
        // A janela que falhou NAO grava, e as outras seguem. A linha anterior
        // dela permanece no banco com o carimbo antigo — que e o comportamento
        // desejado, nao um resto esquecido.
        janelas.push({ date_preset: preset, linhas: 0, paginas: janela.pages, falhou: true, apagadas: 0 });
        console.warn(`[MetaAdsSync] janela ${preset} falhou — as demais seguem; a linha anterior fica com synced_at antigo`);
        continue;
      }

      if (janela.items.length === 0) {
        // Zero linhas com `failed:false` significa que a Meta respondeu `[]`: a
        // conta nao teve veiculacao NENHUMA nesta janela. Nada a gravar, e nada
        // de errado — `fetchAllPages` ja separa isto de "200 invalido" (:216).
        janelas.push({ date_preset: preset, linhas: 0, paginas: janela.pages, falhou: false, apagadas: 0 });
        console.log(`[MetaAdsSync] janela ${preset}: nenhuma campanha veiculou`);
        continue;
      }

      const rows = janela.items.map((r: any) => {
        // `contarAcao` reusado SEM alteracao: aqui a propria linha e o insight,
        // enquanto em `campQs` ele recebe `c.insights.data[0]`. Os tres estados
        // que ela produz (null / 0 / n) sao os mesmos, e e o que mantem uma
        // regra so de contagem de acao no arquivo inteiro (lead e, e92, conversa).
        const leads = contarAcao(r, LEADS_ACTION_TYPE);
        if (Array.isArray(r.actions)) {
          for (const a of r.actions) {
            if (typeof a?.action_type !== 'string') continue;
            tiposDeAcao.add(/^[A-Za-z0-9_.]{1,100}$/.test(a.action_type) ? a.action_type : 'formato_inesperado');
          }
        }
        return {
          tenant_id: tenantId,
          ad_account_id: accountPath,
          campaign_id: r.campaign_id,
          date_preset: preset,
          spend: toNum(r.spend),
          impressions: toNum(r.impressions),
          clicks: toNum(r.clicks),
          leads,
          leads_action_type: leads === null ? null : LEADS_ACTION_TYPE,
          // e92 (b): mesma regra de tres estados do lead, com a chave padrao (CONVERSAS_ACTION_TYPE).
          conversas_iniciadas: contarAcao(r, CONVERSAS_ACTION_TYPE),
          // e92 (b) Leva 1: alcance e frequencia da campanha na janela, como a Meta devolve (nao se soma).
          reach: toNum(r.reach),
          frequency: toNum(r.frequency),
          // O periodo que a META devolveu. Obrigatorio nesta tabela, e nao um
          // zelo: `maximum` significa coisa diferente a cada rodada e por
          // campanha (e limitado a vida dela), entao sem estas duas datas o
          // numero de `maximum` nao tem periodo — e numero sem periodo nao tem
          // significado.
          date_start: toDate(r.date_start),
          date_stop: toDate(r.date_stop),
          synced_at: syncedAt,
        };
      });

      const { error } = await supabase
        .from('meta_campaign_window_insights')
        .upsert(rows, { onConflict: 'tenant_id,ad_account_id,campaign_id,date_preset' });

      if (error) {
        console.error(`[MetaAdsSync] upsert janela ${preset} falhou: codigo=${error.code ?? '?'}`);
        warnings.push({ step, kind: 'upsert_falhou', detail: `upsert_janela_falhou ${preset} (codigo ${error.code ?? '?'})` });
        janelas.push({ date_preset: preset, linhas: 0, paginas: janela.pages, falhou: true, apagadas: 0 });
      } else {
        janelas.push({ date_preset: preset, linhas: rows.length, paginas: janela.pages, falhou: false, apagadas: 0 });
        console.log(`[MetaAdsSync] janela ${preset}: ${rows.length} campanha(s) gravada(s) em ${janela.pages} pagina(s)`);
      }
    }

    console.log(`[MetaAdsSync] action_types conta=${accountPath}: ${[...tiposDeAcao].sort().join(',') || 'nenhum'}`);

    // e80 · LIMPEZA DA JANELA. So janela que voltou sem erro E gravou (ou voltou
    // `[]`) — e so depois do upsert confirmado, porque o supabase-js nao abre
    // transacao: apagar antes de gravar deixaria a janela vazia se o upsert caisse.
    // `maximum` NAO apaga (JANELAS_QUE_APAGAM): campanha que sumiu da Meta continua
    // contando no total de todo o periodo.
    // O filtro e `synced_at < syncedAt` da mesma empresa + conta + janela: toda
    // campanha que voltou acabou de ser carimbada com `syncedAt`, entao o que sobra
    // mais velho e exatamente a campanha que nao voltou. Por carimbo e nao por
    // lista de ids: nao cresce a URL e nunca apaga linha mais nova que esta rodada.
    //
    // TRAVA: as seis janelas `[]` numa conta que TINHA linhas nao e campanha
    // parada (`maximum` vazio numa conta com historico), e token ou permissao.
    // Nada e apagado nesta rodada, o aviso vai para a rodada (`meta_sync_runs`) e
    // derruba o `ok`. Se a contagem falhar, a trava fica do lado de nao apagar.
    const todasVazias = janelas.length > 0 && janelas.every((j) => !j.falhou && j.linhas === 0);
    let travaVazia = false;
    if (todasVazias) {
      const { count, error } = await supabase
        .from('meta_campaign_window_insights')
        .select('campaign_id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId)
        .eq('ad_account_id', accountPath);
      if (error || (count ?? 0) > 0) {
        travaVazia = true;
        const tinha = error ? '?' : String(count);
        warnings.push({ step: 'insights', kind: 'janelas_vazias_suspeitas', motivo: error ? 'contagem_falhou' : 'conta_tinha_linhas', detail: `todas as janelas vazias; a conta tinha ${tinha} linha(s); nada apagado (token ou permissao?)` });
        console.warn(`[MetaAdsSync] todas as janelas vazias e a conta tinha ${tinha} linha(s): nada apagado nesta rodada (token ou permissao?)`);
      }
    }
    if (!travaVazia) {
      for (const j of janelas) {
        if (j.falhou || !JANELAS_QUE_APAGAM.includes(j.date_preset)) continue;
        const { count, error } = await supabase
          .from('meta_campaign_window_insights')
          .delete({ count: 'exact' })
          .eq('tenant_id', tenantId)
          .eq('ad_account_id', accountPath)
          .eq('date_preset', j.date_preset)
          .lt('synced_at', syncedAt);
        if (error) {
          // A janela conta como falha (derruba o `ok` e entra na rodada); as outras seguem.
          j.falhou = true;
          console.error(`[MetaAdsSync] limpeza janela ${j.date_preset} falhou: codigo=${error.code ?? '?'}`);
          warnings.push({ step: `insights:${j.date_preset}`, kind: 'delete_falhou', detail: `delete_janela_falhou ${j.date_preset} (codigo ${error.code ?? '?'})` });
        } else {
          j.apagadas = count ?? 0;
          console.log(`[MetaAdsSync] janela ${j.date_preset}: ${j.apagadas} linha(s) antiga(s) apagada(s)`);
        }
      }
    }

    // `ok` = nenhum endpoint interrompido e nenhum upsert falhado. Aviso de teto
    // de pagina e de host inesperado NAO derrubam o ok por si — o primeiro e
    // informacao de volume, e o segundo ja interrompe a paginacao com o que veio.
    //
    // UMA JANELA QUE CAI DERRUBA O `ok`, mesmo com as outras quatro gravadas: o
    // chamador precisa saber que a foto esta desigual. Qual delas caiu sai em
    // `windows[].falhou` e no warning nomeado, nao so no booleano.
    const ok = !campaigns.failed && !ads.failed
      && !janelas.some((j) => j.falhou)
      && !warnings.some((w) => w.kind === 'upsert_falhou')
      && !travaVazia;

    const resumoJanelas = janelas.map((j) => `${j.date_preset}=${j.falhou ? 'FALHOU' : j.linhas}`).join(' ');
    console.log(`[MetaAdsSync] fim: campanhas=${campaignsUpserted} anuncios=${adsUpserted} janelas{${resumoJanelas}} conta=${accountPath} paginas={c:${campaigns.pages},a:${ads.pages}} warnings=${warnings.length}`);

    // `ok` VIAJA FORA DO `payload` TAMBEM, e nao e duplicacao ociosa: o laco do
    // cron precisa decidir o desfecho do tenant sem abrir o corpo, e ler um
    // campo de dentro de `payload` para isso faria a estrutura da resposta das
    // portas 1 e 2 virar contrato interno do laco. Dentro do payload ele
    // continua no lugar onde sempre esteve, para quem consome a resposta.
    return { tipo: 'sync', ok, parcial, payload: {
      ok,
      // B7.2: o /ads nao veio inteiro (teto, prazo ou `code 1` no limit 25).
      // O motivo sai no warning `ads_parcial` ou no `meta_error` do ultimo degrau.
      parcial,
      tenant_id: tenantId,
      ad_account_id: accountPath,
      graph_version: GRAPH_VERSION,
      insights_preset: INSIGHTS_PRESET,
      campaigns_upserted: campaignsUpserted,
      ads_upserted: adsUpserted,
      // Uma entrada por janela, SEMPRE as seis, inclusive as que falharam. Um
      // resumo que omitisse a janela ruim faria a resposta parecer completa —
      // e saber QUAL periodo esta velho e o ponto inteiro deste desenho. A
      // linha da janela que falhou continua no banco com `synced_at` anterior.
      windows: janelas,
      // `syncedAt` sai na resposta porque e ele que identifica a rodada: as
      // linhas gravadas agora carregam este mesmo carimbo, e e por ele que se
      // distingue o que veio desta sync do que sobrou da anterior.
      synced_at: syncedAt,
      pages_fetched: { campaigns: campaigns.pages, ads: ads.pages },
      warnings,
    } };
    };

    // D09 · `meta_sync_runs`: abre depois da guarda (so rodada que vai falar com a
    // Meta) e fecha com o desfecho. Falha aberta: se gravar a rodada falhar, a
    // sync segue igual (`rodada.ts`). `triggered_by`: cron, ou manual (JWT do
    // owner/admin ou service_role do `sync-meta.sh`).
    const rodadaId = await abrirRodada(supabase, {
      tenantId, adAccountId: accountPath, triggeredBy: porta === 'cron' ? 'cron' : 'manual',
    });
    let resultado: ResultadoTenant;
    try {
      resultado = await corpoDaSync();
    } catch (e) {
      await fecharRodada(supabase, rodadaId, tenantId, { status: 'error', error_message: 'excecao' });
      throw e;
    }
    if (resultado.tipo === 'sync') {
      const p = resultado.payload as { campaigns_upserted?: unknown; ads_upserted?: unknown; warnings?: unknown };
      const campanhas = Number(p.campaigns_upserted) || 0;
      const anuncios = Number(p.ads_upserted) || 0;
      await fecharRodada(supabase, rodadaId, tenantId, {
        ...fechamentoDaSync({ ok: resultado.ok, campaigns: campanhas, ads: anuncios, warnings: p.warnings }),
        campaigns: campanhas, ads: anuncios, warnings: p.warnings,
      });
    } else {
      await fecharRodada(supabase, rodadaId, tenantId, { status: 'error', error_message: String(resultado.payload.error ?? 'recusa').slice(0, 120) });
    }
    return resultado;
    };

    // ==========================================================================
    // DESPACHO
    // ==========================================================================
    // PORTAS 1 e 2 (W06) — as contas ATIVAS da empresa, ou so a pedida em
    // `ad_account_id`. Com UMA conta a resposta e a MESMA de antes (`payload`
    // como corpo, status do resultado). Com varias: em sequencia, com o mesmo
    // orcamento da porta de cron, e o corpo vira `{ok, contas, remaining}`.
    if (porta !== 'cron') {
      const pedidaCrua = parsedBody?.ad_account_id;
      let contas: string[];
      if (pedidaCrua !== undefined && pedidaCrua !== null) {
        const pedida = normalizarConta(pedidaCrua);
        if (!pedida) return json({ error: 'ad_account_id_invalido', detail: 'act_ + números' }, 400);
        contas = [pedida];
      } else {
        const { data: ativas, error: ativasErr } = await supabase
          .from('tenant_ad_accounts')
          .select('ad_account_id')
          .eq('tenant_id', tenantId)
          .is('disconnected_at', null)
          .order('connected_at', { ascending: true });
        if (ativasErr) {
          console.error(`[MetaAdsSync] erro lendo as contas ativas: code=${ativasErr.code ?? '?'}`);
          return json({ error: 'whitelist_read_failed' }, 500);
        }
        contas = (ativas ?? []).map((a: { ad_account_id: string }) => a.ad_account_id);
      }
      if (contas.length === 0) {
        console.error(`[MetaAdsSync] nenhuma conta ativa para tenant=${tenantId}`);
        return json({ error: 'meta_ad_account_missing' }, 400);
      }
      if (contas.length === 1) {
        const r = await sincronizarConta(tenantId, contas[0]);
        if (r.tipo === 'sync') return json(r.payload);
        return json(r.payload, r.tipo === 'guarda' ? 429 : r.status);
      }
      const inicioManual = Date.now();
      const resultados: Array<Record<string, unknown>> = [];
      let feitas = 0;
      for (const conta of contas) {
        if (feitas > 0 && Date.now() - inicioManual >= ORCAMENTO_CRON_MS) break;
        const r = await sincronizarConta(tenantId, conta);
        resultados.push({
          ad_account_id: conta,
          desfecho: r.tipo === 'sync' ? (r.ok ? 'sincronizado' : (r.parcial ? 'parcial' : 'falhou')) : (r.tipo === 'guarda' ? 'recusado_guarda' : 'falhou'),
          ...(r.tipo === 'recusa' ? { http: r.status } : {}),
          resultado: r.payload,
        });
        feitas++;
      }
      return json({
        ok: resultados.every((c) => c.desfecho === 'sincronizado' || c.desfecho === 'recusado_guarda'),
        contas: resultados,
        remaining: contas.slice(feitas),
      });
    }

    // PORTA 3 — LACO SEQUENCIAL, NUNCA PARALELO.
    // Cinco tenants em paralelo seriam ~100 chamadas a Graph num pico com UM
    // token de plataforma, e o rate limit da Meta e do app, nao do tenant — a
    // guarda de intervalo e por tenant (`.eq('tenant_id', ...)`) e nao veria isso.
    const inicio = Date.now();

    // W06: A FILA E DE CONTAS ATIVAS (`tenant_ad_accounts`, `disconnected_at is
    // null`), cada uma com a sua trava. Empresa com 2 contas aparece 2 vezes.
    const cutoffCron = new Date(Date.now() - JANELA_CRON_H * 3_600_000).toISOString();

    // e80 · O DIA DO CRON CONTA DESDE A ULTIMA RODADA DO CRON. Antes a fila usava
    // `meta_sync_last_attempt_at`, que a sync MANUAL tambem carimba: uma sync feita
    // depois das 07:00 de SP fazia a empresa pular a rodada das 03:00 seguinte
    // (a Cliente A, 23/11). Agora a fila exclui quem tem rodada `cron` em `meta_sync_runs`
    // dentro da janela de 20 h; a guarda de 15 min (qualquer origem) segue como estava.
    // service_role, de proposito sem filtro de empresa: a fila do cron e de todas as
    // empresas, e so sai desta leitura o par empresa+conta que ja rodou.
    // Se a leitura falhar, cai no criterio antigo (tentativa ha mais de 20 h): o
    // conservador, que nunca roda duas vezes no mesmo dia.
    const { data: rodadasCron, error: rodadasCronError } = await supabase
      .from('meta_sync_runs')
      .select('tenant_id, ad_account_id')
      .eq('triggered_by', 'cron')
      .gte('started_at', cutoffCron);
    if (rodadasCronError) {
      console.error(`[MetaAdsSync] cron: erro lendo as rodadas do cron, fila pelo criterio antigo: codigo=${rodadasCronError.code ?? '?'}`);
    }

    let filaQuery = supabase
      .from('tenant_ad_accounts')
      .select('tenant_id, ad_account_id, meta_sync_last_attempt_at, tenants!inner(deleted_at)')
      .is('disconnected_at', null)
      // W05: conta de empresa arquivada sai da fila (join interno).
      .is('tenants.deleted_at', null);
    if (rodadasCronError) {
      filaQuery = filaQuery.or(`meta_sync_last_attempt_at.is.null,meta_sync_last_attempt_at.lt.${cutoffCron}`);
    }
    // MAIS VELHO PRIMEIRO, NULOS NA FRENTE. E o que garante progresso mesmo se
    // o agendador chamar uma vez so: quem nunca sincronizou vai na frente de
    // quem sincronizou na semana passada, que vai na frente de quem rodou hoje.
    const { data: filaBruta, error: filaError } = await filaQuery
      .order('meta_sync_last_attempt_at', { ascending: true, nullsFirst: true });
    const jaRodaram = new Set((rodadasCron ?? []).map((r: { tenant_id: string; ad_account_id: string }) => `${r.tenant_id}|${r.ad_account_id}`));
    const fila = (filaBruta ?? []).filter((l: { tenant_id: string; ad_account_id: string }) => !jaRodaram.has(`${l.tenant_id}|${l.ad_account_id}`));

    if (filaError) {
      console.error(`[MetaAdsSync] cron: erro lendo a fila de elegiveis: codigo=${filaError.code ?? '?'}`);
      return json({ error: 'fila_read_failed', detail: `fila_leitura_falhou (codigo ${filaError.code ?? '?'})` }, 500);
    }

    const elegiveis = fila ?? [];
    const tenants: Array<Record<string, unknown>> = [];
    let processados = 0;

    console.log(`[MetaAdsSync] cron: ${elegiveis.length} elegivel(is), orcamento de ${ORCAMENTO_CRON_MS}ms`);

    for (const linha of elegiveis) {
      const decorrido = Date.now() - inicio;

      // CORTE ANTES DE INICIAR, NUNCA NO MEIO — nenhum tenant fica pela metade.
      // O `processados > 0` garante a primeira volta: sem ele, um orcamento mal
      // configurado devolveria `remaining` igual a fila e o cron nunca sairia do
      // lugar, o que e pior que estourar o tempo porque nao aparece como erro.
      if (processados > 0 && decorrido >= ORCAMENTO_CRON_MS) {
        console.log(`[MetaAdsSync] cron: orcamento atingido em ${decorrido}ms — ${elegiveis.length - processados} tenant(s) ficam para a proxima chamada`);
        break;
      }

      const tid = linha.tenant_id as string;
      const conta = linha.ad_account_id as string;
      const t0 = Date.now();

      try {
        const r = await sincronizarConta(tid, conta);

        if (r.tipo === 'guarda') {
          // NAO E FALHA (passo 5): outro disparador — a tela no claim, ou a
          // chamada anterior deste mesmo cron — acabou de sincronizar. Conta como
          // PROCESSADO de propósito: o tenant esta resolvido nesta rodada, e
          // deixa-lo em `remaining` faria o agendador voltar para tomar a mesma
          // recusa.
          tenants.push({ tenant_id: tid, ad_account_id: conta, desfecho: 'recusado_guarda', ms: Date.now() - t0 });
        } else if (r.tipo === 'recusa') {
          // Config ou permissao: para o cron isto E falha. `ad_account_not_allowed`
          // e conta apontada sem direito, e passar batido por isso foi o que
          // gravou 251 linhas do cliente errado em 27/08.
          tenants.push({
            tenant_id: tid,
            ad_account_id: conta,
            desfecho: 'falhou',
            motivo: r.payload.error,
            detail: r.payload.detail ?? null,
            http: r.status,
            ms: Date.now() - t0,
          });
        } else {
          tenants.push({
            tenant_id: tid,
            desfecho: r.ok ? 'sincronizado' : (r.parcial ? 'parcial' : 'falhou'),
            ok: r.ok,
            ad_account_id: r.payload.ad_account_id,
            campaigns_upserted: r.payload.campaigns_upserted,
            ads_upserted: r.payload.ads_upserted,
            windows: r.payload.windows,
            // OS WARNINGS SAO O "POR QUE" DE UM TENANT TER FALHADO, e e o que
            // faltou ler em 03/09: a function reportou `[ads] meta_error
            // http=500 code=1` e a resposta ficou sem leitor. Vao inteiros.
            ...(Array.isArray(r.payload.warnings) && r.payload.warnings.length > 0
              ? { warnings: r.payload.warnings }
              : {}),
            ms: Date.now() - t0,
          });
        }
      } catch (err) {
        // UM TENANT NAO DERRUBA OS OUTROS. Excecao aqui era o unico jeito de o
        // laco morrer no meio e levar consigo o retorno dos que ja rodaram.
        // W06: so o NOME do erro (a `message` pode citar URL com `access_token`).
        const nome = err instanceof Error ? err.name : 'erro_desconhecido';
        console.error(`[MetaAdsSync] cron: excecao no tenant ${tid}: excecao_no_tenant (${nome})`);
        tenants.push({ tenant_id: tid, ad_account_id: conta, desfecho: 'falhou', motivo: 'excecao', detail: `excecao_no_tenant (${nome})`, ms: Date.now() - t0 });
      }

      processados++;
    }

    const restantes = elegiveis.length - processados;
    const decorridoTotal = Date.now() - inicio;
    // GUARDA NAO DERRUBA O `ok` — so `falhou` e `parcial` derrubam. E a regra do
    // passo 5, e ela vale para o agregado do mesmo jeito que valia para o tenant
    // unico. `parcial` derruba porque o `ok` do proprio tenant ja caiu (B7.2).
    const okCron = !tenants.some((t) => t.desfecho === 'falhou' || t.desfecho === 'parcial');

    console.log(`[MetaAdsSync] cron fim: ok=${okCron} elegiveis=${elegiveis.length} processados=${processados} remaining=${restantes} decorrido=${decorridoTotal}ms`);

    return json({
      ok: okCron,
      porta: 'cron',
      elegiveis: elegiveis.length,
      processados,
      // O agendador chama de novo enquanto isto for > 0, e e o UNICO estado que
      // ele precisa entender. Nao ha cursor para ele guardar: a ordenacao da fila
      // mais a guarda de intervalo fazem as chamadas convergirem sozinhas.
      remaining: restantes,
      orcamento_ms: ORCAMENTO_CRON_MS,
      decorrido_ms: decorridoTotal,
      tenants,
    });

  } catch (error) {
    // W06: codigo fixo + nome do erro; nunca a `message` (log nem resposta).
    const nome = error instanceof Error ? error.name : 'erro_desconhecido';
    console.error(`[MetaAdsSync] erro nao tratado: erro_nao_tratado (${nome})`);
    return json({ error: 'erro_nao_tratado', nome }, 500);
  }
});