import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

// F143 · a confirmação de sair com alteração não salva (useNaoSalvo). Foco em "Continuar
// editando"; Esc e "Continuar editando" ficam na tela; "Descartar" volta ao salvo e segue.
export default function ConfirmarDescarte({ aberto, aoContinuar, aoDescartar }: { aberto: boolean; aoContinuar: () => void; aoDescartar: () => void }) {
  return (
    <AlertDialog open={aberto} onOpenChange={(a) => !a && aoContinuar()}>
      <AlertDialogContent className="w-[calc(100%-32px)] max-w-modal-sm">
        <AlertDialogTitle>Descartar alterações?</AlertDialogTitle>
        <AlertDialogDescription>O que você mudou nesta página e não salvou se perde.</AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus>Continuar editando</AlertDialogCancel>
          <Button type="button" variant="danger" onClick={aoDescartar}>
            Descartar
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
