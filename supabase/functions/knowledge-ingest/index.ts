/**
 * knowledge-ingest · base de conhecimento (tech lead, 14/11; contrato em
 * docs/05-BACKEND.md §4.8 e §5).
 *
 *   POST { tenant_id, tipo: 'texto', titulo, texto }
 *   POST { tenant_id, tipo: 'pdf',   titulo, pdf_base64 }   até 15 MB e 30 páginas, sem OCR
 *   POST { tenant_id, tipo: 'link',  titulo, url }          uma página, pela _shared/url-segura.ts
 *   → 200 { ok: true, material_id, caracteres, pedacos, paginas }
 *   → erro { error, message } (message pronta para a tela)
 *
 * Quem: owner ou admin da empresa do corpo (`has_tenant_role`), perguntado com o JWT de
 * QUEM CHAMOU, antes de abrir o arquivo ou buscar o link. Grava pela RPC
 * `gravar_material_conhecimento` com o MESMO JWT (ela confere o papel de novo e os
 * limites na transação). SEM service_role: nada aqui bypassa RLS.
 * Log: só tenant, material, tipo, páginas, caracteres, pedaços e código — NUNCA o texto,
 * o título, o nome do arquivo nem a URL.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { extractText, getDocumentProxy } from 'https://esm.sh/unpdf@0.12.1';
import { buscarSeguro, comoTexto, ErroDeUrl } from '../_shared/url-segura.ts';
import {
  emPedacos, LIMITE_CARACTERES, LIMITE_LINK_BYTES, LIMITE_PAGINAS_PDF, LIMITE_PDF_BYTES, LIMITE_URL, MENSAGENS,
  normalizar, textoDoHtml, TIMEOUT_LINK_MS, type TipoMaterial, tituloValido,
} from './ingerir.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOG = '[knowledge-ingest]';
const UA = 'NexoBot/1.0 (+base de conhecimento)';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const erro = (status: number, codigo: string) => json({ error: codigo, message: MENSAGENS[codigo] ?? codigo }, status);

class Recusa extends Error {
  constructor(readonly codigo: string) { super(codigo); }
}

function deBase64(s: string): Uint8Array | null {
  try {
    const bin = atob(s.replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}

/** Texto do PDF (páginas separadas por linha em branco). Recusa por código. */
async function textoDoPdf(bytes: Uint8Array): Promise<{ texto: string; paginas: number }> {
  if (bytes.length < 5 || new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') throw new Recusa('invalid_input');
  if (bytes.length > LIMITE_PDF_BYTES) throw new Recusa('pdf_grande');
  let doc;
  try { doc = await getDocumentProxy(bytes.slice()); } catch { throw new Recusa('pdf_ilegivel'); }
  const paginas = doc.numPages;
  if (paginas > LIMITE_PAGINAS_PDF) throw new Recusa('pdf_grande');
  let textos: string[];
  try { textos = (await extractText(doc, { mergePages: false })).text as string[]; } catch { throw new Recusa('pdf_ilegivel'); }
  return { texto: normalizar(textos.join('\n\n')), paginas };
}

/** Uma página do link, pela url-segura (IP público, redirects conferidos, 2 MB, 10 s). */
async function textoDoLink(url: string): Promise<{ texto: string; paginas: number | null }> {
  const r = await buscarSeguro(url, {
    limiteBytes: LIMITE_LINK_BYTES,
    timeoutMs: TIMEOUT_LINK_MS,
    tipos: ['text/html', 'application/xhtml', 'text/plain', 'application/pdf'],
    headers: { 'user-agent': UA, accept: 'text/html,text/plain,application/pdf;q=0.9,*/*;q=0.1' },
  });
  if (!r.bytes) throw new Recusa('site_fora'); // status fora de 2xx
  if (r.tipo.startsWith('application/pdf')) return await textoDoPdf(r.bytes);
  const bruto = comoTexto(r.bytes);
  return { texto: r.tipo.startsWith('text/plain') ? normalizar(bruto) : textoDoHtml(bruto), paginas: null };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed', message: 'Use POST.' }, 405);

  const authHeader = req.headers.get('authorization');
  if (!authHeader) return erro(401, 'unauthorized');
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const { data: u, error: uErr } = await sb.auth.getUser(authHeader.replace('Bearer ', ''));
  if (uErr || !u?.user) return erro(401, 'unauthorized');

  const corpo = await req.json().catch(() => undefined) as Record<string, unknown> | undefined;
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) return erro(400, 'invalid_input');
  const tenantId = corpo.tenant_id;
  if (typeof tenantId !== 'string' || !UUID.test(tenantId)) return erro(400, 'tenant_id_required');

  // owner/admin ANTES de abrir o arquivo ou buscar o link. Falha da RPC também recusa.
  const { data: pode, error: papelErr } = await sb.rpc('has_tenant_role', {
    _tenant_id: tenantId, _roles: ['owner', 'admin'], _user_id: u.user.id,
  });
  if (papelErr || pode !== true) {
    console.warn(`${LOG} recusado tenant=${tenantId} codigo=forbidden${papelErr ? ` erro=${papelErr.code ?? 'sem_codigo'}` : ''}`);
    return erro(403, 'forbidden');
  }

  const tipo = corpo.tipo as TipoMaterial;
  if (tipo !== 'texto' && tipo !== 'pdf' && tipo !== 'link') return erro(400, 'invalid_input');
  const titulo = tituloValido(corpo.titulo);
  if (!titulo) return erro(400, 'titulo_invalido');

  let texto: string;
  let paginas: number | null = null;
  try {
    if (tipo === 'texto') {
      if (typeof corpo.texto !== 'string') throw new Recusa('invalid_input');
      if (corpo.texto.length > LIMITE_CARACTERES * 5) throw new Recusa('texto_grande'); // antes de normalizar
      texto = normalizar(corpo.texto);
    } else if (tipo === 'pdf') {
      const b64 = corpo.pdf_base64;
      if (typeof b64 !== 'string') throw new Recusa('invalid_input');
      // tamanho conferido antes de decodificar (base64 = 4/3 do arquivo)
      if (b64.length * 3 / 4 > LIMITE_PDF_BYTES + 3) throw new Recusa('pdf_grande');
      const bytes = deBase64(b64);
      if (!bytes) throw new Recusa('invalid_input');
      ({ texto, paginas } = await textoDoPdf(bytes));
    } else {
      if (typeof corpo.url !== 'string' || corpo.url.length > LIMITE_URL) throw new Recusa('url_invalida');
      ({ texto, paginas } = await textoDoLink(corpo.url.trim()));
    }
  } catch (e) {
    const codigo = e instanceof Recusa || e instanceof ErroDeUrl ? e.codigo : tipo === 'link' ? 'site_fora' : 'pdf_ilegivel';
    console.warn(`${LOG} recusado tenant=${tenantId} tipo=${tipo} codigo=${codigo}`);
    return erro(400, codigo);
  }

  if (!texto) {
    console.warn(`${LOG} recusado tenant=${tenantId} tipo=${tipo} paginas=${paginas ?? '-'} codigo=sem_texto`);
    return erro(400, 'sem_texto');
  }
  if (texto.length > LIMITE_CARACTERES) {
    console.warn(`${LOG} recusado tenant=${tenantId} tipo=${tipo} caracteres=${texto.length} codigo=texto_grande`);
    return erro(400, 'texto_grande');
  }
  const pedacos = emPedacos(texto);

  const { data: materialId, error: gravErr } = await sb.rpc('gravar_material_conhecimento', {
    p_tenant_id: tenantId,
    p_material: { tipo, titulo, caracteres: texto.length, paginas },
    p_pedacos: pedacos,
  });
  if (gravErr || typeof materialId !== 'string') {
    // A RPC levanta o código no texto da exceção (forbidden, texto_grande,
    // limite_da_empresa, invalid_input); nada do material vai no log.
    const msg = gravErr?.message ?? '';
    const codigo = ['forbidden', 'texto_grande', 'limite_da_empresa', 'invalid_input'].includes(msg) ? msg : 'erro_ao_gravar';
    console.error(`${LOG} recusado tenant=${tenantId} tipo=${tipo} caracteres=${texto.length} pedacos=${pedacos.length} codigo=${codigo}${gravErr?.code ? ` erro=${gravErr.code}` : ''}`);
    return erro(codigo === 'forbidden' ? 403 : codigo === 'erro_ao_gravar' ? 500 : 400, codigo);
  }

  console.log(`${LOG} ok tenant=${tenantId} material=${materialId} tipo=${tipo} paginas=${paginas ?? '-'} caracteres=${texto.length} pedacos=${pedacos.length}`);
  return json({ ok: true, material_id: materialId, caracteres: texto.length, pedacos: pedacos.length, paginas });
});
