// Envia para a Meta (dataset/pixel) os Purchase enfileirados por fechar_deal_nucleo (§8 258).
// Chamado por cron com `x-cron-secret` = META_CAPI_CRON_SECRET (mesma porta do send-queue-sweeper).
// O agendamento (cron) e outra migration; esta Edge NAO e publicada sem OK do tech lead.
//
// DAQUI PARA BAIXO RODA COM service_role (bypassa RLS): toda leitura e escrita filtra por
// tenant_id (e por id da linha nas escritas). O token vem so de meta_capi_token(tenant) e nunca
// e logado, gravado ou devolvido (a URL da Meta o carrega: ela tambem nunca e logada).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { TEMPO_LIMITE } from '../_shared/tempo-limite.ts';
import { montarCorpo, proximaTentativaEmMs, resumoDaResposta, urlDoEnvio } from '../_shared/meta-capi.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
};
const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

function segredoConfere(recebido: string, esperado: string): boolean {
  const enc = new TextEncoder();
  const a = enc.encode(recebido);
  const b = enc.encode(esperado);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const LOTE = 50;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const cronHeader = req.headers.get('x-cron-secret');
  if (cronHeader === null) return json({ error: 'Unauthorized' }, 401);
  const esperado = Deno.env.get('META_CAPI_CRON_SECRET')?.trim();
  if (!esperado) {
    console.error('[MetaCapi] chamada sem META_CAPI_CRON_SECRET configurado');
    return json({ error: 'cron_secret_nao_configurado' }, 503);
  }
  if (!segredoConfere(cronHeader.trim(), esperado)) return json({ error: 'Unauthorized' }, 401);

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const { data: fila, error } = await supabase
    .from('meta_capi_envios')
    .select('id, tenant_id, event_id, event_time, valor, moeda, ctwa_clid, ad_id, ph_hash, em_hash, external_id_hash, fn_hash, ln_hash, ct_hash, st_hash, order_id, itens, tentativas, tenants!inner(deleted_at)')
    .eq('status', 'pendente')
    .lte('proxima_tentativa_em', new Date().toISOString())
    .is('tenants.deleted_at', null)
    .order('proxima_tentativa_em', { ascending: true })
    .limit(LOTE);
  if (error) {
    console.error('[MetaCapi] erro lendo a fila:', error.code);
    return json({ error: 'leitura_da_fila' }, 500);
  }

  const resumoGeral = { enviados: 0, falhas: 0, adiados: 0 };
  const configs = new Map<string, { dataset_id: string; test_event_code: string | null; token: string } | null>();

  for (const item of fila ?? []) {
    const tenantId = item.tenant_id as string;

    if (!configs.has(tenantId)) {
      const { data: cfg } = await supabase
        .from('meta_capi_config')
        .select('dataset_id, test_event_code, ativo')
        .eq('tenant_id', tenantId)
        .maybeSingle();
      let c: { dataset_id: string; test_event_code: string | null; token: string } | null = null;
      if (cfg?.ativo) {
        const { data: token } = await supabase.rpc('meta_capi_token', { p_tenant_id: tenantId });
        if (typeof token === 'string' && token) {
          c = { dataset_id: cfg.dataset_id, test_event_code: cfg.test_event_code, token };
        }
      }
      configs.set(tenantId, c);
    }
    const cfg = configs.get(tenantId);

    const tentativas = (item.tentativas as number) + 1;
    let ok = false;
    let resumo = 'sem_config';
    if (cfg) {
      try {
        const resp = await fetch(urlDoEnvio(cfg.dataset_id, cfg.token), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(montarCorpo(item as never, { testEventCode: cfg.test_event_code })),
          signal: AbortSignal.timeout(TEMPO_LIMITE.envioMs),
        });
        const corpo = await resp.json().catch(() => null);
        ({ ok, resumo } = resumoDaResposta(resp.status, corpo));
      } catch (_e) {
        resumo = 'sem_resposta';
      }
    }

    if (ok) {
      await supabase.from('meta_capi_envios')
        .update({ status: 'enviado', tentativas, resposta_resumo: resumo, enviado_em: new Date().toISOString() })
        .eq('id', item.id).eq('tenant_id', tenantId);
      resumoGeral.enviados++;
      continue;
    }
    const recuo = proximaTentativaEmMs(tentativas);
    if (recuo === null) {
      await supabase.from('meta_capi_envios')
        .update({ status: 'falhou', tentativas, resposta_resumo: resumo })
        .eq('id', item.id).eq('tenant_id', tenantId);
      resumoGeral.falhas++;
    } else {
      await supabase.from('meta_capi_envios')
        .update({ tentativas, resposta_resumo: resumo, proxima_tentativa_em: new Date(Date.now() + recuo).toISOString() })
        .eq('id', item.id).eq('tenant_id', tenantId);
      resumoGeral.adiados++;
    }
    console.log('[MetaCapi] envio nao aceito', { tenant_id: tenantId, event_id: item.event_id, resumo });
  }

  return json(resumoGeral);
});
