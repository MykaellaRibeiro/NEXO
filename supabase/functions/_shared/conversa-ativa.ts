// Conversa ativa do contato (e58 parte 1): um so lugar para ler e criar.
//
// Antes, os webhooks liam com `maybeSingle()` e ignoravam o erro: com 2 ou mais
// conversas ativas do mesmo contato, o PostgREST devolve erro (PGRST116), a
// leitura voltava vazia e o webhook criava MAIS uma, e cada mensagem seguinte
// criava outra (Cliente A, 18/11: 61 conversas ativas de um contato).
//
// Regras:
// - leitura nunca falha por haver 2+ ativas: pega a mais recente
//   (last_message_at desc nulls last, created_at desc, limit 1);
// - erro de banco na leitura NAO cria conversa: quem chama devolve erro e o
//   provedor reenvia (o `webhook_events` sem `processed_at` e o unico de
//   `messages.whatsapp_message_id` tornam o reenvio seguro);
// - so cria quando a leitura volta vazia SEM erro;
// - insert que falha por conflito (23505, quando existir o indice unico parcial
//   da parte 3) rele e usa a conversa que ganhou.
//
// Roda com service_role (bypassa RLS): toda leitura e escrita leva o tenant_id.

// deno-lint-ignore no-explicit-any
type Cliente = any;
// deno-lint-ignore no-explicit-any
type Conversa = any;

export type ResultadoConversa =
  | { conversa: Conversa; criada: boolean; corrida: boolean }
  | { erro: 'leitura_falhou' | 'criacao_falhou'; codigo: string };

/** A conversa ativa mais recente do contato nesta empresa; `codigo` preenchido = erro de banco. */
export async function lerConversaAtiva(
  sb: Cliente, tenantId: string, contactId: string, colunas = '*',
): Promise<{ conversa: Conversa | null; codigo: string | null }> {
  const { data, error } = await sb.from('conversations')
    .select(colunas)
    .eq('tenant_id', tenantId)
    .eq('contact_id', contactId)
    .eq('is_active', true)
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) return { conversa: null, codigo: String(error.code ?? 'erro') };
  return { conversa: Array.isArray(data) && data.length > 0 ? data[0] : null, codigo: null };
}

/** Usa a conversa ativa do contato; cria so quando nao ha nenhuma (e a leitura nao falhou). */
export async function conversaAtivaOuNova(
  sb: Cliente,
  a: { tenantId: string; contactId: string; ownerId: string | null; colunas?: string },
): Promise<ResultadoConversa> {
  const colunas = a.colunas ?? '*';
  const lida = await lerConversaAtiva(sb, a.tenantId, a.contactId, colunas);
  if (lida.codigo) return { erro: 'leitura_falhou', codigo: lida.codigo };
  if (lida.conversa) return { conversa: lida.conversa, criada: false, corrida: false };

  const { data, error } = await sb.from('conversations')
    .insert({ contact_id: a.contactId, status: 'nina', is_active: true, user_id: a.ownerId, tenant_id: a.tenantId })
    .select(colunas)
    .single();
  if (!error) return { conversa: data, criada: true, corrida: false };

  if (error.code === '23505') {
    const releitura = await lerConversaAtiva(sb, a.tenantId, a.contactId, colunas);
    if (releitura.conversa) return { conversa: releitura.conversa, criada: false, corrida: true };
  }
  return { erro: 'criacao_falhou', codigo: String(error.code ?? 'erro') };
}
