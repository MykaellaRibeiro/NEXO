import { toast } from 'sonner';
import { abrirNotificacao, destino, podeAbrir, rotuloDaAcao, type ContextoDeAbrir } from '@/lib/notificacoes';
import type { ItemDoSino } from '@/services/frente/notificacoes';

// Os avisos no canto (src/components/notifications/NotificationsBell.tsx:167-182 da origin/main),
// sob demanda: este módulo só baixa quando chega uma notificação nova. No máximo 3 por leitura,
// nunca na primeira, nunca repetido (quem decide é o `novosDaLeitura`), com um bipe curto por
// lote (silêncio se o navegador bloquear áudio). A ação abre como o clique no painel.

/** Bipe curto (NotificationsBell.tsx:77-97 da main). */
function bipe() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.18);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.2);
    osc.onended = () => void ctx.close();
  } catch {
    /* sem som */
  }
}

/** CX1511: `contextoAgora` dá o contexto do sino NA HORA em que é chamado (`useSino`). O clique no
 *  aviso compara a empresa da notificação com a empresa ATUAL (e troca pelo `trocarEmpresa`
 *  atual), não com a de quando o aviso chegou: a pessoa pode ter trocado de empresa no meio. Sem
 *  sino montado (a área logada carregando), o clique só fecha o aviso. */
export function avisar(novos: ItemDoSino[], contextoAgora: () => ContextoDeAbrir | null) {
  if (novos.length === 0) return;
  const agora = contextoAgora();
  if (!agora) return;
  bipe();
  for (const n of novos.slice(0, 3)) {
    const abre = destino(n) !== null && podeAbrir(n, agora);
    toast(n.title, {
      description: n.body ?? undefined,
      duration: 6000,
      action: abre
        ? {
            label: rotuloDaAcao(n),
            onClick: () => {
              const c = contextoAgora();
              if (c) abrirNotificacao(n, c);
            },
          }
        : undefined,
    });
  }
}
