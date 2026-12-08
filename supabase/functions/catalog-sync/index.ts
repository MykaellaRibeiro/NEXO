/**
 * catalog-sync · D28 (docs/05-BACKEND.md §5)
 *
 * Entradas:
 *   { mode: 'due' }                         cron (`x-cron-secret`) ou chave de serviço:
 *                                           `claim_due_catalog_sources(3)` e processa cada uma.
 *   { tenant_id, trigger: 'manual' }        owner ou admin da empresa: sincroniza agora.
 *   { tenant_id, trigger: 'test' }          owner ou admin: lê e devolve os 3 primeiros
 *                                           mapeados, SEM gravar nada (nem run).
 * Saída: { run_id, status, items_received, items_upserted?, items_deactivated?,
 *          items_ignored?, error_message?, sample?, ignored_rows?, warning_rows? }. Já rodando → 409 `conflict`.
 *
 * `format` da fonte: `json` (abaixo) ou `csv` = planilha modelo da Wolf (colunas
 * fixas codigo, nome, preco, categoria, descricao, ativo, foto; preço opcional; código
 * repetido derruba; `mapearCsv`). Daí em diante o caminho é o mesmo.
 *
 * Por empresa: GET na fonte (20 s, 10 MB) → `items_path` → `field_map` →
 * `apply_catalog_sync` (uma transação: upsert por (tenant_id, external_id),
 * desativa quem não veio, ABORTA antes de gravar se mais da metade dos ativos
 * ficaria inativa) → `finish_catalog_sync`. Lista vazia ou erro nunca desativam.
 *
 * `service_role` BYPASSA RLS a partir do client `admin`. A tranca é: `due` exige
 * a chave de serviço; `manual`/`test` exigem `resolveTenantContext` (membro do
 * `tenant_id` do corpo) + `has_tenant_role` owner/admin. Toda query e RPC leva o
 * `tenant_id` da fonte. O valor do cabeçalho de autenticação e a URL da fonte
 * nunca vão para log nem resposta.
 */
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveTenantContext, requireServiceRole, segredoConfere } from "../_shared/auth.ts";
import { baixarTexto, lerFonte, mapearCatalogo, mapearCsv, type FieldMap } from "./mapear.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

type Fonte = {
  tenant_id: string;
  source_url: string;
  auth_header_name: string | null;
  auth_header_value: string | null;
  items_path: string;
  field_map: FieldMap;
  format: 'json' | 'csv';
};

type Resultado = {
  status: 'ok' | 'error';
  items_received: number | null;
  items_upserted?: number;
  items_deactivated?: number;
  items_ignored?: number;
  error_message?: string;
};

async function lerEMapear(fonte: Fonte) {
  // CSV = planilha modelo (colunas fixas; items_path e field_map não se aplicam).
  if (fonte.format === 'csv') {
    const texto = await baixarTexto(fonte.source_url, fonte.auth_header_name, fonte.auth_header_value, undefined, 'text/csv, text/plain;q=0.9, */*;q=0.1');
    if (!texto.ok) return { ok: false as const, mensagem: texto.mensagem, httpStatus: texto.httpStatus, recebidos: null };
    const mapa = mapearCsv(texto.texto);
    if (!mapa.ok) return { ok: false as const, mensagem: mapa.mensagem, httpStatus: texto.httpStatus, recebidos: null };
    return { ...mapa, httpStatus: texto.httpStatus };
  }
  const lido = await lerFonte(fonte.source_url, fonte.auth_header_name, fonte.auth_header_value);
  if (!lido.ok) return { ok: false as const, mensagem: lido.mensagem, httpStatus: lido.httpStatus, recebidos: null };
  const mapa = mapearCatalogo(lido.json, fonte.items_path ?? '', fonte.field_map ?? {});
  if (!mapa.ok) return { ok: false as const, mensagem: mapa.mensagem, httpStatus: lido.httpStatus, recebidos: null };
  return { ...mapa, httpStatus: lido.httpStatus };
}

async function sincronizar(admin: SupabaseClient, fonte: Fonte, runId: string): Promise<Resultado> {
  const tenantId = fonte.tenant_id;
  const fechar = (status: 'ok' | 'error', erro: string | null, http: number | null, rec: number | null, up: number | null, des: number | null) =>
    admin.rpc('finish_catalog_sync', {
      p_tenant_id: tenantId, p_run_id: runId, p_status: status, p_error: erro,
      p_http_status: http, p_received: rec, p_upserted: up, p_deactivated: des,
    });

  const lido = await lerEMapear(fonte);
  if (!lido.ok) {
    const { error } = await fechar('error', lido.mensagem, lido.httpStatus, null, 0, 0);
    if (error) console.error(`[catalog-sync] finish (erro de leitura) falhou: ${error.code}`);
    return { status: 'error', items_received: null, error_message: lido.mensagem };
  }

  const { data, error } = await admin.rpc('apply_catalog_sync', { p_tenant_id: tenantId, p_items: lido.itens });
  if (error) {
    const guarda = error.message === 'guarda_desativacao';
    const mensagem = guarda ? (error.details ?? 'Nada foi alterado.') : 'Não conseguimos gravar os produtos. Nada foi alterado.';
    console.error(`[catalog-sync] apply_catalog_sync recusou: ${error.message}${guarda ? ` (${error.hint})` : ` code=${error.code}`}`);
    const { error: fErr } = await fechar('error', mensagem, lido.httpStatus, lido.recebidos, 0, 0);
    if (fErr) console.error(`[catalog-sync] finish (erro de gravação) falhou: ${fErr.code}`);
    return { status: 'error', items_received: lido.recebidos, error_message: mensagem };
  }

  const r = data as { upserted: number; deactivated: number };
  const { error: fErr } = await fechar('ok', null, lido.httpStatus, lido.recebidos, r.upserted, r.deactivated);
  if (fErr) console.error(`[catalog-sync] finish (ok) falhou: ${fErr.code}`);
  return {
    status: 'ok', items_received: lido.recebidos, items_upserted: r.upserted,
    items_deactivated: r.deactivated, items_ignored: lido.ignorados,
  };
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  const inicio = Date.now();
  let tenantLog: string | null = null;
  let runLog: string | null = null;
  const json = (payload: Record<string, unknown>, status: number, outcome: string) => {
    console.log(JSON.stringify({ fn: 'catalog-sync', tenant_id: tenantLog, run_id: runLog, ms: Date.now() - inicio, outcome }));
    return new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  };

  try {
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    // ---- cron: segredo próprio do cron (x-cron-secret) ou chave de serviço ----
    // D29: o cron `catalog_sync_tick` lê o segredo do Vault e manda em
    // `x-cron-secret`; aqui ele confere contra `CATALOG_SYNC_CRON_SECRET` em
    // tempo constante. A porta só DISPARA a rodada: quem escolhe as fontes é o claim.
    if (body?.mode === 'due') {
      const cronHeader = req.headers.get('x-cron-secret');
      if (cronHeader !== null) {
        const esperado = Deno.env.get('CATALOG_SYNC_CRON_SECRET')?.trim();
        if (!esperado) return json({ error: 'cron_secret_nao_configurado' }, 503, 'cron_sem_secret');
        if (!segredoConfere(cronHeader.trim(), esperado)) return json({ error: 'Unauthorized' }, 401, 'cron_secret_invalido');
      } else {
        const negado = requireServiceRole(req, corsHeaders);
        if (negado) return negado;
      }
      const { data: fontes, error } = await admin.rpc('claim_due_catalog_sources', { p_limit: 3 });
      if (error) {
        console.error(`[catalog-sync] claim falhou: ${error.code}`);
        return json({ error: 'claim_failed' }, 500, 'claim_failed');
      }
      const resultados: Record<string, unknown>[] = [];
      for (const fonte of (fontes ?? []) as Fonte[]) {
        const { data: run } = await admin.from('catalog_sync_runs').select('id')
          .eq('tenant_id', fonte.tenant_id).eq('status', 'running')
          .order('started_at', { ascending: false }).limit(1).maybeSingle();
        if (!run) { resultados.push({ tenant_id: fonte.tenant_id, status: 'error', error_message: 'run_nao_encontrado' }); continue; }
        resultados.push({ tenant_id: fonte.tenant_id, run_id: run.id, ...(await sincronizar(admin, fonte, run.id)) });
      }
      return json({ processed: resultados.length, results: resultados }, 200, 'due');
    }

    // ---- manual / test: owner ou admin da empresa do corpo ----------------
    const { ctx, response } = await resolveTenantContext(req, body, corsHeaders, '[catalog-sync]');
    if (!ctx) return response;
    tenantLog = ctx.tenantId;

    const { data: pode, error: papelErr } = await admin.rpc('has_tenant_role', {
      _tenant_id: ctx.tenantId, _roles: ['owner', 'admin'], _user_id: ctx.userId,
    });
    if (papelErr) return json({ error: 'role_lookup_failed' }, 500, 'role_lookup_failed');
    if (pode !== true) return json({ error: 'forbidden' }, 403, 'forbidden');

    const trigger = body?.trigger;
    if (trigger !== 'manual' && trigger !== 'test') return json({ error: 'invalid_input' }, 400, 'invalid_input');

    const { data: fonte, error: fonteErr } = await admin.from('catalog_sources')
      .select('tenant_id, source_url, auth_header_name, auth_header_value, items_path, field_map, format')
      .eq('tenant_id', ctx.tenantId).maybeSingle();
    if (fonteErr) return json({ error: 'source_lookup_failed' }, 500, 'source_lookup_failed');
    if (!fonte) return json({ error: 'sem_fonte', message: 'O catálogo ainda não foi configurado.' }, 404, 'sem_fonte');

    if (trigger === 'test') {
      const lido = await lerEMapear(fonte as Fonte);
      if (!lido.ok) return json({ run_id: null, status: 'error', items_received: null, error_message: lido.mensagem }, 200, 'test_error');
      const sample = lido.itens.slice(0, 3).map(({ raw: _raw, ...resto }) => resto);
      // CSV: as ignoradas com o número da linha na planilha (até 50; o total vai em items_ignored).
      const ignored_rows = lido.linhasIgnoradas?.slice(0, 50);
      // CSV: linhas que ENTRAM mas com aviso (foto inválida → sem foto), até 50.
      const warning_rows = lido.avisos?.slice(0, 50);
      return json({
        run_id: null, status: 'ok', items_received: lido.recebidos, items_ignored: lido.ignorados, sample,
        ...(ignored_rows ? { ignored_rows } : {}), ...(warning_rows ? { warning_rows } : {}),
      }, 200, 'test_ok');
    }

    // manual: libera travada, abre o run (o índice único barra o segundo) e marca a fonte.
    await admin.rpc('release_stale_catalog_syncs', { p_tenant_id: ctx.tenantId });
    const { data: run, error: runErr } = await admin.from('catalog_sync_runs')
      .insert({ tenant_id: ctx.tenantId, triggered_by: 'manual' }).select('id').single();
    if (runErr?.code === '23505') return json({ error: 'conflict', message: 'Já tem uma sincronização rodando.' }, 409, 'conflict');
    if (runErr || !run) return json({ error: 'run_failed' }, 500, 'run_failed');
    runLog = run.id;
    await admin.from('catalog_sources').update({ last_sync_status: 'running' }).eq('tenant_id', ctx.tenantId);

    const resultado = await sincronizar(admin, fonte as Fonte, run.id);
    return json({ run_id: run.id, ...resultado }, 200, `manual_${resultado.status}`);
  } catch (e) {
    console.error('[catalog-sync] exceção:', e instanceof Error ? e.name : 'erro');
    return json({ error: 'internal_error' }, 500, 'exception');
  }
});
