import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

// F96 (13/11): "Remover" e "Entregar ao cliente" saíram de ModaisDaEquipe.tsx para este
// arquivo, que a Equipe só baixa quando um dos dois (ou "Times e funções") é aberto: a rota
// ficava a 0,93 kB do limite de 150. Mesmo código de antes.

const CAMPO =
  'h-11 w-full rounded-control border border-border bg-field px-3 text-body text-text placeholder:text-text-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]';

/** O foco volta ao botão que abriu (o Radix devolveria ao <body> se ele sumir). */
const devolverFoco = (voltarPara: HTMLElement | null) => (e: Event) => {
  if (!voltarPara?.isConnected) return;
  e.preventDefault();
  voltarPara.focus();
};

// docs/03-FLUXO.md §13 · Remover: "Remover {nome}?" / "A pessoa perde o acesso agora." (o
// antigo usava `window.confirm`, Team.tsx:443). O foco abre no "Cancelar".
export function ConfirmarRemover({
  nome,
  voltarPara,
  aoFechar,
  aoRemover,
}: {
  nome: string | null;
  voltarPara: HTMLElement | null;
  aoFechar: () => void;
  aoRemover: () => Promise<string | null>;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const [removendo, setRemovendo] = useState(false);
  useEffect(() => {
    if (nome !== null) setErro(null);
  }, [nome]);
  return (
    <AlertDialog open={nome !== null} onOpenChange={(a) => !a && !removendo && aoFechar()}>
      <AlertDialogContent className="w-[calc(100%-32px)] max-w-modal-sm" onCloseAutoFocus={devolverFoco(voltarPara)}>
        <AlertDialogTitle>Remover {nome}?</AlertDialogTitle>
        <AlertDialogDescription>A pessoa perde o acesso agora.</AlertDialogDescription>
        <div aria-live="polite" className="empty:hidden">
          {erro && <p className="text-small text-danger">{erro}</p>}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus disabled={removendo}>
            Cancelar
          </AlertDialogCancel>
          <Button
            type="button"
            variant="danger"
            carregando={removendo}
            onClick={async () => {
              setRemovendo(true);
              setErro(null);
              const r = await aoRemover();
              setRemovendo(false);
              if (r) setErro(r);
            }}
          >
            {removendo ? 'Removendo…' : 'Remover'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// docs/03-FLUXO.md §13 · "Entregar ao cliente" (só o Responsável pela conta; Team.tsx:409-421
// e :548-561 da origin/main). Para liberar o botão, a pessoa digita o nome da empresa.
export function ModalEntregar({
  aberto,
  nomeDaEmpresa,
  voltarPara,
  aoFechar,
  aoEntregar,
}: {
  aberto: boolean;
  nomeDaEmpresa: string;
  voltarPara: HTMLElement | null;
  aoFechar: () => void;
  aoEntregar: () => Promise<string | null>;
}) {
  const [digitado, setDigitado] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [entregando, setEntregando] = useState(false);
  useEffect(() => {
    if (!aberto) return;
    setDigitado('');
    setErro(null);
  }, [aberto]);
  const confere = nomeDaEmpresa.trim() !== '' && digitado.trim() === nomeDaEmpresa.trim();

  return (
    <Dialog open={aberto} onOpenChange={(a) => !a && !entregando && aoFechar()}>
      <DialogContent className="w-[calc(100%-32px)] max-w-modal-sm" onCloseAutoFocus={devolverFoco(voltarPara)}>
        <DialogTitle>Entregar a empresa ao cliente?</DialogTitle>
        <DialogDescription>
          Você passa a ser Administrador e perde as ações de Responsável pela conta. Também sai do atendimento: não recebe conversas nem negócios e deixa de ser o nome que a IA passa ao
          lead. Continua vendo e configurando tudo. O Responsável do cliente precisa ter aceitado o convite antes.
        </DialogDescription>
        <form
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!confere) return;
            setEntregando(true);
            setErro(null);
            const r = await aoEntregar();
            setEntregando(false);
            if (r) setErro(r);
          }}
        >
          <label className="flex flex-col gap-1 text-label text-text-muted">
            <span>
              Para confirmar, digite o nome da empresa: <b className="text-text">{nomeDaEmpresa}</b>
            </span>
            <input autoFocus autoComplete="off" value={digitado} onChange={(e) => setDigitado(e.target.value)} className={CAMPO} />
          </label>
          <div aria-live="polite" className="empty:hidden">
            {erro && <p className="text-small text-danger">{erro}</p>}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" disabled={entregando} onClick={aoFechar}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" disabled={!confere} carregando={entregando}>
              {entregando ? 'Entregando…' : 'Entregar'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
