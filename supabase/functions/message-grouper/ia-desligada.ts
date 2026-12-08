// fix/responsavel-ia-desligada · passo 3 — mensagem de contato com a IA da empresa
// DESLIGADA (`nina_settings.is_active = false`). O orquestrador não atende (ele só
// fecha o item da fila como "Nina disabled", nina-orchestrator/index.ts:322-334) e
// a conversa ficava 'nina' e sem ninguém. Aqui, que é por onde TODA mensagem de
// contato passa (os 3 webhooks e o gravar-lead enfileiram no grouper):
//   - conversa 'nina' vira 'human' (só se ainda estiver 'nina');
//   - conversa SEM responsável: `atribuir_vendedor` (a mesma regra do handoff da
//     IA) com a conversa e o negócio mais recente do contato — grava
//     `conversations.assigned_user_id` (team_members.id) e o dono do negócio vazio;
//   - conversa que já tem responsável: não é tocada.
//
// RODA COM service_role (bypassa RLS): toda leitura e escrita leva o `tenant_id`
// da conversa; a RPC confere conversa e negócio contra o tenant (P0002).

export type ConversaDaFila = {
  id: string;
  tenant_id: string;
  contact_id: string;
  status: string;
  assigned_user_id: string | null;
};

/** Devolve a origem da escolha ('vendedor' | 'admin' | 'owner' | 'ja_tinha' | 'nenhum')
 *  ou 'ja_tinha_responsavel' quando a conversa já tinha alguém. Lança no erro. */
export async function assumirComIaDesligada(supabase: any, conversa: ConversaDaFila): Promise<string> {
  if (conversa.status === 'nina') {
    const { error } = await supabase.from('conversations')
      .update({ status: 'human' })
      .eq('id', conversa.id)
      .eq('tenant_id', conversa.tenant_id)
      .eq('status', 'nina');
    if (error) throw error;
    conversa.status = 'human';
  }

  if (conversa.assigned_user_id) return 'ja_tinha_responsavel';

  // O mesmo negócio do handoff da IA: o mais recente do contato (nina-orchestrator:1189-1197).
  const { data: deal, error: erroDeal } = await supabase.from('deals')
    .select('id')
    .eq('contact_id', conversa.contact_id)
    .eq('tenant_id', conversa.tenant_id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (erroDeal) throw erroDeal;

  const { data, error } = await supabase.rpc('atribuir_vendedor', {
    p_tenant_id: conversa.tenant_id,
    p_conversation_id: conversa.id,
    p_deal_id: deal?.id ?? null,
  });
  if (error) throw error;
  return (data as { origem?: string } | null)?.origem ?? 'nenhum';
}
