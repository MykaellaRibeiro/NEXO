// Notificações (o sino, F105) · regras puras de src/components/notifications/NotificationsBell.tsx
// e src/hooks/useNotifications.tsx da origin/main. Sem imports: o teste em tests/unit importa direto.

export interface ItemParaRegra {
  id: string;
  tenant_id: string | null;
  kind: string;
  deal_id: string | null;
  conversation_id: string | null;
  contact_id: string | null;
  read_at: string | null;
}

/** Rótulo de cada tipo (NotificationsBell.tsx:55-63 da main) e os dois que a main não rotulava
 *  (FLUXO §1, decisão de 14/11): "WhatsApp desconectado" e "Empresa pronta para excluir" (este
 *  só a equipe Wolf recebe: `platform_admins`, migration 20261109235500). */
export const ROTULO_DO_TIPO: Record<string, string> = {
  stage_moved: 'Card movido',
  conversation_assigned: 'Conversa atribuída',
  note_created: 'Nota criada',
  task_created: 'Tarefa criada',
  stage_created: 'Etapa criada',
  new_message: 'Mensagem recebida',
  lead_sem_vendedor: 'Lead sem vendedor',
  whatsapp_disconnected: 'WhatsApp desconectado',
  empresa_pronta_para_excluir: 'Empresa pronta para excluir',
  // #19 (PORT-A2, origin/main 4ba4678f + b8066d2e): alerta da saúde da conexão (atraso ou sem
  // mensagem), só para a equipe Wolf (platform_admins) — nunca o cliente.
  whatsapp_saude: 'Alerta da conexão',
};
export const rotuloDoTipo = (kind: string): string => ROTULO_DO_TIPO[kind] ?? 'Notificação atualizada';

/** "{nome} moveu o card" (NotificationsBell.tsx:65-75 da main); sem nome, o rótulo do tipo. */
export function autoria(kind: string, nome: string | null): string {
  if (!nome) return rotuloDoTipo(kind);
  switch (kind) {
    case 'stage_moved':
      return `${nome} moveu o card`;
    case 'conversation_assigned':
      return `${nome} atribuiu a conversa`;
    case 'note_created':
      return `${nome} criou a nota`;
    case 'task_created':
      return `${nome} criou a tarefa`;
    case 'stage_created':
      return `${nome} criou a etapa`;
    case 'new_message':
      return `${nome} enviou a mensagem`;
    default:
      return rotuloDoTipo(kind);
  }
}

/** Para onde o clique leva (NotificationsBell.tsx:121-139 da main); null = sem clique, nunca rota
 *  quebrada. A conversa abre pelo id quando vem; senão, pelo contato (`/chat?contact=`, que as
 *  URLs antigas levam à conversa dele). O card vai para `/pipeline?deal=` (F108, D04). */
export function destino(n: ItemParaRegra): string | null {
  const conversa = n.conversation_id ? `/atendimento/${n.conversation_id}` : n.contact_id ? `/chat?contact=${n.contact_id}` : null;
  switch (n.kind) {
    case 'conversation_assigned':
    case 'new_message':
    case 'lead_sem_vendedor':
      return conversa;
    case 'note_created':
    case 'task_created':
      return n.deal_id ? `/pipeline?deal=${n.deal_id}` : conversa;
    case 'stage_created':
      return '/pipeline';
    case 'whatsapp_disconnected':
      return '/configuracoes/whatsapp';
    case 'empresa_pronta_para_excluir':
    case 'whatsapp_saude':
      return null;
    default:
      return n.deal_id ? `/pipeline?deal=${n.deal_id}` : null;
  }
}

/** O texto do botão de ação do aviso (NotificationsBell.tsx:151-157 da main). */
export function rotuloDaAcao(n: ItemParaRegra): string {
  if (n.kind === 'stage_created') return 'Abrir Pipeline';
  if (n.kind === 'whatsapp_disconnected') return 'Reconectar';
  if (n.kind === 'conversation_assigned' || n.kind === 'new_message' || n.kind === 'lead_sem_vendedor' || !n.deal_id) return 'Abrir conversa';
  return 'Abrir card';
}

/** "agora", "há 5 min", "há 2 h", "ontem", "há 3 dias" (NotificationsBell.tsx:30-41 da main). */
export function tempoRelativo(iso: string, agora: number): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const seg = Math.max(0, Math.round((agora - t) / 1000));
  if (seg < 60) return 'agora';
  const min = Math.round(seg / 60);
  if (min < 60) return `há ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? 'ontem' : `há ${d} dias`;
}

/** O que abrir precisa da tela (passado por quem chama: a lib não importa nada). */
export interface ContextoDeAbrir {
  empresaAtual: string | null;
  /** As empresas da pessoa (ids). Notificação de empresa fora da lista (arquivada) não abre. */
  empresas: string[];
  trocarEmpresa: (id: string) => void;
  /** F151/F152: antes de sair da tela (e de trocar de empresa), com alteração não salva, pergunta
   *  (o `trocar` do useNaoSalvo). */
  antesDeSair: (ir: () => void) => void;
  navegar: (rota: string) => void;
  marcar: (ids: string[]) => void;
}

/** Tem para onde ir e a empresa é uma das da pessoa. */
export const podeAbrir = (n: ItemParaRegra, c: ContextoDeAbrir): boolean =>
  destino(n) !== null && (!n.tenant_id || n.tenant_id === c.empresaAtual || c.empresas.includes(n.tenant_id));

/** O clique (decisão de 14/11): notificação de outra empresa troca para ela (sem desmontar, o
 *  `trocarEmpresa` do seletor) e então abre o destino; marca como lida. F151/F152: abrir passa
 *  antes pelo `antesDeSair` ("Descartar alterações?"), da empresa atual também; continuar editando
 *  não troca, não abre nem marca. */
export function abrirNotificacao(n: ItemParaRegra, c: ContextoDeAbrir): boolean {
  const alvo = destino(n);
  if (!alvo || !podeAbrir(n, c)) return false;
  const outra = n.tenant_id && n.tenant_id !== c.empresaAtual ? n.tenant_id : null;
  const ir = () => {
    if (!n.read_at) c.marcar([n.id]);
    if (outra) c.trocarEmpresa(outra);
    c.navegar(alvo);
  };
  c.antesDeSair(ir);
  return true;
}
