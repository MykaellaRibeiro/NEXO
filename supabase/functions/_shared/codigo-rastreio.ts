// D32 · atribuição pelo link rastreável, NA CRIAÇÃO do contato (BACKEND:220).
//
// A `tracking-redirect` (D33) abre o WhatsApp com a mensagem do link + " [NX-<code>]".
// Na primeira mensagem de um número novo, o webhook procura o código; se for de um
// link ATIVO (active e não arquivado) DO MESMO TENANT, o contato nasce com
// `source='tracking_link'` e `tracking_link_id`. Sem código, código fora do
// formato, de outro tenant, inativo, arquivado ou erro de leitura -> `whatsapp`.
// Depois de criado, a trava `contacts_origem_imutavel` (D21/D32) não deixa trocar.
//
// Quem chama roda com service_role: o `.eq('tenant_id', tenantId)` abaixo é a
// tranca contra o link de outro cliente (a FK composta da D32 é a segunda).
// Minúsculas contam: o código é convertido para maiúsculas antes de validar
// (decisão de 09/11/2026).

// O mesmo alfabeto do CHECK de `tracking_links.code` (sem 0, O, 1, I).
const CODIGO_VALIDO = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4,6}$/;
const MARCA = /\[NX-([A-Za-z0-9]{4,6})\]/i;

/**
 * D34: o texto sem nenhum `[NX-xxxx]` (e sem o espaço em volta), para o que vai à
 * IA — o código é do link, não do lead. Sem marca, o texto volta intacto. Quem
 * atribui (webhooks) continua lendo o texto cru por `codigoDaMensagem`.
 */
export function semCodigoDeRastreio(texto: string): string {
  // Entre duas palavras fica um espaço; no começo, no fim, antes de quebra de
  // linha ou de pontuação, nada ("seu código [NX-AB23]!" -> "seu código!").
  const limpo = texto.replace(new RegExp(`[ \\t]*${MARCA.source}[ \\t]*`, 'gi'), (m: string, _c: string, i: number) => {
    const antes = texto[i - 1];
    const depois = texto[i + m.length];
    return antes === undefined || antes === '\n' || depois === undefined || /[\n!?.,;:)]/.test(depois) ? '' : ' ';
  });
  return limpo === texto ? texto : limpo.trim();
}

/** O primeiro `[NX-xxxx]` do texto, em maiúsculas; fora do alfabeto do código -> null (sem ir ao banco). */
export function codigoDaMensagem(texto: unknown): string | null {
  if (typeof texto !== 'string') return null;
  const achado = MARCA.exec(texto)?.[1]?.toUpperCase() ?? null;
  return achado && CODIGO_VALIDO.test(achado) ? achado : null;
}

export type OrigemDoContato = { source: 'tracking_link' | 'whatsapp'; tracking_link_id: string | null };
const WHATSAPP: OrigemDoContato = { source: 'whatsapp', tracking_link_id: null };

// deno-lint-ignore no-explicit-any
export async function origemDoContatoNovo(supabase: any, tenantId: string, texto: unknown): Promise<OrigemDoContato> {
  const codigo = codigoDaMensagem(texto);
  if (!codigo) return WHATSAPP;
  const { data, error } = await supabase
    .from('tracking_links')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('code', codigo)
    .eq('active', true)
    .is('archived_at', null)
    .maybeSingle();
  if (error) {
    // Falha aberta para `whatsapp`: o lead entra; perde-se só a atribuição. Só o código do erro.
    console.error(JSON.stringify({ evento: 'codigo_rastreio_erro_leitura', tenant_id: tenantId, code: error.code ?? null }));
    return WHATSAPP;
  }
  return data?.id ? { source: 'tracking_link', tracking_link_id: data.id } : WHATSAPP;
}
