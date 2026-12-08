/**
 * catalog-ai-import · "Importar com IA" (decisão do tech lead, 11/11). NÃO GRAVA NADA.
 *
 *   POST { tenant_id, pdf_base64 }   PDF até 15 MB e 30 páginas
 *   POST { tenant_id, url }          link https; a Anthropic busca (web_fetch, só o
 *                                    domínio do link, até 10 páginas)
 *   → 200 { ok: true, csv, itens, conferir, descartados, aviso }
 *     `csv` = planilha modelo (codigo,nome,preco,categoria,descricao,ativo) + coluna
 *     `conferir`; a Wolf confere, cola na planilha e o catalog-sync relê.
 *   → erro { error, message } (message pronta para a tela).
 *
 * Quem: owner ou admin da empresa do corpo (`has_tenant_role`, como o catalog-sync),
 * perguntado com o JWT de QUEM CHAMOU — sem service_role, nenhuma leitura nem
 * escrita de dado da empresa. O link é buscado do lado da Anthropic: nenhuma
 * requisição sai do nosso servidor para a URL do cliente (sem SSRF).
 * Log: só tipo, páginas, contagens e status — nunca nome, preço, link nem texto.
 * Barreiras de preço e de código: importar.ts.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { extractText, getDocumentProxy } from 'https://esm.sh/unpdf@0.12.1';
import {
  conferir, type Entrada, LIMITE_PAGINAS_PDF, LIMITE_PDF_BYTES, lerSaida, MODELO, paraCsv, pedido, textoBuscado, validarLink,
} from './importar.ts';
import { registrarUsoIa } from '../_shared/uso-ia.ts';

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
// A Edge corta a requisição sem resposta em 150 s: a chamada à IA desiste antes,
// com uma mensagem, em vez de a tela receber um 504 mudo.
const TETO_IA_MS = 140_000;
const CONTINUACOES = 2; // pause_turn do web_fetch
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOG = '[catalog-ai-import]';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const erro = (status: number, error: string, message: string) => json({ error, message }, status);

type RespostaIa = { content?: { type?: string; text?: string; content?: unknown }[]; stop_reason?: string };

/** Base64 → bytes; null se não for base64. */
function deBase64(s: string): Uint8Array | null {
  try {
    const bin = atob(s.replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return erro(405, 'method_not_allowed', 'Use POST.');

  const authHeader = req.headers.get('authorization');
  if (!authHeader) return erro(401, 'unauthorized', 'Faça login de novo.');
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const { data: u, error: uErr } = await sb.auth.getUser(authHeader.replace('Bearer ', ''));
  if (uErr || !u?.user) return erro(401, 'unauthorized', 'Faça login de novo.');

  const corpo = await req.json().catch(() => undefined) as Record<string, unknown> | undefined;
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) {
    return erro(400, 'invalid_input', 'Corpo da requisição precisa ser um objeto JSON.');
  }
  const tenantId = corpo.tenant_id;
  if (typeof tenantId !== 'string' || !UUID.test(tenantId)) return erro(400, 'tenant_id_required', 'Empresa não informada.');

  // owner/admin ANTES de ler o arquivo e de gastar IA. Falha da RPC também recusa.
  const { data: pode, error: papelErr } = await sb.rpc('has_tenant_role', {
    _tenant_id: tenantId, _roles: ['owner', 'admin'], _user_id: u.user.id,
  });
  if (papelErr || pode !== true) {
    console.warn(`${LOG} forbidden tenant=${tenantId}${papelErr ? ` erro=${papelErr.code ?? 'sem_codigo'}` : ''}`);
    return erro(403, 'forbidden', 'Só o dono ou um admin da conta importa o catálogo.');
  }

  const temPdf = corpo.pdf_base64 !== undefined && corpo.pdf_base64 !== null;
  const temUrl = corpo.url !== undefined && corpo.url !== null;
  if (temPdf === temUrl) return erro(400, 'invalid_input', 'Envie o PDF ou o link do catálogo (um dos dois).');

  let entrada: Entrada;
  let textos: string[] = [];
  let paginas: number | null = null;
  if (temPdf) {
    const b64 = corpo.pdf_base64;
    if (typeof b64 !== 'string') return erro(400, 'invalid_input', 'O PDF não veio como texto base64.');
    // tamanho conferido antes de decodificar (base64 = 4/3 do arquivo)
    if (b64.length * 3 / 4 > LIMITE_PDF_BYTES + 3) return erro(400, 'pdf_grande', 'O PDF passa de 15 MB: divida o arquivo.');
    const bytes = deBase64(b64);
    if (!bytes || bytes.length < 5 || new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') {
      return erro(400, 'invalid_input', 'O arquivo não é um PDF.');
    }
    if (bytes.length > LIMITE_PDF_BYTES) return erro(400, 'pdf_grande', 'O PDF passa de 15 MB: divida o arquivo.');
    try {
      const doc = await getDocumentProxy(bytes.slice());
      paginas = doc.numPages;
      if (paginas > LIMITE_PAGINAS_PDF) {
        return erro(400, 'pdf_grande', `O PDF tem ${paginas} páginas; o limite é ${LIMITE_PAGINAS_PDF}: divida o arquivo.`);
      }
      textos = (await extractText(doc, { mergePages: false })).text as string[];
    } catch {
      return erro(400, 'pdf_ilegivel', 'Não conseguimos abrir o PDF (protegido por senha ou corrompido).');
    }
    entrada = { tipo: 'pdf', base64: b64.replace(/\s+/g, '') };
  } else {
    const v = validarLink(corpo.url);
    if (!v.ok) return erro(400, 'invalid_input', v.mensagem);
    entrada = { tipo: 'link', url: v.url, dominio: v.dominio };
  }

  const chave = Deno.env.get('ANTHROPIC_API_KEY');
  if (!chave) {
    console.error(`${LOG} ANTHROPIC_API_KEY ausente`);
    return erro(500, 'ia_indisponivel', 'A importação com IA está indisponível agora.');
  }

  const fim = Date.now() + TETO_IA_MS;
  const anteriores: unknown[] = [];
  const blocos: NonNullable<RespostaIa['content']> = [];
  let resposta: RespostaIa = {};
  for (let volta = 0; volta <= CONTINUACOES; volta++) {
    let r: Response;
    try {
      r = await fetch(ANTHROPIC_API_URL, {
        method: 'POST',
        headers: { 'x-api-key': chave, 'anthropic-version': ANTHROPIC_VERSION, 'content-type': 'application/json' },
        body: JSON.stringify(pedido(entrada, anteriores)),
        signal: AbortSignal.timeout(Math.max(1, fim - Date.now())),
      });
    } catch (e) {
      const nome = e instanceof Error ? e.name : 'erro';
      console.error(`${LOG} tipo=${entrada.tipo} paginas=${paginas ?? '-'} falha=${nome}`);
      return nome === 'TimeoutError'
        ? erro(504, 'demorou', 'A leitura demorou demais. Divida o PDF ou use a planilha.')
        : erro(502, 'ia_falhou', 'A IA não respondeu. Tente de novo em instantes.');
    }
    if (!r.ok) {
      // Só o status e o tipo do erro: o corpo pode ecoar o documento.
      const tipo = ((await r.json().catch(() => null)) as { error?: { type?: string } } | null)?.error?.type ?? '-';
      console.error(`${LOG} tipo=${entrada.tipo} anthropic_http=${r.status} erro=${tipo}`);
      if (r.status === 429) return erro(429, 'limite', 'Muitas importações agora. Tente de novo em alguns minutos.');
      return erro(502, 'ia_falhou', 'A IA não conseguiu ler o catálogo. Tente de novo em instantes.');
    }
    resposta = await r.json() as RespostaIa;
    // e93: cada resposta (inclusive a pausa do web_fetch e a recusa) foi cobrada: uma linha
    // em ai_usage, com a empresa que passou pelo has_tenant_role acima.
    registrarUsoIa({ tenantId, funcao: 'catalog-ai-import', fornecedor: 'anthropic', modelo: MODELO, usage: (resposta as { usage?: never }).usage });
    const conteudo = Array.isArray(resposta.content) ? resposta.content : [];
    blocos.push(...conteudo);
    if (resposta.stop_reason !== 'pause_turn') break;
    // web_fetch pausou: devolve a resposta como veio e a API continua de onde parou.
    anteriores.length = 0;
    anteriores.push({ role: 'assistant', content: blocos.slice() });
  }

  const parada = resposta.stop_reason ?? '-';
  if (entrada.tipo === 'link') textos = textoBuscado(blocos);
  if (parada === 'refusal') {
    console.warn(`${LOG} tipo=${entrada.tipo} stop=refusal`);
    return erro(422, 'recusado', 'A IA se recusou a ler este catálogo. Use a planilha.');
  }
  if (parada === 'max_tokens') {
    console.warn(`${LOG} tipo=${entrada.tipo} paginas=${paginas ?? '-'} stop=max_tokens`);
    return erro(422, 'grande_demais', 'O catálogo tem produtos demais para uma importação: divida o PDF (ou as páginas do site).');
  }
  if (parada === 'pause_turn') {
    return erro(504, 'demorou', 'A leitura do site não terminou. Tente com menos páginas ou use o PDF.');
  }
  const textoFinal = [...blocos].reverse().find((b) => b.type === 'text' && typeof b.text === 'string')?.text ?? '';
  const saida = lerSaida(textoFinal);
  if (!saida.ok) {
    console.error(`${LOG} tipo=${entrada.tipo} stop=${parada} saida_fora_do_esquema`);
    return erro(502, 'ia_falhou', 'A IA devolveu uma resposta fora do formato. Tente de novo.');
  }
  if (saida.produtos.length === 0) {
    console.warn(`${LOG} tipo=${entrada.tipo} paginas=${paginas ?? '-'} buscadas=${textos.length} sem_produtos`);
    return erro(422, 'sem_produtos', saida.aviso ?? 'Não encontramos produtos neste catálogo.');
  }

  const linhas = await conferir(saida.produtos, textos);
  const marcadas = linhas.filter((l) => l.conferir !== '').length;
  const semTexto = textos.join('').trim() === '';
  const aviso = semTexto
    ? `Não conseguimos ler o texto do ${entrada.tipo === 'pdf' ? 'PDF (escaneado?)' : 'site'}: todos os preços e códigos ficaram para conferir.`
    : saida.aviso;
  console.log(`${LOG} tipo=${entrada.tipo} paginas=${paginas ?? '-'} buscadas=${entrada.tipo === 'link' ? textos.length : '-'} itens=${linhas.length} conferir=${marcadas} descartados=${saida.descartados}`);
  return json({ ok: true, csv: paraCsv(linhas), itens: linhas.length, conferir: marcadas, descartados: saida.descartados, aviso });
});
