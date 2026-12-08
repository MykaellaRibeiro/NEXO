// Envio de MODELO (template) pela API oficial (§8 142 c; tech lead, 13/11).
//
// Item da fila com `message_type = 'template'` e `metadata.template = { nome, idioma, variaveis }`
// (variaveis na ordem {{1}}..{{n}}). Na hora do envio o modelo APROVADO e lido na Graph pelo nome e
// idioma (token da empresa), a quantidade de variaveis e conferida e o TEXTO FINAL e montado aqui,
// no servidor: e ele que vai para `messages.content` (o que a tela gravou antes e so previa).
//
// Recusas sem retentar (o sender marca a fila e a mensagem `failed` com o motivo):
//   template_so_na_api_oficial — empresa fora da cloud_api (Z-API/Evolution nao tem modelo)
//   template_nao_aprovado      — nao ha modelo APROVADO com esse nome e idioma
//   template_nao_suportado     — o modelo pede variavel fora do corpo (esta etapa nao envia)
//   template_variaveis         — metadata.template ausente/invalido ou quantidade diferente
// Graph fora do ar ou token recusado: erro comum (retentado pelo sender).
import { modeloAprovado, resumirModelo, textoFinal } from '../_shared/modelos-meta.ts';

export type MotivoDoModelo = 'template_so_na_api_oficial' | 'template_nao_aprovado' | 'template_nao_suportado' | 'template_variaveis';
export type PedidoDeModelo = { nome: string; idioma: string; variaveis: string[] };

/** `metadata.template` do item, conferido. Null = invalido. */
export function pedidoDoItem(metadata: unknown): PedidoDeModelo | null {
  const t = (metadata as { template?: unknown } | null)?.template as Record<string, unknown> | undefined;
  if (!t || typeof t.nome !== 'string' || !t.nome.trim() || typeof t.idioma !== 'string' || !t.idioma.trim()) return null;
  const v = t.variaveis ?? [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) return null;
  return { nome: t.nome.trim(), idioma: t.idioma.trim(), variaveis: v as string[] };
}

export type MensagemDeModelo = {
  to: string;
  type: 'template';
  content: string;
  template: { nome: string; idioma: string; parametros: string[] };
};

export async function mensagemDeModelo(
  item: { metadata?: unknown },
  para: string,
  settings: { whatsapp_provider?: string | null; whatsapp_business_account_id?: string | null; whatsapp_access_token?: string | null },
  f: typeof fetch = fetch,
): Promise<{ msg: MensagemDeModelo; textoFinal: string } | { motivo: MotivoDoModelo }> {
  if ((settings.whatsapp_provider || 'cloud_api') !== 'cloud_api' || !settings.whatsapp_business_account_id || !settings.whatsapp_access_token) {
    return { motivo: 'template_so_na_api_oficial' };
  }
  const pedido = pedidoDoItem(item.metadata);
  if (!pedido) return { motivo: 'template_variaveis' };
  const modelo = await modeloAprovado(f, settings.whatsapp_business_account_id, settings.whatsapp_access_token, pedido.nome, pedido.idioma);
  if (!modelo) return { motivo: 'template_nao_aprovado' };
  const r = resumirModelo(modelo);
  if (!r.suportado) return { motivo: 'template_nao_suportado' };
  const final = textoFinal(r.texto, pedido.variaveis);
  if (final === null) return { motivo: 'template_variaveis' };
  return {
    msg: { to: para, type: 'template', content: final, template: { nome: pedido.nome, idioma: pedido.idioma, parametros: pedido.variaveis } },
    textoFinal: final,
  };
}
