import { useEffect, useState } from 'react';
import { Play } from 'lucide-react';
import type { Citacao } from '@/lib/atendimento';
import { api } from '@/services/api';

function Miniatura({ citacao }: { citacao: Citacao }) {
  const [url, setUrl] = useState<string | null>(null);
  const caminho = citacao.miniatura ? null : (citacao.midia?.caminho ?? null);

  useEffect(() => {
    let cancelado = false;
    setUrl(null);
    if (!caminho) return;
    api.chatMediaSignedUrl(caminho).then(
      (u) => !cancelado && setUrl(u),
      (e) => console.error('[Atendimento] URL assinada da miniatura falhou', { code: (e as { code?: string } | null)?.code }),
    );
    return () => {
      cancelado = true;
    };
  }, [caminho]);

  const classe = 'size-11 shrink-0 rounded-[6px] object-cover';
  if (citacao.miniatura) {
    return (
      <span data-testid="miniatura-video-marcado" className="relative shrink-0">
        <img src={citacao.miniatura} alt="" className={classe} />
        <Play className="absolute inset-0 m-auto size-4 fill-white text-white drop-shadow" aria-hidden="true" />
      </span>
    );
  }
  if (!url) return null;
  if (citacao.midia?.tipo === 'video') return <video muted preload="metadata" src={`${url}#t=0.1`} aria-hidden="true" className={classe} />;
  return <img src={url} alt="" className={classe} />;
}

/** Prévia da mensagem marcada, em cima do texto do balão. Clicável só com a original na tela. */
export function CitacaoDaMensagem({ citacao, aoIr }: { citacao: Citacao; aoIr: (id: string) => void }) {
  const conteudo = (
    <>
      <Miniatura citacao={citacao} />
      <span className="min-w-0">
        <span className="line-clamp-2 break-words">{citacao.texto}</span>
        {citacao.foraDoNexo && <span className="block text-[11px] text-text-faint">Mensagem fora do Nexo</span>}
      </span>
    </>
  );
  const classe = 'flex w-full items-center gap-2 rounded-[8px] border-l-[3px] border-primary-text bg-surface-hover px-2 py-1 text-left text-[12px] leading-[17px] text-text-muted';
  const { alvo } = citacao;
  if (!alvo) return <span className={classe}>{conteudo}</span>;
  return (
    <button
      type="button"
      onClick={() => aoIr(alvo)}
      aria-label={`Ir para a mensagem respondida: ${citacao.texto}`}
      className={`${classe} hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text`}
    >
      {conteudo}
    </button>
  );
}
