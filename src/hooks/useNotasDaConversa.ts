import { useCallback, useEffect, useRef, useState } from 'react';
import { getActiveTenantId } from '@/lib/activeTenant';
import { gravarNota, lerNotasDoContato, type NotaDoContato } from '@/services/frente/atendimento';

// F155b · As notas do contato da conversa aberta, como o LeadNotes da main (lead/LeadNotes.tsx) e
// o `handleSaveNote` do ChatInterface.tsx:442-462: a lista (da mais nova para a mais antiga) e
// gravar pelo painel ou pela aba "Nota interna" da caixa, com a conversa e o negócio aberto (sem
// negócio, `deal_id` nulo). Leitura guardada com a empresa e o contato de quando começou:
// resposta de outra empresa ou de outra conversa é descartada.

type Carga = 'carregando' | 'pronto' | 'erro';

export function useNotasDaConversa(empresa: string, contatoId: string | null) {
  const [lido, setLido] = useState<{ empresa: string; contato: string; carga: Carga; notas: NotaDoContato[] } | null>(null);
  const atual = useRef({ empresa, contatoId });
  atual.current = { empresa, contatoId };
  const vale = (e: string, c: string | null) => atual.current.empresa === e && atual.current.contatoId === c && getActiveTenantId() === e;

  const ler = useCallback((e: string, c: string) => {
    setLido((x) => (x && x.empresa === e && x.contato === c ? { ...x, carga: x.carga === 'pronto' ? 'pronto' : 'carregando' } : { empresa: e, contato: c, carga: 'carregando', notas: [] }));
    void lerNotasDoContato(e, c).then((r) => {
      if (!vale(e, c)) return;
      setLido({ empresa: e, contato: c, carga: r.ok ? 'pronto' : 'erro', notas: r.ok ? r.notas : [] });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!empresa || !contatoId) return;
    ler(empresa, contatoId);
  }, [empresa, contatoId, ler]);

  const doContato = lido && lido.empresa === empresa && lido.contato === contatoId ? lido : null;

  /** Grava e põe a nota no topo da lista; `false` (frase fixa já avisada por quem chama) mantém
   *  o texto de quem escreveu. */
  const gravar = async (texto: string, extra: { conversaId: string | null; negocioId: string | null; autorId: string | null }): Promise<{ ok: true } | { ok: false; frase: string }> => {
    if (!contatoId || !extra.autorId) return { ok: false, frase: 'Não foi possível salvar a nota.' };
    const [e, c] = [empresa, contatoId];
    const r = await gravarNota(e, { contactId: c, conversationId: extra.conversaId, dealId: extra.negocioId, authorId: extra.autorId, body: texto });
    if ('codigo' in r) return { ok: false, frase: r.codigo === 'sem_permissao' ? 'Você não tem permissão para anotar neste contato.' : 'Não foi possível salvar a nota.' };
    if (vale(e, c)) setLido((x) => (x && x.empresa === e && x.contato === c ? { ...x, notas: [r.nota, ...x.notas.filter((n) => n.id !== r.nota.id)] } : x));
    return { ok: true };
  };

  return {
    carga: doContato?.carga ?? (contatoId ? 'carregando' : 'pronto'),
    notas: doContato?.notas ?? [],
    gravar,
    tentarDeNovo: () => contatoId && ler(empresa, contatoId),
  };
}
