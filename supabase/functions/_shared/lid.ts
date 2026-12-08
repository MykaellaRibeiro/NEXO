// D06 · remetente por LID na EVOLUTION (o caminho da Z-API tem os seus em
// zapi-webhook/index.ts:29-66 e NAO usa este arquivo; unificar e item da §8).
//
// O par LID -> telefone e APRENDIDO quando a Evolution manda o `@lid` com o
// telefone ao lado (`key.remoteJidAlt`) e fica em `contacts.whatsapp_lid`
// (unique por tenant, 20260927160000). Evento so com o `@lid` procura o
// contato DESTE tenant com aquele LID. Nada aqui imprime nada: o erro volta
// para o chamador, que loga no formato dele (sem telefone nem LID).

/** `000000000000000@lid` e `000000000000000:12@lid` (dispositivo) -> a mesma chave; o resto -> null. */
export function lidCanonico(v: unknown): string | null {
  const m = /^(\d+)(?::\d+)?@lid$/i.exec(String(v ?? '').trim());
  return m ? `${m[1]}@lid` : null;
}

/** `key.remoteJidAlt` com forma de telefone (`...@s.whatsapp.net`)? Mesmo teste do parser. */
export function altEhTelefone(v: unknown): boolean {
  return /@s\.whatsapp\.net$/i.test(String(v ?? ''));
}

// deno-lint-ignore no-explicit-any
type Db = any;

/** Telefone do contato deste tenant que tem o LID (o mesmo LID em outro tenant e outro contato). Erro: telefone null + codigo. */
export async function telefoneDoLid(supabase: Db, tenantId: string, lid: string): Promise<{ telefone: string | null; erro: string | null }> {
  const { data, error } = await supabase
    .from('contacts')
    .select('phone_number')
    .eq('tenant_id', tenantId)
    .eq('whatsapp_lid', lid)
    // D21: contato apagado nao conta (o numero volta a criar contato novo).
    .is('deleted_at', null)
    .maybeSingle();
  if (error) return { telefone: null, erro: error.code || 'sem_codigo' };
  return { telefone: data?.phone_number ?? null, erro: null };
}

/**
 * Grava o LID no contato so se o campo estiver vazio; nunca sobrescreve. LID ja
 * de outro contato do tenant (unique) fica como esta. Devolve o codigo do erro ou null.
 */
export async function aprenderLid(
  supabase: Db,
  contato: { id: string; tenant_id: string; whatsapp_lid?: string | null },
  lid: string | null,
): Promise<string | null> {
  if (!lid || contato.whatsapp_lid) return null;
  const { error } = await supabase
    .from('contacts')
    .update({ whatsapp_lid: lid })
    .eq('id', contato.id)
    .eq('tenant_id', contato.tenant_id)
    .is('whatsapp_lid', null);
  return error ? error.code || 'sem_codigo' : null;
}

/** Payload com o telefone achado pelo LID em `key.remoteJidAlt`: o parser segue o MESMO ramo do "LID com telefone ao lado". */
// deno-lint-ignore no-explicit-any
export function comTelefoneAoLado(body: any, telefone: string): any {
  return { ...body, data: { ...body.data, key: { ...body.data.key, remoteJidAlt: `${telefone}@s.whatsapp.net` } } };
}
