import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

// O modal do anexo (legenda + Enviar), igual ao que ficava na CaixaDeResposta. F110: baixa
// só quando a pessoa escolhe o primeiro arquivo.
export default function ModalDoAnexo({
  aberto,
  nome,
  legenda,
  aoMudarLegenda,
  subindo,
  aoCancelar,
  aoEnviar,
}: {
  aberto: boolean;
  nome: string;
  legenda: string;
  aoMudarLegenda: (v: string) => void;
  subindo: boolean;
  aoCancelar: () => void;
  aoEnviar: () => void;
}) {
  return (
    <Dialog open={aberto} onOpenChange={(o) => !o && !subindo && aoCancelar()}>
      <DialogContent className="max-w-modal-sm">
        <DialogHeader>
          <DialogTitle>Enviar anexo</DialogTitle>
          <DialogDescription className="break-all">{nome}</DialogDescription>
        </DialogHeader>
        <label className="flex flex-col gap-1.5">
          <span className="text-label text-text-muted">Legenda (opcional)</span>
          <input
            value={legenda}
            onChange={(e) => aoMudarLegenda(e.target.value)}
            className="h-10 w-full rounded-control border border-border bg-field px-3 text-body text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
          />
        </label>
        <DialogFooter className="gap-2">
          <Button variant="secondary" disabled={subindo} onClick={aoCancelar}>
            Cancelar
          </Button>
          <Button variant="primary" carregando={subindo} disabled={subindo} onClick={aoEnviar}>
            {subindo ? 'Enviando…' : 'Enviar'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
