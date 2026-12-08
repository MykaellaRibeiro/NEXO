import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Citacao } from '@/lib/atendimento';
import { originaisQueFaltam, previaDaOriginal, previaDoResumo } from '@/lib/mensagemRespondida';
import { api } from '@/services/api';
import { MessageType, transformDBToUIMessage, type DBMessage, type UIMessage } from '@/types';
import { useMiniaturasMarcadas } from './useMiniaturasMarcadas';

/** id da resposta -> prévia da mensagem marcada. Original fora da página: buscada por
 *  id e empresa ativa, uma vez; falha na busca = sem prévia, o balão segue igual. */
export function useCitacoes(banco: readonly DBMessage[]): ReadonlyMap<string, Citacao> {
  const mensagens = useMemo(() => banco.map(transformDBToUIMessage), [banco]);
  const [originais, setOriginais] = useState<Map<string, UIMessage>>(() => new Map());
  const buscadas = useRef<Set<string>>(new Set());

  useEffect(() => {
    const faltam = originaisQueFaltam(mensagens, buscadas.current);
    if (faltam.length === 0) return;
    for (const id of faltam) buscadas.current.add(id);
    api.fetchMessagesByIds(faltam).then(
      (linhas) => setOriginais((ant) => new Map([...ant, ...linhas.map((l) => [l.id, transformDBToUIMessage(l)] as const)])),
      (e) => console.error('[Atendimento] originais não carregaram', { code: (e as { code?: string } | null)?.code }),
    );
  }, [mensagens]);

  const naPagina = useMemo(() => new Map(mensagens.map((m) => [m.id, m])), [mensagens]);
  const achar = useCallback((id: string) => naPagina.get(id) ?? originais.get(id), [naPagina, originais]);
  const miniaturas = useMiniaturasMarcadas(mensagens, achar);

  return useMemo(() => {
    const mapa = new Map<string, Citacao>();
    for (const m of mensagens) {
      if (m.replyToId) {
        const original = achar(m.replyToId);
        if (!original) continue;
        const p = previaDaOriginal(original);
        // Vídeo guardado no chat-media (http é histórico antigo): primeiro quadro.
        const video = original.type === MessageType.VIDEO && original.mediaUrl && !/^(https?:|data:)/i.test(original.mediaUrl) ? original.mediaUrl : null;
        mapa.set(m.id, {
          texto: p.texto,
          midia: p.imagem ? { tipo: 'image', caminho: p.imagem } : video ? { tipo: 'video', caminho: video } : null,
          miniatura: miniaturas.get(original.id) ?? null,
          alvo: naPagina.has(original.id) ? original.id : null,
          foraDoNexo: false,
        });
      } else if (m.respostaA) {
        mapa.set(m.id, { texto: previaDoResumo(m.respostaA).texto, midia: null, miniatura: null, alvo: null, foraDoNexo: true });
      }
    }
    return mapa;
  }, [mensagens, achar, naPagina, miniaturas]);
}
