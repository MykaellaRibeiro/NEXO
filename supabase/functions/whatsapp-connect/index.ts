import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveTenantContext } from "../_shared/auth.ts";
import {
  conferirWebhook, corpoRestauracaoWebhook, FalhaConexao as Falha, finalDoNumero, formatosDoNumero, instanciaExata, mesmoServidor, nomeInstancia,
  numeroDoJid, prepararConexao,
} from "../_shared/evolution-connect.ts";
import { gerarSegredoWebhook, registrarWebhookEvolution } from "../_shared/evolution-webhook.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

/**
 * CONECTAR O WHATSAPP (EVOLUTION) PELA TELA — contrato em docs/05-BACKEND.md:222.
 *
 * Acoes: `start {instance_name?}`, `status {com_qr?}`, `pairing_code {phone, formato?}`, `disconnect`.
 * `instance_name` so vale para quem ainda nao tem instancia: vira `<8 do tenant>-<slug>`
 * e `instance_name_in_use` (409) se outro tenant ja o tiver. `status` com
 * `com_qr: false` nunca recria nem grava no banco; QR-3: confere o webhook da
 * instancia e, se faltar ou estiver errado (regra de `conferirWebhook`), registra
 * de novo na Evolution (`webhook_corrigido: true`).
 * Quem (AT-1): `start`, `pairing_code` e `status` — owner, admin ou agent do tenant;
 * `disconnect` — so owner/admin (agent: 403 `forbidden`); viewer: 403. Com JWT de
 * usuario. O agent NAO troca o provedor: com outro canal ja configurado (Z-API ou
 * Cloud API com credencial), `start` e `pairing_code` dao `provider_change_forbidden` (403).
 *
 * Grava nas colunas que a tela manual (ApiSettings) e o
 * `evolution-setup-webhook` ja usam — `whatsapp_provider`, `evolution_base_url`,
 * `evolution_instance_name`, `evolution_api_key`. O estado da conexao e lido ao
 * vivo da Evolution a cada chamada e, desde a D17, o `status` devolvido tambem
 * vai para `nina_settings.whatsapp_connection_status` (`responder`).
 *
 * QUEM JA TEM CONFIGURACAO MANUAL COMPLETA (provider `evolution` + os 3 campos)
 * reaproveita a propria instancia: nada e criado e nada muda no banco enquanto a
 * instancia existir. Se ela sumiu do servidor da plataforma (404), e recriada com
 * o MESMO nome e so o `evolution_api_key` (token da instancia nova) e regravado.
 * Instancia de servidor de fora nao e recriada: nao temos a chave global de la.
 *
 * ORDEM (QR-1b): instancia -> webhook -> banco (`prepararConexao`). O webhook e
 * registrado com a configuracao EM MEMORIA pelo mesmo miolo do
 * `evolution-setup-webhook` (`_shared/evolution-webhook.ts`: mesmo corpo,
 * `x-nexo-secret`, conferencia por `webhook/find`). So depois dele confirmado
 * `nina_settings` e gravado, num UPDATE so. Webhook falhou: nada e gravado e a
 * instancia criada nesta chamada e apagada.
 *
 * `service_role` BYPASSA RLS a partir do client `admin`. A tranca de tenant e o
 * `ctx.tenantId` provado pelo `resolveTenantContext` + `has_tenant_role`, e TODA
 * leitura/escrita abaixo leva `.eq('tenant_id', ctx.tenantId)`.
 *
 * NADA DE CREDENCIAL SAI DAQUI: a chave global e o token da instancia nao vao no
 * retorno nem no log. O numero conectado inteiro (`phone`, E.164 sem `+`) vai so
 * no retorno, para quem passou na checagem de papel; no log, so o final.
 */

const ACOES = new Set(['start', 'status', 'pairing_code', 'disconnect']);
// `connectionState` da Evolution: open -> connected, connecting, close -> disconnected.
const ESTADOS_DA_EVOLUTION = new Set(['open', 'connecting', 'close']);
// Os unicos valores que vao para `whatsapp_connection_status`.
const STATUS_GRAVAVEIS = new Set(['disconnected', 'connecting', 'connected']);

class EvolutionFora extends Error {}

// `Deno.serve` (e nao o `serve` do std@0.168): o teste do caminho completo
// (index.test.ts) troca `Deno.serve` para pegar o handler, como no extract-playbook.
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  const json = (payload: Record<string, unknown>, status = 200) =>
    new Response(JSON.stringify(payload), {
      status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  try {
    const body = await req.json().catch(() => null);
    const acao = body?.action;
    if (typeof acao !== 'string' || !ACOES.has(acao)) return json({ error: 'invalid_input' }, 400);

    const { ctx, response } = await resolveTenantContext(req, body, corsHeaders, '[whatsapp-connect]');
    if (!ctx) return response;

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    // Daqui para baixo BYPASSA RLS.
    const admin = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    // AT-1: quem conecta (start, pairing_code, status) e owner, admin ou agent do
    // tenant; viewer nao. Desconectar e trocar o provedor: so owner/admin.
    const { data: pode, error: papelErr } = await admin.rpc('has_tenant_role', {
      _tenant_id: ctx.tenantId, _roles: ['owner', 'admin', 'agent'], _user_id: ctx.userId,
    });
    if (papelErr || pode !== true) {
      console.warn(`[whatsapp-connect] user=${ctx.userId} sem papel para conectar em tenant=${ctx.tenantId}`);
      return json({ error: 'forbidden' }, 403);
    }
    const { data: ehDono, error: donoPapelErr } = await admin.rpc('has_tenant_role', {
      _tenant_id: ctx.tenantId, _roles: ['owner', 'admin'], _user_id: ctx.userId,
    });
    if (donoPapelErr) {
      console.error(`[whatsapp-connect] erro conferindo papel: ${JSON.stringify(donoPapelErr)}`);
      return json({ error: 'forbidden' }, 403);
    }
    if (acao === 'disconnect' && ehDono !== true) {
      console.warn(`[whatsapp-connect] agent ${ctx.userId} tentou desconectar em tenant=${ctx.tenantId}`);
      return json({ error: 'forbidden' }, 403);
    }

    const plataforma = (Deno.env.get('EVOLUTION_BASE_URL') ?? '').replace(/\/+$/, '');
    const chaveGlobal = Deno.env.get('EVOLUTION_GLOBAL_API_KEY') ?? '';
    if (!plataforma || !chaveGlobal) {
      console.error('[whatsapp-connect] secrets EVOLUTION_BASE_URL/EVOLUTION_GLOBAL_API_KEY ausentes');
      return json({ error: 'evolution_unavailable' }, 503);
    }

    const { data: s, error: sErr } = await admin
      .from('nina_settings')
      .select('whatsapp_provider, evolution_base_url, evolution_instance_name, evolution_api_key, evolution_webhook_secret, zapi_instance_id, tem_zapi_token, whatsapp_phone_number_id, tem_whatsapp_access_token')
      .eq('tenant_id', ctx.tenantId)
      .maybeSingle();
    if (sErr) {
      console.error(`[whatsapp-connect] erro lendo nina_settings: ${JSON.stringify(sErr)}`);
      return json({ error: 'settings_lookup_failed' }, 500);
    }
    if (!s) return json({ error: 'settings_not_found' }, 404);

    // H06b/AT-1: o agent so conecta Evolution. Outro canal com credencial
    // gravada (Z-API, Cloud API) -> `start`/`pairing_code` gravariam provider
    // 'evolution' por cima dele: recusado, nada criado nem gravado.
    const outroCanal = (s.whatsapp_provider === 'zapi' && Boolean(s.zapi_instance_id) && s.tem_zapi_token === true)
      || (s.whatsapp_provider === 'cloud_api' && Boolean(s.whatsapp_phone_number_id) && s.tem_whatsapp_access_token === true);
    if (ehDono !== true && outroCanal && (acao === 'start' || acao === 'pairing_code')) {
      console.warn(`[whatsapp-connect] agent ${ctx.userId} tentou trocar o provedor ${s.whatsapp_provider} em tenant=${ctx.tenantId}`);
      return json({ error: 'provider_change_forbidden' }, 403);
    }

    // Configuracao manual completa -> reaproveita a instancia do tenant.
    const manual = s.whatsapp_provider === 'evolution'
      && Boolean(s.evolution_base_url) && Boolean(s.evolution_instance_name) && Boolean(s.evolution_api_key);
    let base: string, instancia: string;
    if (manual) {
      base = String(s.evolution_base_url).replace(/\/+$/, '');
      instancia = String(s.evolution_instance_name);
    } else {
      // "Nome da conexao" escolhido na tela (so no `start`); sem ele, o nome da empresa.
      let escolhido = acao === 'start' && typeof body?.instance_name === 'string' ? body.instance_name.trim() : '';
      if (!escolhido) {
        const { data: t } = await admin.from('tenants').select('name').eq('id', ctx.tenantId).maybeSingle();
        escolhido = t?.name ?? '';
      }
      base = plataforma;
      instancia = nomeInstancia(escolhido, ctx.tenantId);

      // O indice `nina_settings_evolution_instance_name_uniq` recusaria no UPDATE;
      // conferido antes para devolver erro claro sem criar nada no servidor.
      const { data: dono, error: donoErr } = await admin
        .from('nina_settings').select('tenant_id')
        .eq('evolution_instance_name', instancia).neq('tenant_id', ctx.tenantId).limit(1);
      if (donoErr) {
        console.error(`[whatsapp-connect] erro conferindo nome: ${JSON.stringify(donoErr)}`);
        return json({ error: 'settings_lookup_failed' }, 500);
      }
      if (dono && dono.length > 0) {
        console.warn(`[whatsapp-connect] nome ${instancia} ja usado por outro tenant (pedido de tenant=${ctx.tenantId})`);
        return json({ error: 'instance_name_in_use' }, 409);
      }
    }
    const naPlataforma = mesmoServidor(base, plataforma);
    // No servidor da plataforma a chave global opera qualquer instancia; fora
    // dele, so o token que o cliente colou.
    const chave = naPlataforma ? chaveGlobal : String(s.evolution_api_key ?? '');
    const nome = encodeURIComponent(instancia);

    // Resposta da Evolution NUNCA e logada nem repassada crua: `fetchInstances`
    // traz o token da instancia e `webhook/*` traz o segredo.
    const evo = async (metodo: string, caminho: string, corpo?: unknown, apiKey = chave) => {
      let res: Response;
      try {
        res = await fetch(`${base}${caminho}`, {
          method: metodo,
          headers: { apikey: apiKey, 'Content-Type': 'application/json' },
          body: corpo === undefined ? undefined : JSON.stringify(corpo),
          signal: AbortSignal.timeout(20_000),
        });
      } catch {
        throw new EvolutionFora();
      }
      if (res.status >= 500) throw new EvolutionFora();
      if (res.status === 401 || res.status === 403) throw new Falha('evolution_unauthorized', 502);
      return { status: res.status, dados: await res.json().catch(() => null) };
    };

    // Codex D17-back: so os 3 estados conhecidos da Evolution seguem. Qualquer
    // outro (ou corpo sem estado) e INDETERMINADO: falha antes de qualquer
    // escrita, e o `whatsapp_connection_status` gravado fica como estava.
    const estado = async (): Promise<string> => {
      const r = await evo('GET', `/instance/connectionState/${nome}`);
      if (r.status === 404) return 'inexistente';
      const st = r.dados?.instance?.state ?? r.dados?.state;
      if (typeof st === 'string' && ESTADOS_DA_EVOLUTION.has(st)) return st;
      console.warn(`[whatsapp-connect] estado desconhecido tenant=${ctx.tenantId} http=${r.status} tipo=${typeof st}: nada gravado`);
      throw new Falha('estado_indeterminado', 502);
    };

    // So a instancia com o nome EXATO; sem ela, falha fechado (nunca `lista[0]`).
    const daInstancia = async () => {
      const r = await evo('GET', `/instance/fetchInstances?instanceName=${nome}`);
      const i = instanciaExata<{ name?: unknown; ownerJid?: unknown; token?: unknown }>(r.dados, instancia);
      if (!i) {
        console.warn(`[whatsapp-connect] fetchInstances sem nome exato tenant=${ctx.tenantId} nome=${instancia}`);
        throw new Falha('instance_not_found', 404);
      }
      return {
        final: finalDoNumero(i.ownerJid),
        numero: numeroDoJid(i.ownerJid),
        token: typeof i.token === 'string' ? i.token : null,
      };
    };

    const qr = async (): Promise<string | null> => {
      const r = await evo('GET', `/instance/connect/${nome}`);
      return typeof r.dados?.base64 === 'string' ? r.dados.base64 : null;
    };

    // Segredo do webhook: o gravado, ou um novo EM MEMORIA (vai no mesmo UPDATE).
    const segredoGravado = String(s.evolution_webhook_secret ?? '').trim();
    const segredo = segredoGravado || gerarSegredoWebhook();
    const webhookUrl = `${supabaseUrl}/functions/v1/evolution-webhook`;
    // Mesma chave do `registrarWebhook`: o token da instancia.
    const chaveDaInstancia = (token: string | null) => token ?? String(s.evolution_api_key ?? '');

    // Instancia + webhook + banco, nessa ordem (`prepararConexao`).
    const garantir = (webhookSempre: boolean) => prepararConexao({
      manual, podeCriar: naPlataforma, segredoNovo: !segredoGravado, webhookSempre,
      estado,
      criar: async () => {
        const r = await evo('POST', '/instance/create', {
          instanceName: instancia, integration: 'WHATSAPP-BAILEYS', qrcode: false,
        });
        if (r.status >= 300) {
          console.error(`[whatsapp-connect] create HTTP ${r.status} tenant=${ctx.tenantId}`);
          throw new Falha('instance_create_failed', 502);
        }
        console.log(`[whatsapp-connect] instancia ${manual ? 'RECRIADA' : 'criada'} tenant=${ctx.tenantId} nome=${instancia}`);
        return typeof r.dados?.hash === 'string' ? r.dados.hash : (r.dados?.hash?.apikey ?? null);
      },
      tokenDoServidor: async () => (await daInstancia()).token,
      // QR-1c: a instancia manual com o nome EXATO, antes de qualquer escrita.
      conferirExata: async () => { await daInstancia(); },
      // O objeto devolvido traz o segredo de antes: fica so em memoria, nunca no log.
      lerWebhook: async (token) => {
        const r = await evo('GET', `/webhook/find/${nome}`, undefined, chaveDaInstancia(token));
        if (r.status >= 300) {
          console.error(`[whatsapp-connect] webhook/find HTTP ${r.status} tenant=${ctx.tenantId}: sem o webhook de antes, nada tocado`);
          throw new Falha('webhook_set_failed', 502);
        }
        return r.dados;
      },
      restaurarWebhook: async (token, anterior) => {
        try {
          const r = await evo('POST', `/webhook/set/${nome}`, corpoRestauracaoWebhook(anterior, webhookUrl), chaveDaInstancia(token));
          if (r.status >= 300) throw new Error(`HTTP ${r.status}`);
          console.warn(`[whatsapp-connect] webhook de antes RESTAURADO tenant=${ctx.tenantId} nome=${instancia}`);
        } catch (e) {
          console.error(
            `[whatsapp-connect] webhook de antes NAO restaurado tenant=${ctx.tenantId} nome=${instancia} ` +
            `(${e instanceof Error ? e.message : 'erro'}): a instancia pode estar com segredo que o banco nao tem`,
          );
          throw e;
        }
      },
      registrarWebhook: async (token) => {
        let r;
        try {
          r = await registrarWebhookEvolution({
            base, instancia, apiKey: chaveDaInstancia(token), segredo,
            webhookUrl,
            log: `[whatsapp-connect] tenant=${ctx.tenantId}`,
          });
        } catch {
          throw new EvolutionFora();
        }
        if (!r.ok) {
          console.error(`[whatsapp-connect] webhook nao registrado tenant=${ctx.tenantId} erro=${r.error}: nada gravado`);
          throw new Falha(r.error, r.error === 'instance_not_found' ? 404 : 502);
        }
      },
      gravar: async (token) => {
        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (!manual) Object.assign(patch, { whatsapp_provider: 'evolution', evolution_base_url: base, evolution_instance_name: instancia });
        if (token) patch.evolution_api_key = token;
        if (!segredoGravado) patch.evolution_webhook_secret = segredo;
        // `.select('id')`: sem lista o PostgREST devolveria a linha com as credenciais.
        const { data: gravado, error: upErr } = await admin
          .from('nina_settings').update(patch).eq('tenant_id', ctx.tenantId).select('id').single();
        if (upErr?.code === '23505') throw new Falha('instance_name_in_use', 409);
        if (upErr || !gravado) {
          console.error(`[whatsapp-connect] falha gravando nina_settings: ${JSON.stringify(upErr)}`);
          throw new Falha('settings_write_failed', 500);
        }
      },
      apagar: async () => {
        try {
          const r = await evo('DELETE', `/instance/delete/${nome}`);
          console.warn(`[whatsapp-connect] instancia criada nesta chamada APAGADA tenant=${ctx.tenantId} nome=${instancia} http=${r.status}`);
        } catch {
          // Banco nao aponta para ela (nada foi gravado): fica orfa no servidor, nao ligada a tenant.
          console.error(`[whatsapp-connect] instancia criada nesta chamada NAO apagada tenant=${ctx.tenantId} nome=${instancia}`);
        }
      },
    });

    // Codex D17-back: `open` sem numero E.164 valido no `ownerJid` NAO vira
    // `connected` — sem numero o indice unico nao protege contra duas empresas.
    const conectado = async () => {
      const i = await daInstancia();
      if (!i.numero) {
        console.warn(`[whatsapp-connect] open sem numero valido no ownerJid tenant=${ctx.tenantId}: nada gravado`);
        throw new Falha('numero_indisponivel', 502);
      }
      return { status: 'connected', phone: i.numero, phone_final: i.final };
    };

    // D17: o `status` devolvido e o gravado em `whatsapp_connection_status` sao o
    // MESMO valor (uma fonte so). So passa por aqui resposta em que a Evolution
    // foi consultada; os atalhos sem configuracao (`!manual`) nao gravam nada.
    const gravarStatus = (patch: Record<string, unknown>) =>
      admin.from('nina_settings').update(patch).eq('tenant_id', ctx.tenantId);
    const responder = async (corpo: { status: string } & Record<string, unknown>) => {
      if (!STATUS_GRAVAVEIS.has(corpo.status)) throw new Falha('estado_indeterminado', 502);
      const patch: Record<string, unknown> = { whatsapp_connection_status: corpo.status };
      if (corpo.status === 'connected' && typeof corpo.phone === 'string') patch.whatsapp_number = corpo.phone;
      const { error } = await gravarStatus(patch);
      // D17 item 2: o unico 23505 possivel aqui e o `nina_settings_whatsapp_number_conectado_key`
      // — o numero ja esta conectado em OUTRO tenant. Desconecta este para o
      // mesmo numero nao receber mensagem em duas empresas.
      if (error?.code === '23505') {
        console.warn(`[whatsapp-connect] number_in_use tenant=${ctx.tenantId}: logout`);
        await evo('DELETE', `/instance/logout/${nome}`);
        const { error: e2 } = await gravarStatus({ whatsapp_connection_status: 'disconnected' });
        if (e2) console.error(`[whatsapp-connect] status disconnected NAO gravado apos number_in_use tenant=${ctx.tenantId} codigo=${e2.code}`);
        throw new Falha('number_in_use', 409);
      }
      if (error) {
        console.error(`[whatsapp-connect] status NAO gravado tenant=${ctx.tenantId} codigo=${error.code}`);
        throw new Falha('settings_write_failed', 500);
      }
      return json(corpo);
    };

    // QR-3 · o webhook da instancia se corrige sozinho. So no `status` sem QR
    // (abertura da tela, consultas fora da janela do QR), nunca no polling do QR.
    // ESCREVE SO NA EVOLUTION (um `webhook/set`, tudo no mesmo corpo), NUNCA no
    // banco: usa o segredo JA GRAVADO. Regra de `conferirWebhook`: corrige vazio,
    // desligado ou o nosso com segredo/evento/base64 errado; outro destino e sem
    // segredo so alertam. Qualquer falha aqui NAO derruba o status.
    const verificarWebhook = async (): Promise<Record<string, unknown>> => {
      try {
        const f = await evo('GET', `/webhook/find/${nome}`, undefined, chaveDaInstancia(null));
        if (f.status >= 300) {
          console.warn(`[whatsapp-connect] webhook/find HTTP ${f.status} tenant=${ctx.tenantId}: webhook nao verificado`);
          return { webhook_verificado: false };
        }
        const c = conferirWebhook(f.dados, { url: webhookUrl, segredo: segredoGravado });
        if (c.certo) return { webhook_verificado: true, webhook_corrigido: false };
        if (!c.podeCorrigir) {
          console.warn(`[whatsapp-connect] webhook NAO corrigido tenant=${ctx.tenantId} nome=${instancia} alerta=${c.alerta} divergencias=${c.divergencias.join(',')}`);
          return { webhook_verificado: true, webhook_corrigido: false, webhook_alerta: c.alerta };
        }
        let r: Awaited<ReturnType<typeof registrarWebhookEvolution>>;
        try {
          r = await registrarWebhookEvolution({
            base, instancia, apiKey: chaveDaInstancia(null), segredo: segredoGravado, webhookUrl,
            log: `[whatsapp-connect] tenant=${ctx.tenantId}`,
          });
        } catch {
          // Timeout (20 s por fetch) ou servidor fora no meio da correcao.
          console.error(`[whatsapp-connect] webhook NAO corrigido tenant=${ctx.tenantId} erro=evolution_unavailable (timeout ou fora)`);
          return { webhook_verificado: true, webhook_corrigido: false, webhook_erro: 'evolution_unavailable' };
        }
        if (!r.ok) {
          // Releitura divergente: os NOMES do que nao gravou, nunca `corrigido: true`.
          const divergiu = r.divergencias?.length ? r.divergencias : null;
          console.error(`[whatsapp-connect] webhook NAO corrigido tenant=${ctx.tenantId} erro=${r.error}${divergiu ? ` divergencias=${divergiu.join(',')}` : ''}`);
          return divergiu
            ? { webhook_verificado: true, webhook_corrigido: false, webhook_erro: 'releitura_divergente', webhook_motivos: divergiu }
            : { webhook_verificado: true, webhook_corrigido: false, webhook_erro: r.error };
        }
        console.warn(`[whatsapp-connect] webhook CORRIGIDO tenant=${ctx.tenantId} nome=${instancia} divergencias=${c.divergencias.join(',')}`);
        return { webhook_verificado: true, webhook_corrigido: true, webhook_motivos: c.divergencias };
      } catch (e) {
        console.error(`[whatsapp-connect] verificacao do webhook falhou tenant=${ctx.tenantId}: ${e instanceof Falha ? e.codigo : 'evolution_fora_ou_erro'}`);
        return { webhook_verificado: false };
      }
    };

    console.log(`[whatsapp-connect] acao=${acao} tenant=${ctx.tenantId} manual=${manual} plataforma=${naPlataforma}`);

    if (acao === 'start') {
      const { st } = await garantir(true); // webhook re-postado sempre (idempotente)
      if (st === 'open') return await responder(await conectado());
      return await responder({ status: 'connecting', qr_base64: await qr() });
    }

    if (acao === 'status') {
      // Tenant que nunca conectou: status nao cria nada.
      if (!manual) return json({ status: 'disconnected' });
      const st = await estado();
      // QR-3: sem QR e com a instancia de pe, confere (e corrige) o webhook.
      const webhook = body?.com_qr === false && st !== 'inexistente' ? await verificarWebhook() : {};
      if (st === 'open') return await responder({ ...(await conectado()), ...webhook });
      // Sem QR (tela abrindo, aba de codigo) NUNCA recria: recriar regrava o
      // `evolution_api_key`, e isso so pode acontecer com a pessoa clicando.
      if (st === 'inexistente' && body?.com_qr === false) return await responder({ status: 'disconnected', instancia_ausente: true });
      if (st === 'inexistente') {
        await garantir(true);
        return await responder({ status: 'connecting', qr_base64: await qr(), recriada: true });
      }
      // A aba de codigo consulta sem QR: pedir QR reiniciaria o pareamento.
      if (body?.com_qr === false) return await responder({ status: st === 'connecting' ? 'connecting' : 'disconnected', ...webhook });
      return await responder({ status: 'connecting', qr_base64: await qr() });
    }

    if (acao === 'pairing_code') {
      const formatos = formatosDoNumero(body?.phone);
      if (!formatos) return json({ error: 'invalid_input' }, 400);
      if (body?.formato === 'sem_9' && !formatos.sem_9) return json({ error: 'invalid_input' }, 400);
      const { st } = await garantir(false); // webhook so se algo muda
      if (st === 'open') return await responder(await conectado());

      // Como veio; se a Evolution nao der codigo e houver, tenta sem o 9.
      const ordem = body?.formato === 'sem_9'
        ? [formatos.sem_9!]
        : [formatos.como_veio, ...(formatos.sem_9 ? [formatos.sem_9] : [])];
      // Evolution 2.3.7 (11/11): com uma sessao de QR aberta (`connecting`, depois de
      // um `start`), o `connect?number=` volta SEM `pairingCode`. A sessao e fechada
      // (logout) uma vez e o codigo pedido de novo. Log so com o HTTP e se veio codigo
      // — nunca o numero.
      let sessaoFechada = false;
      const fecharSessao = async () => {
        if (sessaoFechada) return;
        sessaoFechada = true;
        const r = await evo('DELETE', `/instance/logout/${nome}`);
        console.log(`[whatsapp-connect] pairing_code logout tenant=${ctx.tenantId} http=${r.status}`);
      };
      const pedirCodigo = async (numero: string): Promise<string | null> => {
        const r = await evo('GET', `/instance/connect/${nome}?number=${numero}`);
        const veio = typeof r.dados?.pairingCode === 'string' && r.dados.pairingCode.length > 0;
        console.log(`[whatsapp-connect] pairing_code evolution tenant=${ctx.tenantId} http=${r.status} codigo=${veio ? 'sim' : 'nao'}`);
        return veio ? r.dados.pairingCode : null;
      };
      if (st === 'connecting') await fecharSessao();
      for (const numero of ordem) {
        let code = await pedirCodigo(numero);
        if (!code && !sessaoFechada) {
          await fecharSessao();
          code = await pedirCodigo(numero);
        }
        if (typeof code === 'string' && code.length > 0) {
          const usado = numero === formatos.sem_9 ? 'sem_9' : 'como_veio';
          return await responder({
            status: 'connecting', code, formato: usado,
            // A tela oferece "tentar sem o 9" quando o codigo foi do formato com 9.
            alternativa: usado === 'como_veio' && formatos.sem_9 ? 'sem_9' : null,
          });
        }
      }
      return json({ error: 'pairing_code_unavailable' }, 502);
    }

    // disconnect
    if (!manual) return json({ status: 'disconnected' });
    const r = await evo('DELETE', `/instance/logout/${nome}`);
    console.log(`[whatsapp-connect] logout tenant=${ctx.tenantId} http=${r.status}`);
    return await responder({ status: 'disconnected' });

  } catch (error) {
    if (error instanceof EvolutionFora) {
      console.error('[whatsapp-connect] servidor Evolution fora ou 5xx');
      return json({ error: 'evolution_unavailable' }, 503);
    }
    if (error instanceof Falha) return json({ error: error.codigo }, error.http);
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[whatsapp-connect] erro inesperado:', message);
    return json({ error: 'unexpected' }, 500);
  }
});
