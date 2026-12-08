import { useEffect, useState } from 'react';
import { FileText } from 'lucide-react';
import type { Midia } from '@/lib/atendimento';
import { api } from '@/services/api';

/* Igual a src/components/inbox/ChatAttachment.tsx (origin/main): anexo enviado pela
   tela, lido do bucket privado `chat-media`. A URL é assinada na hora de mostrar
   (`chatMediaSignedUrl`, vale 300 s) e nunca gravada: a mensagem guarda só o caminho. */
export function AnexoDaMensagem({ midia, nome }: { midia: Midia; nome: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [erro, setErro] = useState(false);

  useEffect(() => {
    let cancelado = false;
    setUrl(null);
    setErro(false);
    api.chatMediaSignedUrl(midia.path).then(
      (u) => !cancelado && setUrl(u),
      (e) => {
        console.error('[Atendimento] URL assinada falhou', { code: (e as { code?: string } | null)?.code });
        if (!cancelado) setErro(true);
      },
    );
    return () => {
      cancelado = true;
    };
  }, [midia.path]);

  if (erro) return <span className="text-small text-text-muted">Arquivo indisponível</span>;
  if (!url) return <span className="block h-10 w-[200px] max-w-full animate-pulse rounded-tile bg-surface-hover" aria-label="Carregando anexo" />;

  if (midia.type === 'video') {
    // eslint-disable-next-line jsx-a11y/media-has-caption
    return <video controls preload="metadata" src={url} aria-label={nome} className="max-h-72 w-[280px] max-w-full rounded-tile" />;
  }
  if (midia.type === 'audio') {
    // eslint-disable-next-line jsx-a11y/media-has-caption
    return <audio controls preload="metadata" src={url} aria-label={nome} className="w-[260px] max-w-full" />;
  }
  if (midia.type === 'image') {
    return (
      <a href={url} target="_blank" rel="noreferrer" aria-label={`Abrir ${nome}`} className="block">
        <img src={url} alt={nome} className="max-h-60 max-w-full rounded-tile object-cover" />
      </a>
    );
  }
  return (
    <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 font-bold text-primary-text underline underline-offset-2">
      <FileText className="size-4 shrink-0" aria-hidden="true" />
      {nome}
    </a>
  );
}
