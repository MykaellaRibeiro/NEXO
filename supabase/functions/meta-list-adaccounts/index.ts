import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// ============================================================================
// META LIST ADACCOUNTS — a lista de contas de anuncio que a EQUIPE WOLF usa para
// conectar, trocar ou desconectar contas de uma empresa (W06, 09/11/2026).
// ============================================================================
// SEPARADA da meta-ads-sync de proposito: a sync nao lista contas, toca so as
// contas ATIVAS de `tenant_ad_accounts`. Aqui listar E o objetivo — e por isso
// esta function nao escreve NADA. Le a Meta e devolve, marcando `conectada` nas
// contas ja ativas na empresa do corpo.
//
// AUTENTICACAO: (1) `auth.getUser()` com client ANON; (2) `plataforma_age_em(null)`
// com o JWT DO CHAMADOR (equipe Wolf sem a conta de QA, 18/11). Antes era owner/admin da empresa e uma escolha so
// (409 depois da primeira); a W06 trocou para "so a Wolf, quando precisar":
// o token da plataforma enxerga a carteira inteira da agencia, e quem conecta
// conta e a Wolf (`connect_meta_ad_account`/`disconnect_meta_ad_account`).
// A service role key e REJEITADA explicitamente (o `verify_jwt` da plataforma
// a aceita como JWT valido).
//
// SERVICE_ROLE AQUI: so para ler as contas ja conectadas da empresa do corpo
// (`.eq('tenant_id', tenantId)`), DEPOIS do gate da Wolf. Bypassa RLS.
//
// TOKEN: so o `PLATFORM_META_ACCESS_TOKEN` (o proprio da empresa foi
// aposentado). Nunca vai para log nem para resposta; erro da Meta sai so com
// status, code, type e fbtrace (a `error.message` ecoa o que foi enviado).
//
// 403 GENERICO para nao autenticado e para quem nao e da Wolf.
// ============================================================================

const GRAPH_VERSION = 'v21.0';
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;

// PAGINACAO (urgente, 11/11): a carteira da Wolf passa de 100 contas e a conta de
// um cliente ficava fora da 1a pagina (logs de 10-11/11: sempre 100 contas,
// `truncated=true`, `paging.next` presente). Agora segue `paging.next` ate acabar,
// com teto de MAX_PAGINAS paginas de PAGE_LIMIT e de TETO_PAGINACAO_MS no total.
// `truncated: true` SO quando bate num teto (a lista pode estar cortada);
// fora disso `count` e o total que a Meta devolveu. Pagina seguinte que falha =
// mesmo erro da primeira (502): lista pela metade sem aviso seria pior.
// O endereco da proxima pagina (`paging.next`) NUNCA vai para log nem resposta,
// e so e seguido se for https://graph.facebook.com (o token vai no cabecalho).
const PAGE_LIMIT = 100;
const MAX_PAGINAS = 20;
const TETO_PAGINACAO_MS = 40_000;

/** `paging.next` so e seguido se for a propria Graph (o token vai junto). */
function proximaPagina(next: unknown): string | null | 'invalida' {
  if (typeof next !== 'string' || next === '') return null;
  try {
    const u = new URL(next);
    return u.protocol === 'https:' && u.hostname === 'graph.facebook.com' ? u.toString() : 'invalida';
  } catch {
    return 'invalida';
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });

  // Um corpo so para as duas recusas de porta. Ver o cabecalho.
  const forbidden = () => json({ error: 'forbidden' }, 403);

  if (req.method !== 'POST') {
    return json({ error: 'method_not_allowed' }, 405);
  }

  try {
    const authHeader = req.headers.get('authorization');
    const bearer = authHeader?.replace('Bearer ', '').trim();
    if (!bearer) {
      console.warn('[MetaListAdAccounts] sem Authorization');
      return forbidden();
    }

    // Rejeicao explicita da service key — ver o cabecalho.
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (serviceKey && bearer === serviceKey) {
      console.warn('[MetaListAdAccounts] chamada com service_role — recusada, esta function e do usuario logado');
      return forbidden();
    }

    const parsedBody = await req.json().catch(() => null);
    const tenantId = parsedBody?.tenant_id;
    if (!tenantId || typeof tenantId !== 'string') {
      return json({ error: 'tenant_id_missing' }, 400);
    }

    // (1) QUEM E. Client anon: o unico papel dele e validar o JWT do chamador.
    const anonClient = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
    );
    const { data: authData, error: authErr } = await anonClient.auth.getUser(bearer);
    const userId = authData?.user?.id;
    if (authErr || !userId) {
      console.warn('[MetaListAdAccounts] JWT invalido ou sem usuario');
      return forbidden();
    }

    // (2) W06 · SO A EQUIPE WOLF. A lista e a carteira inteira da agencia (o token
    // da plataforma enxerga as contas de todos os clientes), e conectar/trocar/
    // desconectar conta passou a ser so da Wolf. 18/11: `plataforma_age_em(null)`
    // (20261118220000) = equipe Wolf SEM a conta de QA — a lista e da agencia inteira,
    // nao de uma empresa de QA. Le `auth.uid()`, entao vai pelo client COM O JWT DO
    // CHAMADOR (no de service_role o uid seria nulo). Owner, admin, conta de QA: 403.
    const userClient = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: `Bearer ${bearer}` } },
      auth: { persistSession: false },
    });
    const { data: ehWolf, error: wolfErr } = await userClient.rpc('plataforma_age_em', { p_tenant_id: null });
    if (wolfErr || ehWolf !== true) {
      console.warn(`[MetaListAdAccounts] user=${userId} nao e da equipe Wolf${wolfErr ? ` (rpc: ${wolfErr.code ?? '?'})` : ''}`);
      return forbidden();
    }

    // Daqui para baixo o client BYPASSA RLS — so para ler as contas JA conectadas
    // DESTA empresa (`.eq('tenant_id', tenantId)`), para a tela marcar quais estao.
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    console.log(`[MetaListAdAccounts] user=${userId} tenant=${tenantId} graph=${GRAPH_VERSION}`);

    const { data: vinculos, error: vinculosErr } = await supabase
      .from('tenant_ad_accounts')
      .select('ad_account_id')
      .eq('tenant_id', tenantId)
      .is('disconnected_at', null);
    if (vinculosErr) {
      console.error(`[MetaListAdAccounts] erro lendo tenant_ad_accounts: code=${vinculosErr.code ?? '?'}`);
      return json({ error: 'whitelist_read_failed' }, 500);
    }
    const conectadas = new Set((vinculos ?? []).map((v: { ad_account_id: string }) => v.ad_account_id));

    // W06: sem a trava de "uma escolha so" (409 `account_locked`): a Wolf lista
    // quando precisar conectar, trocar ou conferir. Token SO da plataforma (o
    // proprio da empresa foi aposentado); nunca vai para log nem para resposta.
    const token = Deno.env.get('PLATFORM_META_ACCESS_TOKEN')?.trim();
    if (!token) {
      console.error(`[MetaListAdAccounts] sem token: PLATFORM_META_ACCESS_TOKEN ausente, tenant=${tenantId}`);
      return json({ error: 'meta_token_missing' }, 400);
    }
    const tokenOrigin = 'plataforma';

    // ---- Graph, pagina a pagina (ver PAGINACAO no topo) ------------------------
    const qs = new URLSearchParams({
      fields: 'id,name,account_status,currency',
      limit: String(PAGE_LIMIT),
    });
    let url: string | null = `${GRAPH_BASE}/me/adaccounts?${qs.toString()}`;
    const lidas: any[] = [];
    const vistos = new Set<string>();
    let paginas = 0;
    let corte: 'paginas' | 'tempo' | null = null;
    const fim = Date.now() + TETO_PAGINACAO_MS;

    while (url) {
      if (paginas >= MAX_PAGINAS) { corte = 'paginas'; break; }
      if (Date.now() >= fim) { corte = 'tempo'; break; }

      let status = 0;
      let raw = '';
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers: { 'Authorization': `Bearer ${token}` },
          signal: AbortSignal.timeout(Math.max(1, fim - Date.now())),
        });
        status = res.status;
        raw = await res.text();
      } catch (err) {
        // Teto de tempo no meio de uma pagina seguinte: lista cortada, com aviso.
        if (err instanceof Error && err.name === 'TimeoutError' && paginas > 0) { corte = 'tempo'; break; }
        // W06: so o nome do erro; a `message` do erro de rede cita a URL.
        console.error(`[MetaListAdAccounts] fetch_sem_resposta (${err instanceof Error ? err.name : 'erro_desconhecido'}) pagina=${paginas + 1}`);
        return json({ error: 'meta_unreachable' }, 502);
      }

      let body: any;
      let parseOk = true;
      try { body = JSON.parse(raw); } catch { body = raw; parseOk = false; }

      // ERRO DA META SANITIZADO (mesma disciplina do B4c): sobem so os campos que
      // identificam a falha. `message` da Meta ecoa o que foi enviado — e o que foi
      // enviado inclui o token. Corpo cru nunca.
      if (status !== 200) {
        const err = (body && typeof body === 'object') ? body.error : undefined;
        // W06: SEM o corpo no log (a `error.message` da Meta ecoa o que recebeu,
        // inclusive o token) — so status, code e type, como a meta-ads-sync.
        console.error(`[MetaListAdAccounts] pagina=${paginas + 1} status=${status} code=${err?.code ?? '?'} type=${err?.type ?? '?'}`);
        return json({
          error: 'meta_error',
          http_status: status,
          error_code: err?.code ?? null,
          error_type: err?.type ?? null,
          fbtrace_id: err?.fbtrace_id ?? null,
          detail: 'a Meta nao respondeu 200',
        }, 502);
      }

      // 200 sem `data` como array NAO e lista vazia: e resposta que nao da para
      // usar. Devolver `accounts: []` aqui faria o dropdown dizer "este cliente nao
      // tem conta" quando a verdade e "nao sabemos".
      if (!parseOk || !Array.isArray(body?.data)) {
        console.error(`[MetaListAdAccounts] pagina=${paginas + 1} 200 invalido: ${parseOk ? 'sem campo data como array' : 'nao parseia como JSON'}`);
        return json({ error: 'meta_resposta_invalida' }, 502);
      }

      paginas++;
      for (const a of body.data) {
        const id = typeof a?.id === 'string' ? a.id : null;
        if (id && vistos.has(id)) continue;
        if (id) vistos.add(id);
        lidas.push(a);
      }

      const proxima = proximaPagina(body?.paging?.next);
      if (proxima === 'invalida') {
        console.error(`[MetaListAdAccounts] pagina=${paginas} paging.next fora da Graph — nao seguido`);
        return json({ error: 'meta_resposta_invalida' }, 502);
      }
      url = proxima;
    }

    // O FILTRO POR `tenant_ad_accounts` QUE EXISTIA AQUI (B17 peca 2) FOI
    // REMOVIDO, nao desativado — a decisao de produto de 27/08 o deixou sem
    // nenhum caso em que rodasse. Ele so se aplicava ao tenant DESTRAVADO, e
    // tenant destravado e exatamente aquele para quem a lista precisa vir
    // INTEIRA: quem escolhe e a Wolf, na sessao assistida, na carteira completa.
    // Para o tenant travado a function ja devolveu 409 la em cima (:169-180),
    // sem chegar aqui. Deixar o codigo morto como "camada extra" seria pior que
    // nao ter: filtro que nunca roda parece protecao no code review e nao e.
    //
    // O QUE SEGURA O DADO DE TERCEIRO AGORA, e onde ler cada peca:
    //   * a lista completa so sai ANTES da primeira escolha, uma vez por tenant;
    //   * a escolha grava o vinculo e trava, na mesma transacao
    //     (`claim_meta_ad_account`, 20260827140000);
    //   * a sync recusa conta fora do vinculo (meta-ads-sync/index.ts:297-345),
    //     entao ver um id numa lista nunca vira dado sincronizado sozinho.
    // A ressalva de processo — e a condicao em que isso precisa ser refeito —
    // esta em 20260827140000:26-36.
    const accounts = lidas.map((a: any) => ({
      id: a?.id ?? null,
      name: a?.name ?? null,
      account_status: a?.account_status ?? null,
      currency: a?.currency ?? null,
      // W06: ja conectada (ativa) NESTA empresa?
      conectada: typeof a?.id === 'string' && conectadas.has(a.id),
    }));

    // `truncated` = "existem mais contas alem destas": so quando bateu num teto
    // (paginas ou tempo). O front ja diz que a lista pode estar cortada quando
    // vier `true` (MetaAdAccountModal.tsx).
    const truncated = corte !== null;
    console.log(`[MetaListAdAccounts] ${accounts.length} conta(s), paginas=${paginas}, origem=${tokenOrigin}, truncated=${truncated}${corte ? `, corte=${corte}` : ''}`);

    // `whitelist_empty` saiu do payload junto com o filtro: campo que so sabe
    // dizer `false` e contrato que mente por omissao. O front nao chegou a ler
    // (parseMetaAdAccountsPage, api.ts:174-195, valida `ok`/`accounts`/`count`/
    // `truncated` e ignora o resto), entao a remocao nao quebra a tela.
    return json({
      ok: true,
      accounts,
      count: accounts.length,
      token_origin: tokenOrigin,
      truncated,
    });
  } catch (err) {
    console.error(`[MetaListAdAccounts] erro_inesperado (${err instanceof Error ? err.name : 'erro_desconhecido'})`);
    return json({ error: 'internal_error' }, 500);
  }
});