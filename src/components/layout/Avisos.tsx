import { useEffect } from 'react';
import { toast, Toaster } from 'sonner';
import { CHAVE_AVISO_PENDENTE } from '@/lib/convite';

// docs/04-DESIGN.md §8 "Toast": canto inferior direito, 3 s, sólido, borda, ícone de
// status à esquerda (cor do tipo: sucesso em `--success`, erro em `--danger`, F52), um
// por vez; cores pelos tokens (claro e escuro); a região é
// aria-live e a animação para com reduced-motion. Carregado sob demanda pelo SoLogado
// (App.tsx), pai comum do layout logado e do onboarding: as telas públicas não baixam
// o sonner, e o toast disparado no onboarding sobrevive à ida para "/".
export default function Avisos() {
  // Aviso deixado por uma tela pública (D04c: "Você entrou em {empresa}!" do convite): o
  // efeito do pai roda depois de o Toaster montar, então o toast não se perde.
  useEffect(() => {
    try {
      const aviso = sessionStorage.getItem(CHAVE_AVISO_PENDENTE);
      if (!aviso) return;
      sessionStorage.removeItem(CHAVE_AVISO_PENDENTE);
      toast.success(aviso);
    } catch {
      /* sem storage */
    }
  }, []);
  return (
    <Toaster
      position="bottom-right"
      duration={3000}
      visibleToasts={1}
      containerAriaLabel="Avisos"
      // F52: no celular (até 600 px, regra do sonner) o aviso sobe acima do rodapé da gaveta
      // de navegação, para não cobrir o "Sair" com a gaveta aberta.
      mobileOffset={{ bottom: 88 }}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            'flex w-[356px] max-w-[calc(100vw-32px)] items-center gap-3 rounded-tile border border-border bg-surface p-4 text-body text-text shadow-popover',
          icon: '[&>svg]:size-4',
          success: '[&_[data-icon]]:text-success',
          error: '[&_[data-icon]]:text-danger',
        },
      }}
    />
  );
}
