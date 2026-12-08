// O que a varredura da send_queue faz com os itens `pending` que leu.
//
// - Mais de 2 h na fila: EXPIRA (failed 'expirado') em vez de sair atrasado —
//   mensagem de horas atras chegando ao lead do nada e pior que nao chegar
//   (27/10: a dona cancelou na mao 6 itens com ~2 h).
// - Vencido (sem `scheduled_at` ou ja passado), criado ha mais de 1 min e
//   abaixo do limite de tentativas: o TENANT entra na lista para o sender ser
//   invocado com o filtro dele. Menos de 1 min: quem enfileirou ja disparou o
//   sender; varrer junto so duplicaria a chamada.

export const IDADE_MINIMA_MS = 60_000;
export const EXPIRA_APOS_MS = 2 * 60 * 60 * 1000;
export const LIMITE_TENTATIVAS = 3; // o mesmo do sender (falha.ts)

type ItemPendente = {
  id: string;
  tenant_id: string;
  created_at: string;
  scheduled_at: string | null;
  retry_count: number | null;
};

export function planoDaVarredura(itens: ItemPendente[], agora: number): { expirar: string[]; tenants: string[] } {
  const expirar: string[] = [];
  const tenants = new Set<string>();
  for (const i of itens) {
    const idade = agora - Date.parse(i.created_at);
    if (idade > EXPIRA_APOS_MS) {
      expirar.push(i.id);
      continue;
    }
    const vencido = !i.scheduled_at || Date.parse(i.scheduled_at) <= agora;
    if (vencido && idade > IDADE_MINIMA_MS && (i.retry_count ?? 0) < LIMITE_TENTATIVAS) tenants.add(i.tenant_id);
  }
  return { expirar, tenants: [...tenants] };
}

// 17/11 (auditoria da D, passo 2): a mesma varredura retoma a FILA DA IA
// (`nina_processing_queue`), que so era relida quando chegava outra mensagem ou no
// follow-up de hora em hora. Decisoes do tech lead (17/11):
// - item PARADO (`pending`, ou `processing` com a lease do claim vencida) criado ha
//   mais de 30 min: EXPIRA sem chamar a IA. Mensagem do lead -> a conversa passa
//   para a equipe (o caminho da IA desligada, message-grouper/ia-desligada.ts).
//   Follow-up (sem mensagem do lead) so fecha: nao ha o que a equipe responder.
// - item parado VENCIDO (`scheduled_for` passado ou nulo; lease vencida), criado ha
//   mais de 1 min (o novo o grouper ja disparou): o orquestrador e acordado UMA vez.
//   Quem pega o item e o claim (FOR UPDATE SKIP LOCKED + lease); item retomado que
//   ja tem resposta na send_queue fecha sem chamar a IA (nina-orchestrator).
// - `processing` com a lease em dia: alguem esta trabalhando nele; nao se toca.
export const IA_EXPIRA_APOS_MS = 30 * 60 * 1000;
export const IA_LEASE_MS = 10 * 60 * 1000; // a do claim_nina_processing_batch (20260926170000)

export type ItemDaIA = {
  id: string;
  tenant_id: string;
  conversation_id: string | null;
  message_id: string | null;
  status: string;
  created_at: string;
  scheduled_for: string | null;
  claimed_at: string | null;
  context_data: { kind?: string } | null;
};

export const ehFollowup = (i: ItemDaIA) => i.context_data?.kind === 'followup' || !i.message_id;

export function planoDaFilaDaIA(itens: ItemDaIA[], agora: number): { expirar: ItemDaIA[]; acordar: boolean } {
  const expirar: ItemDaIA[] = [];
  let acordar = false;
  for (const i of itens) {
    const leaseVencida = i.status === 'processing' && !!i.claimed_at && agora - Date.parse(i.claimed_at) > IA_LEASE_MS;
    if (i.status !== 'pending' && !leaseVencida) continue;
    const idade = agora - Date.parse(i.created_at);
    if (idade > IA_EXPIRA_APOS_MS) {
      expirar.push(i);
      continue;
    }
    const vencido = leaseVencida || !i.scheduled_for || Date.parse(i.scheduled_for) <= agora;
    if (vencido && idade > IDADE_MINIMA_MS) acordar = true;
  }
  return { expirar, acordar };
}
