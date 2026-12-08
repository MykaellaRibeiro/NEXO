import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { LIMITE_AUDIO_BYTES, LIMITE_AUDIO_MS } from '@/lib/chatMedia';

/* Igual a src/components/inbox/GravadorDeAudio.tsx (origin/main), com as classes nos
   tokens do DESIGN: grava no formato nativo do navegador, mostra o tempo, "Parar"
   leva à prévia (ouvir / descartar / enviar). Para sozinho em 5 min ou perto de 16 MB,
   com aviso. Quem sobe e envia é `onEnviar`: este componente só grava. */

type Estado =
  | { fase: 'gravando'; ms: number }
  | { fase: 'previa'; blob: Blob; url: string; aviso: string | null }
  | { fase: 'erro'; texto: string };

const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

function textoDoErro(e: unknown): string {
  const nome = (e as { name?: string })?.name;
  if (nome === 'NotAllowedError' || nome === 'SecurityError')
    return 'O navegador negou o acesso ao microfone. Libere o microfone para este site (ícone ao lado do endereço) e tente de novo.';
  if (nome === 'NotFoundError') return 'Nenhum microfone encontrado neste computador.';
  return 'Não foi possível acessar o microfone.';
}

export function GravadorDeAudio({ open, onClose, onEnviar }: { open: boolean; onClose: () => void; onEnviar: (blob: Blob, mime: string) => Promise<void> }) {
  const [estado, setEstado] = useState<Estado>({ fase: 'gravando', ms: 0 });
  const [enviando, setEnviando] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const aviso = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelado = false;
    let stream: MediaStream | null = null;
    let timer: number | undefined;
    let url: string | null = null;
    aviso.current = null;
    setEstado({ fase: 'gravando', ms: 0 });

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        setEstado({ fase: 'erro', texto: 'Este navegador não grava áudio. Use o Chrome, o Edge, o Firefox ou o Safari atualizados.' });
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (e) {
        if (!cancelado) setEstado({ fase: 'erro', texto: textoDoErro(e) });
        return;
      }
      if (cancelado) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const rec = new MediaRecorder(stream);
      recorder.current = rec;
      const partes: Blob[] = [];
      let bytes = 0;
      const inicio = Date.now();
      const parar = (motivo: string | null) => {
        if (rec.state === 'inactive') return;
        aviso.current = motivo;
        rec.stop();
      };
      rec.ondataavailable = (e) => {
        partes.push(e.data);
        bytes += e.data.size;
        if (bytes >= LIMITE_AUDIO_BYTES * 0.95) parar('Gravação parada: chegou perto de 16 MB, o limite do WhatsApp.');
      };
      rec.onstop = () => {
        window.clearInterval(timer);
        stream?.getTracks().forEach((t) => t.stop());
        if (cancelado) return;
        const blob = new Blob(partes, { type: rec.mimeType });
        url = URL.createObjectURL(blob);
        setEstado({ fase: 'previa', blob, url, aviso: aviso.current });
      };
      rec.start(1000);
      timer = window.setInterval(() => {
        const ms = Date.now() - inicio;
        if (ms >= LIMITE_AUDIO_MS) parar('Gravação parada: limite de 5 minutos.');
        else setEstado((s) => (s.fase === 'gravando' ? { fase: 'gravando', ms } : s));
      }, 250);
    })();

    return () => {
      cancelado = true;
      window.clearInterval(timer);
      if (recorder.current && recorder.current.state !== 'inactive') recorder.current.stop();
      recorder.current = null;
      stream?.getTracks().forEach((t) => t.stop());
      if (url) URL.revokeObjectURL(url);
    };
  }, [open]);

  const enviar = async () => {
    if (estado.fase !== 'previa') return;
    setEnviando(true);
    try {
      await onEnviar(estado.blob, estado.blob.type);
      onClose();
    } catch {
      // O aviso já saiu em quem envia; a prévia fica para tentar de novo.
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !enviando && onClose()}>
      <DialogContent className="max-w-modal-sm">
        <DialogHeader>
          <DialogTitle>Gravar áudio</DialogTitle>
          <DialogDescription>
            {estado.fase === 'gravando' ? 'Gravando…' : estado.fase === 'previa' ? 'Ouça antes de enviar.' : 'Não foi possível gravar.'}
          </DialogDescription>
        </DialogHeader>
        {estado.fase === 'gravando' ? (
          <div className="flex items-center justify-between">
            <span className="text-title tabular-nums text-text">{mmss(estado.ms)}</span>
            <Button variant="danger" onClick={() => recorder.current?.stop()}>
              Parar
            </Button>
          </div>
        ) : estado.fase === 'previa' ? (
          <div className="flex flex-col gap-2">
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <audio controls src={estado.url} className="w-full" />
            {estado.aviso && <p className="text-small text-text-muted">{estado.aviso}</p>}
          </div>
        ) : (
          <p role="alert" className="text-body text-danger">
            {estado.texto}
          </p>
        )}
        {estado.fase === 'previa' && (
          <DialogFooter className="gap-2">
            <Button variant="secondary" disabled={enviando} onClick={onClose}>
              Descartar
            </Button>
            <Button variant="primary" carregando={enviando} disabled={enviando} onClick={() => void enviar()}>
              {enviando ? 'Enviando…' : 'Enviar áudio'}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
