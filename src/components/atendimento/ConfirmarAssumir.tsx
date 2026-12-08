import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

// A confirmação de "Assumir", igual à que ficava na página do Atendimento. F110: baixa no
// primeiro clique em "Assumir".
export default function ConfirmarAssumir({ aberto, aoMudar, aoAssumir }: { aberto: boolean; aoMudar: (aberto: boolean) => void; aoAssumir: () => void }) {
  return (
    <AlertDialog open={aberto} onOpenChange={aoMudar}>
      <AlertDialogContent className="max-w-modal-sm">
        <AlertDialogHeader>
          <AlertDialogTitle>Assumir esta conversa?</AlertDialogTitle>
          <AlertDialogDescription>Os negócios deste contato passam para você.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancelar</AlertDialogCancel>
          <AlertDialogAction onClick={aoAssumir}>Assumir</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
